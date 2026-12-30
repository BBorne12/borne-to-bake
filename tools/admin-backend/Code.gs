/**
 * Borne to Bake – admin portal backend (Google Apps Script web app)
 *
 * The admin page (/admin/ on the website) sends every request here. This script:
 *   - checks the PIN and hands out a short-lived session,
 *   - locks sign-in for an hour after 5 wrong PINs in a row,
 *   - reads the site files from GitHub, and saves changes as one GitHub commit each
 *     (GitHub Pages then republishes the site in about a minute).
 *
 * The GitHub token and the PIN live only in Script Properties, never in the public repo.
 *
 * Script Properties (Project Settings > Script Properties):
 *   ADMIN_PIN      the portal PIN (required)
 *   GITHUB_TOKEN   fine-grained token for this one repository: Contents read/write,
 *                  Pages read-only (required)
 *   GITHUB_REPO    owner/name, e.g. BBorne12/borne-to-bake (required)
 *   GITHUB_BRANCH  optional, default main
 *   RECOVERY_KEY   long random key that lets Claude read or reset the PIN from the owner's
 *                  computer (made by running makeRecoveryKey once; optional)
 *   ANALYTICS_SHEET_ID  created automatically: the Google Sheet that stores site usage
 *
 * Site usage: the public site (stats.js) sends visits and clicks here with action "track".
 * They are stored in a Google Sheet in this account and summarized in the portal's
 * "Site usage" tab. Rows older than KEEP_DAYS are deleted.
 *
 * Quote requests: the form at /quote/ sends requests here with action "quote". They are stored in
 * a private Google Sheet, with photos in a private Drive folder, both in this account, and shown
 * in the portal's "Quote requests" tab. Tiffany gets an email for each one. Optional properties:
 *   QUOTE_EMAIL       where new requests are emailed (default below)
 *   QUOTES_SHEET_ID, QUOTES_FOLDER_ID   created automatically by setupQuotes
 *
 * See SETUP.md in this folder.
 */

const SESSION_SECONDS = 6 * 60 * 60;   // CacheService maximum
const MAX_FAILS = 5;
const LOCK_SECONDS = 60 * 60;
const KEEP_DAYS = 400;
const VERSION = 2;                     // shown at the /exec address, to check which code is live
const QUOTE_EMAIL_DEFAULT = 'tiffanybornetobake@gmail.com';
const SITE = 'https://bornetobakebakery.com';
const TZ = 'America/Indiana/Indianapolis';

// Files the portal may change. Everything else in the repo is off limits.
const WRITABLE = [
  /^index\.html$/,
  /^script\.js$/,
  /^content\/[a-z0-9-]+\.json$/,
  /^images\/(gallery|pending|site)\/[A-Za-z0-9._-]+\.(jpe?g|png|webp)$/,
];
const READABLE = ['index.html', 'script.js', 'content/gallery.json', 'content/pending.json'];

function doGet() {
  return json_({ ok: true, service: 'Borne to Bake admin backend', version: VERSION });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Bad request' });
  }
  try {
    if (req.action === 'track') return json_(track_(req));
    if (req.action === 'quote') return json_(quote_(req));
    if (req.action === 'login') return json_(login_(String(req.pin || '')));
    if (req.action === 'recover') return json_(recover_(req));
    if (!validSession_(req.session)) return json_({ ok: false, error: 'signed_out' });
    switch (req.action) {
      case 'load': return json_(load_());
      case 'commit': return json_(commit_(req));
      case 'history': return json_(history_());
      case 'undo': return json_(undo_(req.sha));
      case 'status': return json_(status_());
      case 'changePin': return json_(changePin_(String(req.current || ''), String(req.next || '')));
      case 'stats': return json_(stats_(Number(req.days) || 30));
      case 'quotes': return json_(quotes_());
      case 'quotePhoto': return json_(quotePhoto_(req));
      case 'quoteUpdate': return json_(quoteUpdate_(req));
      case 'quoteDelete': return json_(quoteDelete_(req));
      case 'logout':
        CacheService.getScriptCache().remove('sess_' + req.session);
        return json_({ ok: true });
      default: return json_({ ok: false, error: 'Unknown action' });
    }
  } catch (err) {
    console.error(err && err.stack || err);
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

// ---------------------------------------------------------------------------
// Sign-in
// ---------------------------------------------------------------------------

function login_(pin) {
  const cache = CacheService.getScriptCache();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (cache.get('locked')) {
      return { ok: false, error: 'locked', message: 'Too many wrong PINs. Try again in an hour.' };
    }
    const expected = prop_('ADMIN_PIN');
    if (!constantTimeEqual_(pin, expected)) {
      const fails = Number(cache.get('fails') || 0) + 1;
      if (fails >= MAX_FAILS) {
        cache.put('locked', '1', LOCK_SECONDS);
        cache.remove('fails');
        return { ok: false, error: 'locked', message: 'Too many wrong PINs. Try again in an hour.' };
      }
      cache.put('fails', String(fails), LOCK_SECONDS);
      return { ok: false, error: 'bad_pin', message: 'That PIN is not right.', triesLeft: MAX_FAILS - fails };
    }
    cache.remove('fails');
    const session = Utilities.getUuid() + Utilities.getUuid();
    cache.put('sess_' + session, '1', SESSION_SECONDS);
    return { ok: true, session: session };
  } finally {
    lock.releaseLock();
  }
}

