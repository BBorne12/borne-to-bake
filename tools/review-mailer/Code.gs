/**
 * Borne to Bake – weekly post review mailer (Google Apps Script)
 *
 * Lives in a Google Sheet (Extensions > Apps Script). It:
 *   1. receives the week's new Instagram/Facebook posts from the weekly Claude task,
 *   2. emails them to the owner with Approve / Reject buttons,
 *   3. records each decision in the "Posts" sheet,
 *   4. lets the weekly task read the decisions and mark posts as published.
 *
 * Script Properties (Project Settings > Script Properties):
 *   SECRET       long random string; shared with the weekly task (required)
 *   TO_EMAIL     who reviews the posts, e.g. the owner (required)
 *   CC_EMAIL     optional copy, comma-separated
 *   WEB_APP_URL  the deployment's /exec URL (required, used in email links)
 *
 * See SETUP.md in this folder.
 */

const SHEET_NAME = 'Posts';
const COLUMNS = [
  'post_id', 'source', 'post_url', 'posted_on', 'caption', 'alt', 'category', 'slug',
  'batch', 'status', 'sent_at', 'decided_at', 'published_at',
];
const CATEGORIES = ['cakes', 'cupcakes', 'cookies'];

// ---------------------------------------------------------------------------
// API for the weekly task (POST, JSON body, requires SECRET)
// ---------------------------------------------------------------------------

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Body must be JSON' });
  }
  if (!req || req.secret !== prop_('SECRET')) {
    return json_({ ok: false, error: 'Bad secret' });
  }
  try {
    switch (req.action) {
      case 'ping':
        return json_({ ok: true, to: prop_('TO_EMAIL'), rows: readRows_().length });
      case 'submit':
        return json_(submit_(req));
      case 'decisions':
        return json_(decisions_());
      case 'mark':
        return json_(mark_(req.post_ids || [], req.status));
      default:
        return json_({ ok: false, error: 'Unknown action: ' + req.action });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.stack || err) });
  }
}

/** Adds new posts to the sheet and emails them for review. */
function submit_(req) {
  const posts = req.posts || [];
  const batch = req.batch || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let added = [];
  try {
    const sheet = sheet_();
    const existing = new Set(readRows_().map(r => r.post_id));
    const now = new Date();
    posts.forEach(p => {
      if (!p.post_id || existing.has(p.post_id)) return;
      if (CATEGORIES.indexOf(p.category) < 0) p.category = 'cakes';
      sheet.appendRow(COLUMNS.map(c => {
        switch (c) {
          case 'batch': return batch;
          case 'status': return 'pending';
          case 'sent_at': return now;
          case 'decided_at': case 'published_at': return '';
          default: return p[c] || '';
        }
      }));
      existing.add(p.post_id);
      added.push(p);
    });
  } finally {
    lock.releaseLock();
  }

  // Older posts still waiting for a decision get a reminder in the same email.
  const addedIds = new Set(added.map(p => p.post_id));
  const waiting = readRows_().filter(r => r.status === 'pending' && !addedIds.has(r.post_id));

  if (added.length === 0 && waiting.length === 0 && !req.send_if_empty) {
    return { ok: true, added: 0, emailed: false };
  }
  sendReviewEmail_(added, waiting, batch);
  return { ok: true, added: added.length, waiting: waiting.length, emailed: true };
}

/** Everything the weekly task needs to act on. */
function decisions_() {
  const rows = readRows_();
  const pick = s => rows.filter(r => r.status === s).map(stripRow_);
  return {
    ok: true,
    approved: pick('approved'),
    rejected: pick('rejected'),
    pending: pick('pending'),
  };
}