/** Signed-in admins can change the PIN (they must type the current one again). */
function changePin_(current, next) {
  if (!constantTimeEqual_(current, prop_('ADMIN_PIN'))) {
    return { ok: false, error: 'bad_pin', message: 'The current PIN is not right.' };
  }
  if (!/^\d{4,12}$/.test(next)) {
    return { ok: false, error: 'bad_new_pin', message: 'The new PIN must be 4 to 12 digits.' };
  }
  PropertiesService.getScriptProperties().setProperty('ADMIN_PIN', next);
  return { ok: true };
}

/**
 * For the owner, through Claude on their computer: read or reset the PIN, or clear the
 * sign-in lock. Needs RECOVERY_KEY; 5 wrong keys lock this for an hour.
 *   { action: "recover", key, op: "get" | "set" | "unlock", pin }
 */
function recover_(req) {
  const cache = CacheService.getScriptCache();
  const key = prop_('RECOVERY_KEY', true);
  if (!key) return { ok: false, error: 'no_recovery_key' };
  if (cache.get('rlocked')) return { ok: false, error: 'locked' };
  if (!constantTimeEqual_(String(req.key || ''), key)) {
    const fails = Number(cache.get('rfails') || 0) + 1;
    cache.put('rfails', String(fails), LOCK_SECONDS);
    if (fails >= MAX_FAILS) cache.put('rlocked', '1', LOCK_SECONDS);
    return { ok: false, error: 'bad_key' };
  }
  cache.remove('rfails');
  if (req.op === 'get') return { ok: true, pin: prop_('ADMIN_PIN') };
  if (req.op === 'set') {
    if (!/^\d{4,12}$/.test(String(req.pin || ''))) return { ok: false, error: 'The PIN must be 4 to 12 digits.' };
    PropertiesService.getScriptProperties().setProperty('ADMIN_PIN', String(req.pin));
    cache.remove('locked');
    cache.remove('fails');
    return { ok: true, pin: String(req.pin) };
  }
  if (req.op === 'unlock') {
    cache.remove('locked');
    cache.remove('fails');
    return { ok: true };
  }
  return { ok: false, error: 'Unknown op' };
}

function validSession_(session) {
  return !!session && /^[0-9a-f-]{72}$/.test(session) &&
    CacheService.getScriptCache().get('sess_' + session) === '1';
}

function constantTimeEqual_(a, b) {
  if (!b) return false;
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Reading and saving
// ---------------------------------------------------------------------------

/** Current commit plus the text files the portal edits. */
function load_() {
  const head = headSha_();
  const files = {};
  READABLE.forEach(path => {
    const res = gh_('get', '/contents/' + path + '?ref=' + head, null, 'application/vnd.github.raw', true);
    files[path] = res.getResponseCode() === 200 ? res.getContentText('UTF-8') : null;
  });
  return { ok: true, sha: head, repo: prop_('GITHUB_REPO'), files: files };
}

/**
 * req.base     commit sha the changes were made against (stops two tabs overwriting each other)
 * req.message  short description, shown in "Recent changes"
 * req.files    [{path, text} | {path, base64} | {path, copyFrom} | {path, delete: true}]
 */
function commit_(req) {
  const files = req.files || [];
  if (!files.length) throw new Error('Nothing to save');
  files.forEach(f => {
    if (!WRITABLE.some(re => re.test(f.path || ''))) throw new Error('Not allowed to change ' + f.path);
    if (f.copyFrom && !WRITABLE.some(re => re.test(f.copyFrom))) throw new Error('Not allowed to read ' + f.copyFrom);
  });

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const head = headSha_();
    if (req.base && req.base !== head) {
      return { ok: false, error: 'conflict', message: 'The site changed since you opened this page. Reload and try again.' };
    }
    const baseCommit = gh_json_('get', '/git/commits/' + head);
    let baseTree = null;
    const tree = files.map(f => {
      const entry = { path: f.path, mode: '100644', type: 'blob' };
      if (f.delete) {
        entry.sha = null;
      } else if (typeof f.text === 'string') {
        entry.content = f.text;
      } else if (f.base64) {
        entry.sha = gh_json_('post', '/git/blobs', { content: f.base64, encoding: 'base64' }).sha;
      } else if (f.copyFrom) {
        baseTree = baseTree || gh_json_('get', '/git/trees/' + baseCommit.tree.sha + '?recursive=1');
        const src = baseTree.tree.find(t => t.path === f.copyFrom);
        if (!src) throw new Error('Missing file ' + f.copyFrom);
        entry.sha = src.sha;
      } else {
        throw new Error('Bad file entry for ' + f.path);
      }
      return entry;
    });
    const newTree = gh_json_('post', '/git/trees', { base_tree: baseCommit.tree.sha, tree: tree });
    const message = 'Admin: ' + String(req.message || 'Update site').slice(0, 120);
    const commit = gh_json_('post', '/git/commits', { message: message, tree: newTree.sha, parents: [head] });
    gh_json_('patch', '/git/refs/heads/' + branch_(), { sha: commit.sha, force: false });
    return { ok: true, sha: commit.sha };
  } finally {
    lock.releaseLock();
  }
}

/** The last few changes, newest first. */
function history_() {
  const list = gh_json_('get', '/commits?sha=' + branch_() + '&per_page=15');
  return {
    ok: true,
    commits: list.map(c => ({
      sha: c.sha,
      message: c.commit.message.split('\n')[0],
      date: c.commit.author.date,
      fromPortal: c.commit.message.indexOf('Admin: ') === 0,
    })),
  };
}

/** Undo the most recent change, if it was made in the portal. */
function undo_(sha) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const head = headSha_();
    if (sha !== head) return { ok: false, error: 'conflict', message: 'Only the most recent change can be undone.' };
    const c = gh_json_('get', '/git/commits/' + head);
    if (c.message.indexOf('Admin: ') !== 0) {
      return { ok: false, error: 'not_portal', message: 'That change was not made in the admin portal.' };
    }
    const parent = gh_json_('get', '/git/commits/' + c.parents[0].sha);
    const commit = gh_json_('post', '/git/commits', {
      message: 'Admin: Undo "' + c.message.slice(7).split('\n')[0] + '"',
      tree: parent.tree.sha,
      parents: [head],
    });
    gh_json_('patch', '/git/refs/heads/' + branch_(), { sha: commit.sha, force: false });
    return { ok: true, sha: commit.sha };
  } finally {
    lock.releaseLock();
  }
}

/** Is the newest change live on the website yet? */
function status_() {
  const head = headSha_();
  const res = gh_('get', '/pages/builds/latest', null, null, true);
  let build = null;
  if (res.getResponseCode() === 200) {
    const b = JSON.parse(res.getContentText());
    build = { status: b.status, commit: b.commit, updated: b.updated_at };
  }
  return { ok: true, sha: head, build: build, live: !!build && build.status === 'built' && build.commit === head };
}

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

function headSha_() {
  return gh_json_('get', '/git/ref/heads/' + branch_()).object.sha;
}

function gh_json_(method, path, body) {
  const res = gh_(method, path, body);
  return JSON.parse(res.getContentText());
}

function gh_(method, path, body, accept, allowErrors) {
  const options = {
    method: method,
    headers: {
      Authorization: 'Bearer ' + prop_('GITHUB_TOKEN'),
      Accept: accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    muteHttpExceptions: true,
  };
  if (body) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(body);
  }
  const res = UrlFetchApp.fetch('https://api.github.com/repos/' + prop_('GITHUB_REPO') + path, options);
  const code = res.getResponseCode();
  if (!allowErrors && (code < 200 || code >= 300)) {
    if (code === 422 && /refs/.test(path)) {
      throw new Error('The site changed while saving. Reload and try again.');
    }
    throw new Error('GitHub said ' + code + ': ' + res.getContentText().slice(0, 300));
  }
  return res;
}

function branch_() { return prop_('GITHUB_BRANCH', true) || 'main'; }