/** status: "published" (approved and now on the site) or "closed" (rejection handled). */
function mark_(ids, status) {
  if (['published', 'closed'].indexOf(status) < 0) throw new Error('status must be published or closed');
  const want = new Set(ids);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = sheet_();
    const rows = readRows_();
    let n = 0;
    rows.forEach(r => {
      if (!want.has(r.post_id)) return;
      setCell_(sheet, r._row, 'status', status);
      if (status === 'published') setCell_(sheet, r._row, 'published_at', new Date());
      n++;
    });
    return { ok: true, updated: n };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Approve / Reject links (GET) – show a confirm page, decide on button press.
// The confirm step stops email link scanners from "clicking" a decision.
// ---------------------------------------------------------------------------

function doGet(e) {
  const p = e.parameter || {};
  const t = HtmlService.createTemplateFromFile('Review');
  t.action = p.a || '';
  t.id = p.id || '';
  t.token = p.t || '';
  t.valid = !!(p.a && p.id && p.t && tokenFor_(scope_(p.a), p.id) === p.t);
  t.post = null;
  t.batchPosts = [];
  if (t.valid) {
    const rows = readRows_();
    if (p.a === 'approve_all') {
      t.batchPosts = rows.filter(r => r.batch === p.id && r.status === 'pending').map(stripRow_);
    } else {
      const r = rows.find(r => r.post_id === p.id);
      t.post = r ? stripRow_(r) : null;
      if (!r) t.valid = false;
    }
  }
  return t.evaluate()
    .setTitle('Borne to Bake – review a post')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Called from Review.html via google.script.run. */
function decide(action, id, token) {
  if (tokenFor_(scope_(action), id) !== token) throw new Error('This link is not valid.');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = sheet_();
    const rows = readRows_();
    const now = new Date();
    if (action === 'approve_all') {
      let n = 0;
      rows.filter(r => r.batch === id && r.status === 'pending').forEach(r => {
        setCell_(sheet, r._row, 'status', 'approved');
        setCell_(sheet, r._row, 'decided_at', now);
        n++;
      });
      return { status: 'approved', count: n };
    }
    if (action !== 'approve' && action !== 'reject') throw new Error('Unknown choice.');
    const r = rows.find(r => r.post_id === id);
    if (!r) throw new Error('That post was not found.');
    if (r.status === 'published' || r.status === 'closed') {
      return { status: r.status, locked: true };
    }
    const status = action === 'approve' ? 'approved' : 'rejected';
    setCell_(sheet, r._row, 'status', status);
    setCell_(sheet, r._row, 'decided_at', now);
    return { status: status };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

function sendReviewEmail_(added, waiting, batch) {
  const inlineImages = {};
  const cards = added.map((p, i) => {
    let imgTag = '';
    if (p.image_b64) {
      const key = 'post' + i;
      inlineImages[key] = Utilities.newBlob(
        Utilities.base64Decode(p.image_b64), p.image_mime || 'image/jpeg', p.post_id + '.jpg');
      imgTag = '<img src="cid:' + key + '" width="260" alt="" ' +
        'style="display:block;width:260px;max-width:100%;border-radius:8px;margin:0 0 10px">';
    }
    return card_(p, imgTag);
  });
  const waitingCards = waiting.map(r => card_(r, ''));

  const count = added.length;
  const subject = count
    ? 'Borne to Bake: ' + count + ' new post' + (count === 1 ? '' : 's') + ' to review for the website'
    : 'Borne to Bake: posts still waiting for your review';

  const approveAll = count > 1
    ? '<p style="margin:18px 0"><a href="' + link_('approve_all', batch) + '" style="' + btn_('#2e7d32') +
      '">Approve all ' + count + ' new posts</a></p>'
    : '';

  const html =
    '<div style="font-family:Arial,Helvetica,sans-serif;color:#3a2a20;max-width:560px">' +
    '<h2 style="color:#b5527a;margin:0 0 6px">New posts for the website</h2>' +
    '<p style="margin:0 0 14px">Hi Tiffany! These are your newest Instagram and Facebook posts. ' +
    'Tap <b>Approve</b> to add a photo to the gallery on bornetobakebakery.com, or <b>Reject</b> to leave it off. ' +
    'Approved photos go up the next time the site updates.</p>' +
    (count ? cards.join('') + approveAll : '<p>No new posts this week.</p>') +
    (waiting.length
      ? '<h3 style="color:#b5527a;margin:24px 0 6px">Still waiting from earlier</h3>' + waitingCards.join('')
      : '') +
    '<p style="font-size:12px;color:#8a7a70;margin-top:24px">You can change your mind: tap the other button ' +
    'any time before the photo goes up.</p></div>';

  const options = { htmlBody: html, inlineImages: inlineImages, name: 'Borne to Bake website' };
  const cc = prop_('CC_EMAIL', true);
  if (cc) options.cc = cc;
  MailApp.sendEmail(prop_('TO_EMAIL'), subject, plainText_(added, waiting), options);
}

function card_(p, imgTag) {
  const when = p.posted_on ? fmtDate_(p.posted_on) + ' · ' : '';
  return '<div style="border:1px solid #eadbd3;border-radius:10px;padding:14px;margin:0 0 14px">' +
    imgTag +
    '<div style="font-weight:bold;font-size:16px">' + esc_(p.caption || '(no caption)') + '</div>' +
    '<div style="font-size:13px;color:#8a7a70;margin:4px 0 12px">' + esc_(when) +
    esc_(cap_(p.source || 'instagram')) + ' · ' + esc_(p.category || '') +
    (p.post_url ? ' · <a href="' + esc_(p.post_url) + '" style="color:#b5527a">see post</a>' : '') +
    '</div>' +
    '<a href="' + link_('approve', p.post_id) + '" style="' + btn_('#2e7d32') + '">Approve</a>&nbsp;&nbsp;' +
    '<a href="' + link_('reject', p.post_id) + '" style="' + btn_('#8a7a70') + '">Reject</a>' +
    '</div>';
}

function plainText_(added, waiting) {
  const line = p => '- ' + (p.caption || '(no caption)') +
    '\n  Approve: ' + link_('approve', p.post_id) + '\n  Reject:  ' + link_('reject', p.post_id);
  return 'New posts for the Borne to Bake website:\n\n' + added.map(line).join('\n\n') +
    (waiting.length ? '\n\nStill waiting from earlier:\n\n' + waiting.map(line).join('\n\n') : '');
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.appendRow(COLUMNS);
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('@'); // keep post ids as text
  }
  return sh;
}

function readRows_() {
  const values = sheet_().getDataRange().getValues();
  const head = values.shift() || COLUMNS;
  return values.map((v, i) => {
    const o = { _row: i + 2 };
    head.forEach((h, j) => { o[h] = v[j] instanceof Date ? v[j].toISOString() : String(v[j]); });
    return o;
  }).filter(r => r.post_id);
}

function stripRow_(r) {
  const o = {};
  COLUMNS.forEach(c => { o[c] = r[c]; });
  return o;
}

function setCell_(sheet, row, column, value) {
  sheet.getRange(row, COLUMNS.indexOf(column) + 1).setValue(value);
}

/** One token per post (any decision) or per email batch (approve all). */
function scope_(action) { return action === 'approve_all' ? 'batch' : 'post'; }

function tokenFor_(scope, id) {
  const sig = Utilities.computeHmacSha256Signature(scope + ':' + id, prop_('SECRET'));
  return Utilities.base64EncodeWebSafe(sig).replace(/=+$/, '').slice(0, 22);
}

function link_(action, id) {
  return prop_('WEB_APP_URL') + '?a=' + encodeURIComponent(action) + '&id=' + encodeURIComponent(id) +
    '&t=' + tokenFor_(scope_(action), id);
}

function btn_(color) {
  return 'display:inline-block;background:' + color + ';color:#fff;text-decoration:none;' +
    'padding:10px 22px;border-radius:6px;font-weight:bold;font-size:15px';
}

function prop_(name, optional) {
  const v = PropertiesService.getScriptProperties().getProperty(name);
  if (!v && !optional) throw new Error('Missing Script Property: ' + name);
  return v || '';
}

function fmtDate_(s) {
  const d = new Date(s);
  return isNaN(d) ? String(s) : Utilities.formatDate(d, Session.getScriptTimeZone(), 'MMM d');
}

function cap_(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function esc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Run once from the editor: creates the sheet and a SECRET if missing, and authorizes email. */
function setup() {
  sheet_();
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SECRET')) {
    props.setProperty('SECRET', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  }
  MailApp.getRemainingDailyQuota();
  Logger.log('SECRET: ' + props.getProperty('SECRET'));
  Logger.log('Now set TO_EMAIL (and optional CC_EMAIL), deploy as a web app, and set WEB_APP_URL.');
}

/** Run from the editor to send yourself a sample email (goes to TO_EMAIL). */
function sendTestEmail() {
  sendReviewEmail_([{
    post_id: 'TEST', source: 'instagram', post_url: 'https://www.instagram.com/borne_to_bake/',
    posted_on: new Date().toISOString(), caption: 'Test post – please ignore', category: 'cakes',
  }], [], 'test');
}