function prop_(name, optional) {
  const v = PropertiesService.getScriptProperties().getProperty(name);
  if (!v && !optional) throw new Error('Missing Script Property: ' + name);
  return v || '';
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Run once from the editor to check the settings and the GitHub token. */
function checkSetup() {
  ['ADMIN_PIN', 'GITHUB_TOKEN', 'GITHUB_REPO'].forEach(n => prop_(n));
  const loaded = load_();
  Logger.log('GitHub OK. Latest commit: ' + loaded.sha);
  Object.keys(loaded.files).forEach(p => Logger.log(p + ': ' + (loaded.files[p] ? 'ok' : 'MISSING')));
  Logger.log('Pages status: ' + JSON.stringify(status_().build));
  Logger.log('Site usage sheet: ' + usageBook_().getUrl());
}

/** Run once from the editor: makes the key Claude uses to read or reset the PIN for you. */
function makeRecoveryKey() {
  const key = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('RECOVERY_KEY', key);
  Logger.log('RECOVERY_KEY: ' + key);
  Logger.log('Give this key to Claude on your computer (it goes in tools/admin-backend/.recovery.json, never on GitHub).');
}

// ---------------------------------------------------------------------------
// Site usage
// ---------------------------------------------------------------------------

const VISIT_COLS = ['time', 'visitor', 'session', 'ip', 'city', 'region', 'country', 'lat', 'lon', 'network',
  'referrer', 'landing', 'device', 'browser', 'os', 'screen', 'language'];
const EVENT_COLS = ['time', 'visitor', 'session', 'type', 'label', 'detail'];
const EVENT_TYPES = ['photo', 'click', 'section', 'leave'];

function usageBook_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('ANALYTICS_SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  const book = SpreadsheetApp.create('Borne to Bake – site usage');
  const visits = book.getSheets()[0].setName('Visits');
  visits.appendRow(VISIT_COLS);
  visits.setFrozenRows(1);
  const events = book.insertSheet('Events');
  events.appendRow(EVENT_COLS);
  events.setFrozenRows(1);
  props.setProperty('ANALYTICS_SHEET_ID', book.getId());
  return book;
}

const clip_ = (v, n) => String(v === undefined || v === null ? '' : v).slice(0, n || 200);
const idOk_ = (v) => /^[a-z0-9]{8,40}$/.test(String(v || ''));

/**
 * From stats.js on the public site (no PIN; it can only add rows):
 * { action: "track", v: visitorId, s: sessionId, visit?: {...}, events: [{t, type, label, detail}] }
 */
function track_(req) {
  if (!idOk_(req.v) || !idOk_(req.s)) return { ok: false };
  const now = Date.now();
  const visitRows = [];
  if (req.visit && typeof req.visit === 'object') {
    const v = req.visit;
    visitRows.push([new Date(), req.v, req.s, clip_(v.ip, 45), clip_(v.city, 80), clip_(v.region, 80),
      clip_(v.country, 80), Number(v.lat) || '', Number(v.lon) || '', clip_(v.network, 120), clip_(v.referrer, 300),
      clip_(v.landing, 200), clip_(v.device, 20), clip_(v.browser, 40), clip_(v.os, 40), clip_(v.screen, 20),
      clip_(v.language, 20)]);
  }
  const eventRows = (Array.isArray(req.events) ? req.events.slice(0, 60) : [])
    .filter(e => e && EVENT_TYPES.indexOf(e.type) >= 0)
    .map(e => {
      const t = Number(e.t);
      const when = t && Math.abs(now - t) < 6 * 3600 * 1000 ? new Date(t) : new Date();
      return [when, req.v, req.s, e.type, clip_(e.label, 150), clip_(e.detail, 150)];
    });
  if (!visitRows.length && !eventRows.length) return { ok: true };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return { ok: false, error: 'busy' };
  try {
    const book = usageBook_();
    if (visitRows.length) {
      const sh = book.getSheetByName('Visits');
      sh.getRange(sh.getLastRow() + 1, 1, visitRows.length, VISIT_COLS.length).setValues(visitRows);
    }
    if (eventRows.length) {
      const sh = book.getSheetByName('Events');
      sh.getRange(sh.getLastRow() + 1, 1, eventRows.length, EVENT_COLS.length).setValues(eventRows);
    }
    pruneOldRows_(book);
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

/** Once a day, delete rows older than KEEP_DAYS (rows are in time order). */
function pruneOldRows_(book) {
  const cache = CacheService.getScriptCache();
  if (cache.get('pruned')) return;
  cache.put('pruned', '1', 24 * 3600);
  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  ['Visits', 'Events'].forEach(name => {
    const sh = book.getSheetByName(name);
    const n = sh.getLastRow() - 1;
    if (n <= 0) return;
    const times = sh.getRange(2, 1, n, 1).getValues();
    let old = 0;
    while (old < times.length && new Date(times[old][0]).getTime() < cutoff) old++;
    if (old > 0) sh.deleteRows(2, old);
  });
}

/** Summary for the portal's "Site usage" tab. */
function stats_(days) {
  days = Math.max(1, Math.min(365, Math.round(days)));
  const since = Date.now() - days * 86400000;
  const book = usageBook_();
  const read = (name, cols) => {
    const sh = book.getSheetByName(name);
    const n = sh.getLastRow() - 1;
    if (n <= 0) return [];
    return sh.getRange(2, 1, n, cols.length).getValues()
      .map(r => { const o = {}; cols.forEach((c, i) => { o[c] = r[i]; }); o.ms = new Date(o.time).getTime(); return o; })
      .filter(o => o.ms >= since);
  };
  const visits = read('Visits', VISIT_COLS);
  const events = read('Events', EVENT_COLS);

  const count = (list, keyFn, extraFn) => {
    const m = {};
    list.forEach(x => {
      const k = keyFn(x);
      if (!k) return;
      m[k] = m[k] || { name: k, count: 0, ips: {} };
      m[k].count++;
      if (extraFn) extraFn(m[k], x);
    });
    return Object.keys(m).map(k => m[k]).sort((a, b) => b.count - a.count);
  };
  const place = v => [v.city, v.region, v.country].filter(String).join(', ') || 'Unknown';
  const refName = v => {
    const r = String(v.referrer || '');
    if (!r) return 'Direct (typed or bookmarked)';
    const host = (/^https?:\/\/([^/]+)/.exec(r) || [])[1] || r;
    if (/facebook|fb\.com/.test(host)) return 'Facebook';
    if (/instagram/.test(host)) return 'Instagram';
    if (/google\./.test(host)) return 'Google';
    if (/bing\./.test(host)) return 'Bing';
    return host.replace(/^www\./, '');
  };

  // Per-session details from events
  const bySession = {};
  events.forEach(e => {
    const s = bySession[e.session] = bySession[e.session] || { photos: 0, clicks: 0, seconds: 0 };
    if (e.type === 'photo') s.photos++;
    if (e.type === 'click') s.clicks++;
    if (e.type === 'leave') s.seconds = Math.max(s.seconds, Number(e.detail) || 0);
  });

  const sessionsPerVisitor = {};
  visits.forEach(v => { sessionsPerVisitor[v.visitor] = (sessionsPerVisitor[v.visitor] || 0) + 1; });
  const ips = {};
  visits.forEach(v => { if (v.ip) ips[v.ip] = 1; });
  const secs = visits.map(v => (bySession[v.session] || {}).seconds || 0).filter(x => x > 0);

  const dayKey = ms => Utilities.formatDate(new Date(ms), TZ, 'yyyy-MM-dd');
  const daily = [];
  for (let i = days - 1; i >= 0; i--) {
    daily.push({ date: dayKey(Date.now() - i * 86400000), visits: 0, ips: {} });
  }
  const dayIndex = {};
  daily.forEach((d, i) => { dayIndex[d.date] = i; });
  visits.forEach(v => {
    const d = daily[dayIndex[dayKey(v.ms)]];
    if (!d) return;
    d.visits++;
    if (v.ip) d.ips[v.ip] = 1;
  });

  const withIps = (item, x) => { if (x.ip) item.ips[x.ip] = 1; };
  const finish = list => list.slice(0, 25).map(x => ({ name: x.name, count: x.count, unique: Object.keys(x.ips).length }));
  const contactTypes = ['Text', 'Call', 'Email'];

  return {
    ok: true,
    days: days,
    sheetUrl: book.getUrl(),
    totals: {
      visits: visits.length,
      uniqueIps: Object.keys(ips).length,
      uniqueDevices: Object.keys(sessionsPerVisitor).length,
      returning: Object.keys(sessionsPerVisitor).filter(k => sessionsPerVisitor[k] > 1).length,
      avgSeconds: secs.length ? Math.round(secs.reduce((a, b) => a + b, 0) / secs.length) : 0,
      photoViews: events.filter(e => e.type === 'photo').length,
      contactTaps: events.filter(e => e.type === 'click' && contactTypes.indexOf(e.detail) >= 0).length,
    },
    daily: daily.map(d => ({ date: d.date, visits: d.visits, unique: Object.keys(d.ips).length })),
    locations: finish(count(visits, place, withIps)),
    referrers: finish(count(visits, refName, withIps)),
    devices: finish(count(visits, v => v.device || 'Unknown', withIps)),
    browsers: finish(count(visits, v => [v.browser, v.os].filter(String).join(' on ') || 'Unknown', withIps)),
    photos: finish(count(events.filter(e => e.type === 'photo'), e => e.label)),
    clicks: finish(count(events.filter(e => e.type === 'click'), e => e.detail ? e.detail + ': ' + e.label : e.label)),
    sections: finish(count(events.filter(e => e.type === 'section'), e => e.label)),
    recent: visits.slice(-60).reverse().map(v => {
      const s = bySession[v.session] || {};
      return {
        time: new Date(v.ms).toISOString(), ip: v.ip, place: place(v), network: v.network,
        device: v.device, browser: v.browser, referrer: refName(v), landing: v.landing,
        returning: sessionsPerVisitor[v.visitor] > 1, photos: s.photos || 0, clicks: s.clicks || 0, seconds: s.seconds || 0,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Quote requests
// ---------------------------------------------------------------------------

const QUOTE_COLS = ['Received', 'Status', 'Private notes', 'Name', 'Follow up by', 'Phone', 'Email', 'Treats',
  'Occasion', 'Date needed', 'Serving', 'Pickup or delivery', 'Ideas', 'Flavors', 'Allergies', 'Budget',
  'Photos', 'ID', 'Data'];
const Q_STATUS = 2, Q_NOTES = 3, Q_ID = 18, Q_DATA = 19; // column numbers
const QUOTE_STATUSES = ['New', 'Contacted', 'Quoted', 'Booked', 'Declined', 'Possible spam'];
const QUOTE_ITEMS = ['Cake', 'Cupcakes', 'Cookies', 'Pies', 'Cheesecake or tart', 'Something else / not sure'];
const QUOTE_OCCASIONS = ['Birthday', 'Wedding', 'Shower', 'Graduation', 'Holiday', 'Corporate', 'Something else'];
const QUOTE_MAX_PHOTOS = 3;
const QUOTE_PHOTO_CHARS = 4 * 1024 * 1024; // base64 characters, about 3 MB
// Limits against abuse. Gmail lets a script send to 100 addresses a day; past the email limits a
// request is still stored and shown in the portal.
const QUOTES_PER_HOUR = 30;
const ALERTS_PER_6H = 15;
const COPIES_PER_6H = 9;

/** Run once from the editor: approves the permissions, makes the sheet and folder, sends a test email. */
function setupQuotes() {
  const book = quoteBook_();
  const folder = quoteFolder_();
  MailApp.sendEmail(quoteEmail_(), 'Quote requests are set up',
    'This is a test. New quote requests from the Borne to Bake website will be emailed to this address.',
    { name: 'Borne to Bake website' });
  Logger.log('Quote requests sheet: ' + book.getUrl());
  Logger.log('Photo folder: ' + folder.getUrl());
  Logger.log('Test email sent to ' + quoteEmail_());
}

function quoteEmail_() { return prop_('QUOTE_EMAIL', true) || QUOTE_EMAIL_DEFAULT; }

function quoteBook_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('QUOTES_SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  const book = SpreadsheetApp.create('Borne to Bake – quote requests');
  const sh = book.getSheets()[0].setName('Requests');
  sh.appendRow(QUOTE_COLS);
  sh.setFrozenRows(1);
  sh.hideColumns(Q_ID, 2);
  props.setProperty('QUOTES_SHEET_ID', book.getId());
  return book;
}

function quoteFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('QUOTES_FOLDER_ID');
  if (id) return DriveApp.getFolderById(id);
  const folder = DriveApp.createFolder('Borne to Bake – quote request photos');
  props.setProperty('QUOTES_FOLDER_ID', folder.getId());
  return folder;
}

const quoteSheet_ = () => quoteBook_().getSheetByName('Requests');
const line_ = (v, n) => clip_(v, n).replace(/\s+/g, ' ').trim();
// A leading ' makes Sheets keep the text as typed, so nobody can submit a formula.
const text_ = (v) => (v === '' || v === undefined || v === null ? '' : "'" + v);

/** Checks and tidies what the form sent. Returns null if something required is missing. */
function cleanQuote_(f) {
  f = f && typeof f === 'object' ? f : {};
  const one = (v, list) => (list.indexOf(v) >= 0 ? v : '');
  const q = {
    name: line_(f.name, 120),
    company: line_(f.company, 120),
    contact: one(f.contact, ['Text', 'Call', 'Email']),
    phone: clip_(f.phone, 40).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''),
    email: line_(f.email, 200),
    items: QUOTE_ITEMS.filter(i => Array.isArray(f.items) && f.items.indexOf(i) >= 0),
    occasion: one(f.occasion, QUOTE_OCCASIONS),
    date: /^20\d\d-\d\d-\d\d$/.test(f.date) && !isNaN(new Date(f.date)) ? f.date : '',
    flexible: f.flexible === true,
    guests: Math.round(Number(f.guests)) || 0,
    quantities: {},
    handoff: one(f.handoff, ['Pickup', 'Delivery', 'Not sure']),
    place: line_(f.place, 120),
    ideas: clip_(f.ideas, 1500).trim(),
    flavors: line_(f.flavors, 300),
    allergies: line_(f.allergies, 300),
    budget: line_(f.budget, 100),
  };
  ['Cupcakes', 'Cookies', 'Pies'].forEach(i => {
    const v = f.quantities && line_(f.quantities[i], 60);
    if (v && q.items.indexOf(i) >= 0) q.quantities[i] = v;
  });
  const emailOk = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(q.email);
  if (q.email && !emailOk) return null;
  if (q.phone && q.phone.length !== 10) return null;
  if (!q.name || !q.contact || !q.items.length || !q.occasion || !q.date || !q.handoff) return null;
  if (q.guests < 1 || q.guests > 5000) return null;
  if (q.contact === 'Email' ? !q.email : !q.phone) return null;
  return q;
}

/** Counts one more use of a limit. False when the limit is already reached. */
function underLimit_(key, max, seconds) {
  const cache = CacheService.getScriptCache();
  const start = Math.floor(Date.now() / 1000 / seconds);
  const k = 'q_' + key + '_' + start;
  const n = Number(cache.get(k) || 0);
  if (n >= max) return false;
  cache.put(k, String(n + 1), Math.min(seconds, 21600));
  return true;
}

/**
 * From the public form (no PIN; it can only add a request):
 * { action: "quote", id, form: {...}, photos: [base64 JPEG], trap }
 * Sending the same id again (a retry after a lost connection) does not add a second request.
 */
function quote_(req) {
  if (!idOk_(req.id)) return { ok: false, error: 'bad_request' };
  const q = cleanQuote_(req.form);
  if (!q) return { ok: false, error: 'incomplete', message: 'Some answers are missing. Please check them and try again.' };
  const photos = (Array.isArray(req.photos) ? req.photos : []).slice(0, QUOTE_MAX_PHOTOS);
  if (photos.some(p => typeof p !== 'string' || p.length > QUOTE_PHOTO_CHARS || p.indexOf('/9j/') !== 0)) {
    return { ok: false, error: 'bad_photo', message: 'One of the photos could not be used. Please remove it and try again.' };
  }
  const suspect = !!req.trap; // a hidden box that people never see, but many spam programs fill in

  let blobs = [];
  let saveNote = '';
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'busy' };
  try {
    const sh = quoteSheet_();
    if (quoteRow_(sh, req.id)) return { ok: true, repeat: true };
    if (!underLimit_('hour', QUOTES_PER_HOUR, 3600)) return { ok: false, error: 'limit' };
    q.id = req.id;
    q.received = new Date().toISOString();
    q.photos = [];
    try {
      blobs = photos.map((p, i) => Utilities.newBlob(Utilities.base64Decode(p), 'image/jpeg',
        q.received.slice(0, 10) + ' ' + q.name.replace(/[^\w -]/g, '').slice(0, 40) + ' ' + (i + 1) + '.jpg'));
      if (blobs.length) {
        const folder = quoteFolder_();
        blobs.forEach(b => q.photos.push(folder.createFile(b).getId()));
      }
    } catch (err) {
      // Never lose the request because of a photo
      console.error(err && err.stack || err);
      saveNote = 'Some photos could not be saved.';
    }
    const where = q.handoff + (q.handoff === 'Delivery' && q.place ? ' to ' + q.place : '');
    const status = suspect ? 'Possible spam' : 'New';
    const row = [new Date(q.received), status, text_(saveNote), text_(q.name + (q.company ? ' (' + q.company + ')' : '')), q.contact,
      text_(fmtPhone_(q.phone)), text_(q.email), q.items.join(', '), q.occasion, text_(q.date + (q.flexible ? ' (flexible)' : '')),
      q.guests, text_(where), text_(q.ideas), text_(q.flavors), text_(q.allergies), text_(q.budget),
      q.photos.length, text_(q.id), text_(JSON.stringify(q))];
    sh.getRange(sh.getLastRow() + 1, 1, 1, QUOTE_COLS.length).setValues([row]);
  } finally {
    lock.releaseLock();
  }

  // The request is safely stored; an email problem must not look like a failure to the customer.
  let copied = false;
  if (!suspect) {
    try { if (underLimit_('alerts', ALERTS_PER_6H, 21600)) notifyTiffany_(q, blobs, saveNote); } catch (err) { console.error('Notification failed: ' + err); }
    try { copied = copyToCustomer_(q); } catch (err) { console.error('Customer copy failed: ' + err); }
  }
  return { ok: true, copied: copied };
}

const fmtPhone_ = (p) => (p ? '(' + p.slice(0, 3) + ') ' + p.slice(3, 6) + '-' + p.slice(6) : '');
const fmtDay_ = (d) => Utilities.formatDate(new Date(d + 'T12:00:00Z'), 'UTC', 'EEEE, MMMM d, yyyy');

function notifyTiffany_(q, blobs, saveNote) {
  const qty = Object.keys(q.quantities).map(k => k + ': ' + q.quantities[k]).join(', ');
  const rows = [
    ['Name', q.name], ['Company', q.company], ['Follow up by', q.contact], ['Phone', fmtPhone_(q.phone)], ['Email', q.email], null,
    ['Interested in', q.items.join(', ')], ['Occasion', q.occasion], ['Date', fmtDay_(q.date) + (q.flexible ? ' (flexible)' : '')],
    ['Serving', 'About ' + q.guests], ['Quantities', qty],
    ['Pickup or delivery', q.handoff + (q.handoff === 'Delivery' && q.place ? ' to ' + q.place : '')], null,
    ['Ideas', q.ideas], ['Flavors', q.flavors], ['Allergies or dietary needs', q.allergies], ['Budget', q.budget],
    ['Photos', saveNote || (q.photos.length ? q.photos.length + ' attached' : '')],
  ];
  const body = rows.filter(r => !r || r[1]).map(r => (r ? r[0] + ': ' + r[1] : '')).join('\n') +
    '\n\nSee it in the portal: ' + SITE + '/admin/#quote\n';
  const options = { name: 'Borne to Bake website', attachments: blobs };
  if (q.email) options.replyTo = q.email;
  MailApp.sendEmail(quoteEmail_(), 'New quote request: ' + q.name.slice(0, 60) + ', ' + q.items.join(' + ') + ', ' + fmtDay_(q.date), body, options);
}

/**
 * A short confirmation. It repeats only the multiple-choice answers, never what was typed, so the
 * form can't be used to send someone else a message of the sender's choosing.
 */
function copyToCustomer_(q) {
  if (!q.email || !underLimit_('to_' + Utilities.base64EncodeWebSafe(q.email.toLowerCase()).slice(0, 200), 2, 21600)) return false;
  if (!underLimit_('copies', COPIES_PER_6H, 21600)) return false;
  const first = ((/^[A-Za-zÀ-ÖØ-öø-ÿ'-]{1,20}/.exec(q.name) || [])[0]) || 'there';
  const how = { Text: 'text you', Call: 'call you', Email: 'email you' }[q.contact];
  MailApp.sendEmail(q.email, 'We received your quote request', [
    'Hi ' + first + ',', '',
    'Thanks for thinking of Borne to Bake! Tiffany will ' + how + ' to go over the details and put together your quote.', '',
    'Interested in: ' + q.items.join(', '),
    'Occasion: ' + q.occasion,
    'Date: ' + fmtDay_(q.date) + (q.flexible ? ' (flexible)' : ''),
    'Serving: About ' + q.guests,
    'Pickup or delivery: ' + q.handoff, '',
    'This is a request, not an order. Your date is held once you and Tiffany agree on the details and payment is made.', '',
    'Need to add something? Just reply to this email.', '',
    'Borne to Bake', SITE,
  ].join('\n'), { name: 'Borne to Bake', replyTo: quoteEmail_() });
  return true;
}

/** The sheet row number of a request, or 0. */
function quoteRow_(sh, id) {
  const n = sh.getLastRow() - 1;
  if (n <= 0 || !idOk_(id)) return 0;
  const ids = sh.getRange(2, Q_ID, n, 1).getValues();
  for (let i = 0; i < n; i++) if (String(ids[i][0]) === id) return i + 2;
  return 0;
}

/** For the portal: every request, newest first (up to 300). */
function quotes_() {
  const book = quoteBook_();
  const sh = book.getSheetByName('Requests');
  const n = sh.getLastRow() - 1;
  const rows = n > 0 ? sh.getRange(2, 1, n, QUOTE_COLS.length).getValues() : [];
  const list = [];
  rows.forEach(r => {
    let q;
    try { q = JSON.parse(r[Q_DATA - 1]); } catch (err) { return; } // a row someone typed into the sheet
    q.photos = (q.photos || []).length;
    q.status = QUOTE_STATUSES.indexOf(r[Q_STATUS - 1]) >= 0 ? r[Q_STATUS - 1] : 'New';
    q.notes = String(r[Q_NOTES - 1] || '');
    list.push(q);
  });
  list.sort((a, b) => (a.received < b.received ? 1 : -1));
  return { ok: true, sheetUrl: book.getUrl(), quotes: list.slice(0, 300) };
}

function quotePhoto_(req) {
  const sh = quoteSheet_();
  const row = quoteRow_(sh, req.id);
  const fileId = row && (JSON.parse(sh.getRange(row, Q_DATA).getValue()).photos || [])[Number(req.n)];
  if (!fileId) return { ok: false, error: 'missing', message: 'That photo is no longer there.' };
  return { ok: true, base64: Utilities.base64Encode(DriveApp.getFileById(fileId).getBlob().getBytes()) };
}

function quoteUpdate_(req) {
  if (req.status !== undefined && QUOTE_STATUSES.indexOf(req.status) < 0) return { ok: false, error: 'bad_status' };
  return withQuoteRow_(req.id, (sh, row) => {
    if (req.status !== undefined) sh.getRange(row, Q_STATUS).setValue(req.status);
    if (req.notes !== undefined) sh.getRange(row, Q_NOTES).setValue(text_(clip_(req.notes, 3000)));
  });
}

/** Removes the request from the sheet. Its photos go to the Drive trash. */
function quoteDelete_(req) {
  return withQuoteRow_(req.id, (sh, row) => {
    const q = JSON.parse(sh.getRange(row, Q_DATA).getValue());
    (q.photos || []).forEach(id => {
      try { DriveApp.getFileById(id).setTrashed(true); } catch (err) { console.error(err); }
    });
    sh.deleteRow(row);
  });
}

function withQuoteRow_(id, fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = quoteSheet_();
    const row = quoteRow_(sh, id);
    if (!row) return { ok: false, error: 'missing', message: 'That request is no longer there.' };
    fn(sh, row);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}
