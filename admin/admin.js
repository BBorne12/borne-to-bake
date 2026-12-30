/* Borne to Bake admin portal.
 *
 * Everything is saved as a change to the website's files on GitHub, through the Apps Script
 * backend (tools/admin-backend). The backend checks the PIN; this page never holds a GitHub key.
 * Open with ?mock to try it without the backend (changes stay in this browser tab).
 */
(() => {
  "use strict";

  const CFG = window.ADMIN_CONFIG || {};
  const MOCK = new URLSearchParams(location.search).has("mock");
  const CATEGORIES = [["cakes", "Custom Cakes"], ["wedding", "Wedding Cakes"], ["cupcakes", "Cupcakes"], ["cookies", "Cookies"], ["pies", "Pies"], ["corporate", "Corporate"], ["misc", "Misc."]];
  const GALLERY_START = "<!-- gallery:start";
  const GALLERY_END = "<!-- gallery:end -->";

  const state = {
    session: sessionStorage.getItem("btb-session") || "",
    sha: "",
    repo: CFG.repo || "",
    files: {},          // path -> text
    gallery: [],
    pending: { posts: [], history: [] },
    tab: location.hash === "#quote" ? "quote" : sessionStorage.getItem("btb-tab") || "posts",
    localImages: {},    // path -> data URL, for photos uploaded in this visit
    quotes: null,       // quote requests, once loaded
    quotesError: "",
    quotesSheet: "",
    dirty: false,       // unsaved edits on the current tab
  };

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------

  const $ = (sel, root = document) => root.querySelector(sel);

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k in node && typeof v !== "string") node[k] = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
    return node;
  }

  const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escAttr = (s) => escHtml(s).replace(/"/g, "&quot;");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function toast(msg, isError) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.toggle("error", !!isError);
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (t.hidden = true), isError ? 7000 : 4000);
  }

  function busy(msg) {
    $("#busy-msg").textContent = msg || "";
    $("#busy").hidden = !msg;
  }

  function fmtDate(iso) {
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso + "T12:00:00" : iso);
    if (isNaN(d)) return iso || "";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
  }

  function fmtWhen(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const mins = Math.round((Date.now() - d) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} min ago`;
    if (mins < 60 * 24) return `${Math.round(mins / 60)} hr ago`;
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function slugify(s) {
    return String(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "photo";
  }

  function uniqueImagePath(base, ext = "jpg") {
    const taken = new Set(state.gallery.map((g) => g.image));
    let path = `images/gallery/${base}.${ext}`;
    for (let n = 2; taken.has(path); n++) path = `images/gallery/${base}-${n}.${ext}`;
    return path;
  }

  function imgUrl(path) {
    if (!path) return "";
    if (state.localImages[path]) return state.localImages[path];
    if (/^(https?:|data:)/.test(path)) return path;
    if (MOCK || !state.repo || !state.sha) return "../" + path;
    return `https://raw.githubusercontent.com/${state.repo}/${state.sha}/${path}`;
  }

  // ---------------------------------------------------------------------------
  // Backend
  // ---------------------------------------------------------------------------

  async function api(action, data = {}) {
    if (MOCK) return mockApi(action, data);
    if (!CFG.backendUrl) throw new Error("The admin backend address isn't set yet (admin/config.js).");
    let res;
    try {
      // No Content-Type header: keeps this a "simple" request that Apps Script accepts.
      res = await fetch(CFG.backendUrl, { method: "POST", body: JSON.stringify({ action, session: state.session, ...data }) });
    } catch (e) {
      throw new Error("Couldn't reach the admin service. Check your internet connection and try again.");
    }
    const out = await res.json();
    if (out.error === "signed_out") {
      signOut("You were signed out. Please enter your PIN again.");
      throw new Error("Signed out");
    }
    return out;
  }

  async function loadAll() {
    const out = await api("load");
    if (!out.ok) throw new Error(out.message || out.error);
    state.sha = out.sha;
    if (out.repo) state.repo = out.repo;
    state.files = out.files;
    state.gallery = JSON.parse(out.files["content/gallery.json"] || "[]");
    state.pending = JSON.parse(out.files["content/pending.json"] || '{"posts":[],"history":[]}');
    state.pending.posts = state.pending.posts || [];
    state.pending.history = state.pending.history || [];
  }

  /** Save one change. files: [{path, text|base64|copyFrom|delete}] */
  async function save(message, files, okMessage) {
    busy("Saving…");
    try {
      const out = await api("commit", { base: state.sha, message, files });
      if (!out.ok) {
        if (out.error === "conflict") {
          busy("Reloading…");
          await loadAll();
          render();
          toast(out.message || "The site changed in the meantime. Your page was refreshed; please make the change again.", true);
          return false;
        }
        throw new Error(out.message || out.error);
      }
      state.sha = out.sha;
      for (const f of files) {
        if (typeof f.text === "string") state.files[f.path] = f.text;
        if (f.delete) delete state.files[f.path];
      }
      state.gallery = JSON.parse(state.files["content/gallery.json"] || "[]");
      state.pending = JSON.parse(state.files["content/pending.json"] || '{"posts":[],"history":[]}');
      state.dirty = false;
      toast(okMessage || "Saved! It will be on the website in about a minute.");
      watchStatus();
      return true;
    } catch (e) {
      if (e.message !== "Signed out") toast("Couldn't save: " + e.message, true);
      return false;
    } finally {
      busy("");
    }
  }

  // Shows whether the newest change is live yet.
  async function watchStatus() {
    const pill = $("#status");
    const token = (watchStatus.token = {});
    for (let i = 0; i < 40; i++) {
      if (token !== watchStatus.token) return;
      let out;
      try { out = await api("status"); } catch (e) { return; }
      if (!out.ok) return;
      if (out.live) {
        pill.textContent = "✓ Website up to date";
        pill.className = "status live";
        return;
      }
      if (out.build && out.build.status === "errored") {
        pill.textContent = "Publishing failed";
        pill.className = "status failed";
        return;
      }
      pill.textContent = "Publishing changes…";
      pill.className = "status publishing";
      await sleep(i < 6 ? 10000 : 20000);
    }
  }

  // ---------------------------------------------------------------------------
  // Reading and writing the page (index.html)
  // ---------------------------------------------------------------------------

  function editKeys(html) {
    return [...html.matchAll(/\sdata-edit="([^"]+)"/g)].map((m) => m[1]);
  }

  function findField(html, key) {
    const keyRe = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`<([a-zA-Z][a-zA-Z0-9]*)\\b([^>]*?\\sdata-edit="${keyRe}"[^>]*)>`).exec(html);
    if (!m) return null;
    const tag = m[1].toLowerCase();
    const f = {
      key, tag, attrs: m[2],
      type: (/data-edit-type="([^"]+)"/.exec(m[2]) || [])[1] || "text",
      openStart: m.index, openEnd: m.index + m[0].length,
    };
    const lineStart = html.lastIndexOf("\n", f.openStart) + 1;
    f.indent = /^\s*$/.test(html.slice(lineStart, f.openStart)) ? html.slice(lineStart, f.openStart) : "";
    if (!["img", "meta"].includes(tag)) {
      f.closeStart = html.indexOf(`</${tag}>`, f.openEnd);
      f.inner = html.slice(f.openEnd, f.closeStart);
    }
    return f;
  }

  const getAttr = (attrs, name) => {
    const m = new RegExp(`\\s${name}="([^"]*)"`).exec(attrs);
    return m ? decode(m[1]) : "";
  };

  function decode(s) {
    const t = document.createElement("textarea");
    t.innerHTML = s;
    return t.value;
  }

  // HTML -> the text shown in the editor. **bold**, line breaks, and * for menu footnote stars.
  function nodesToText(node, menu) {
    let out = "";
    node.childNodes.forEach((n) => {
      if (n.nodeType === 3) out += n.nodeValue;
      else if (n.nodeType === 1) {
        const t = n.tagName.toLowerCase();
        if (t === "br") out += "\u0001";
        else if (t === "strong" || t === "b") out += "**" + nodesToText(n, menu) + "**";
        else if (t === "sup" && menu) out += "*";
        else out += nodesToText(n, menu);
      }
    });
    return out;
  }

  function htmlToText(inner, menu) {
    const t = document.createElement("template");
    t.innerHTML = inner;
    return nodesToText(t.content, menu).replace(/\s+/g, " ").trim().replace(/ ?\u0001 ?/g, "\n");
  }

  function textToHtml(text, menu) {
    let s = escHtml(String(text).trim());
    s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    if (menu) s = s.replace(/\*/g, "<sup>*</sup>");
    return s.replace(/\r?\n/g, "<br>");
  }

  function listItems(inner) {
    const t = document.createElement("template");
    t.innerHTML = inner;
    return [...t.content.querySelectorAll("li")];
  }

  /** The editable value of a field, as plain text for a textarea. */
  function readField(html, key) {
    const f = findField(html, key);
    if (!f) return null;
    switch (f.type) {
      case "attr": return getAttr(f.attrs, "content");
      case "image": return { src: getAttr(f.attrs, "src"), alt: getAttr(f.attrs, "alt") };
      case "plain": return htmlToText(f.inner).replace(/\*\*/g, "");
      case "menutext": return htmlToText(f.inner, true);
      case "list": return listItems(f.inner).map((li) => htmlToText(li.innerHTML)).join("\n");
      case "menulist": return listItems(f.inner).map((li) => htmlToText(li.innerHTML, true)).join("\n");
      case "pairs":
        return listItems(f.inner).map((li) => {
          const name = li.querySelector("strong");
          const note = li.querySelector("span");
          const n = name ? htmlToText(name.innerHTML) : htmlToText(li.innerHTML);
          return note ? `${n} | ${htmlToText(note.innerHTML)}` : n;
        }).join("\n");
      default: return htmlToText(f.inner);
    }
  }

  function writeField(html, key, value) {
    const f = findField(html, key);
    if (!f) throw new Error("Missing field " + key);
    const replaceOpen = (open) => html.slice(0, f.openStart) + open + html.slice(f.openEnd);
    const setAttr = (open, name, val) => new RegExp(`\\s${name}="`).test(open)
      ? open.replace(new RegExp(`(\\s${name}=")[^"]*(")`), (_, a, b) => a + escAttr(val) + b)
      : open.replace(/\s*\/?>$/, ` ${name}="${escAttr(val)}">`);
    const open = html.slice(f.openStart, f.openEnd);

    if (f.type === "attr") return replaceOpen(setAttr(open, "content", value));
    if (f.type === "image") return replaceOpen(setAttr(setAttr(open, "src", value.src), "alt", value.alt));

    const lines = String(value).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const i1 = f.indent + "  ", i2 = f.indent + "    ";
    let inner;
    switch (f.type) {
      case "plain": inner = escHtml(String(value).replace(/\s+/g, " ").trim()); break;
      case "menutext": inner = textToHtml(value, true); break;
      case "list":
        inner = lines.map((l) => `\n${i1}<li>${textToHtml(l)}</li>`).join("") + `\n${f.indent}`;
        break;
      case "menulist":
        inner = lines.map((l) => /\*$/.test(l) && !/\*\*$/.test(l)
          ? `\n${i1}<li><span>${textToHtml(l.replace(/\*$/, "").trim())}<sup>*</sup></span></li>`
          : `\n${i1}<li>${textToHtml(l)}</li>`).join("") + `\n${f.indent}`;
        break;
      case "pairs":
        inner = lines.map((l) => {
          const [name, ...rest] = l.split("|");
          const note = rest.join("|").trim();
          const noteHtml = !note ? "" : /^★/.test(note)
            ? `\n${i2}<span class="badge">${textToHtml(note)}</span>`
            : `\n${i2}<span>${textToHtml(note)}</span>`;
          return `\n${i1}<li>\n${i2}<strong>${textToHtml(name)}</strong>${noteHtml}\n${i1}</li>`;
        }).join("") + `\n${f.indent}`;
        break;
      default: inner = textToHtml(value);
    }
    return html.slice(0, f.openEnd) + inner + html.slice(f.closeStart);
  }

  function renderGalleryHtml(html, items) {
    const a = html.indexOf(GALLERY_START);
    const b = html.indexOf(GALLERY_END);
    if (a < 0 || b < 0) throw new Error("Gallery markers are missing from index.html");
    const aEnd = html.indexOf("-->", a) + 3;
    const figs = items.map((g) =>
      `\n          <figure class="gallery-item" data-category="${escAttr(g.category)}">` +
      `\n            <img src="${escAttr(g.image)}" alt="${escAttr(g.alt || g.caption)}" loading="lazy">` +
      `\n            <figcaption>${escHtml(g.caption)}</figcaption>` +
      `\n          </figure>`).join("");
    return html.slice(0, aEnd) + figs + "\n          " + html.slice(b);
  }

  const toJson = (obj) => JSON.stringify(obj, null, 2) + "\n";

  // Turns a picked photo into a small JPEG (the site only needs low resolution).
  function resizeImage(file, max = 900) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        const dataUrl = c.toDataURL("image/jpeg", 0.85);
        URL.revokeObjectURL(img.src);
        resolve({ dataUrl, base64: dataUrl.split(",")[1] });
      };
      img.onerror = () => reject(new Error("That file isn't a photo this browser can open."));
      img.src = URL.createObjectURL(file);
    });
  }

  function categorySelect(value, onchange) {
    return el("select", { onchange },
      CATEGORIES.map(([v, label]) => el("option", { value: v, selected: v === value, text: label })));
  }

  function confirmLeave() {
    return !state.dirty || confirm("You have changes that aren't saved yet. Leave without saving?");
  }

  // ---------------------------------------------------------------------------
  // Tabs
  // ---------------------------------------------------------------------------

  function render() {
    document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === state.tab)));
    const n = state.pending.posts.length;
    const count = $("#posts-count");
    count.hidden = n === 0;
    count.textContent = n;
    drawQuoteCount();
    const panel = $("#panel");
    panel.replaceChildren();
    $(".savebar")?.remove();
    state.dirty = false;
    ({ posts: renderPosts, gallery: renderGallery, text: renderText, settings: renderSettings, usage: renderUsage, history: renderHistory, quote: renderQuote })[state.tab](panel);
  }

  // ----- New posts -----------------------------------------------------------

  function renderPosts(panel) {
    const posts = state.pending.posts;
    panel.append(el("div", { class: "panel-head" },
      el("h2", { text: "New posts to review" }),
      el("p", { text: "Recent Instagram and Facebook posts, collected every night. Approve the ones you want in the website gallery." })));

    if (!posts.length) {
      panel.append(el("p", { class: "empty", text: "You're all caught up. New posts show up here after the nightly check." }));
    }

    posts.forEach((p) => {
      const caption = el("input", { type: "text", value: p.caption || "" });
      const alt = el("textarea", { rows: 2 }, p.alt || "");
      let category = p.category || "cakes";
      const sources = (p.sources || []).map((s) =>
        el("a", { class: "chip", href: s.url, target: "_blank", rel: "noopener", text: s.network === "facebook" ? "Facebook ↗" : "Instagram ↗" }));

      panel.append(el("article", { class: "card post" },
        el("img", { src: imgUrl(p.image), alt: p.alt || "", loading: "lazy" }),
        el("div", {},
          el("div", { class: "meta" }, p.posted_on ? el("span", { text: "Posted " + fmtDate(p.posted_on) }) : null, ...sources),
          el("div", { class: "row2" },
            el("div", {}, el("label", { text: "Caption on the website" }), caption),
            el("div", {}, el("label", { text: "Category" }), categorySelect(category, (e) => (category = e.target.value)))),
          p.original_text ? el("details", {}, el("summary", { text: "Original post text" }), el("p", { class: "hint", text: p.original_text })) : null,
          el("details", {}, el("summary", { text: "Photo description (for screen readers)" }), alt),
          el("div", { class: "card-actions" },
            el("button", { class: "btn btn-approve", type: "button", text: "✓ Approve", onclick: () => approvePost(p, caption.value, category, alt.value) }),
            el("button", { class: "btn btn-reject", type: "button", text: "Reject", onclick: () => rejectPost(p) })))));
    });

    const hist = state.pending.history.slice(0, 30);
    if (hist.length) {
      panel.append(el("div", { class: "card" },
        el("h3", { text: "Recently reviewed" }),
        el("ul", { class: "history-list" }, hist.map((h) => el("li", {},
          el("span", { class: "tag tag-" + h.decision, text: h.decision === "approved" ? "Approved" : "Rejected" }),
          el("span", { text: h.caption || "(no caption)" }),
          el("span", { class: "when", text: fmtDate(h.date) }))))));
    }
  }

  function historyEntry(p, decision, caption) {
    return { id: p.id, caption: caption || p.caption || "", decision, date: new Date().toISOString() };
  }

  async function approvePost(p, caption, category, alt) {
    caption = caption.trim();
    if (!caption) return toast("Please give it a caption first.", true);
    const image = uniqueImagePath(slugify(caption));
    const item = { image, caption, alt: alt.trim() || caption, category };
    const gallery = [item, ...state.gallery];
    const pending = {
      posts: state.pending.posts.filter((x) => x.id !== p.id),
      history: [historyEntry(p, "approved", caption), ...state.pending.history].slice(0, 100),
    };
    await save(`Approve post "${caption}"`, [
      { path: image, copyFrom: p.image },
      { path: p.image, delete: true },
      { path: "content/gallery.json", text: toJson(gallery) },
      { path: "content/pending.json", text: toJson(pending) },
      { path: "index.html", text: renderGalleryHtml(state.files["index.html"], gallery) },
    ], "Approved! It will be in the gallery in about a minute.");
    render();
  }

  async function rejectPost(p) {
    const pending = {
      posts: state.pending.posts.filter((x) => x.id !== p.id),
      history: [historyEntry(p, "rejected"), ...state.pending.history].slice(0, 100),
    };
    await save(`Reject post "${p.caption || p.id}"`, [
      { path: p.image, delete: true },
      { path: "content/pending.json", text: toJson(pending) },
    ], "Got it, that one stays off the website.");
    render();
  }

  // ----- Quote requests ------------------------------------------------------

  const QUOTE_STATUSES = ["New", "Contacted", "Quoted", "Booked", "Declined", "Possible spam"];
  let quoteFilter = "All";

  function drawQuoteCount() {
    const n = (state.quotes || []).filter((q) => q.status === "New").length;
    $("#quotes-count").hidden = n === 0;
    $("#quotes-count").textContent = n;
  }

  async function loadQuotes() {
    let out;
    try { out = await api("quotes"); } catch (e) {
      if (e.message === "Signed out") return;
      out = { ok: false, message: e.message };
    }
    if (out.ok) {
      state.quotes = out.quotes;
      state.quotesSheet = out.sheetUrl;
      state.quotesError = "";
    } else {
      state.quotesError = out.error === "Unknown action"
        ? "Quote requests aren't switched on yet. The Apps Script code needs its update (tools/admin-backend/SETUP.md, step 7)."
        : "Couldn't load the requests: " + (out.message || out.error);
    }
    drawQuoteCount();
    if (state.tab === "quote" && !state.dirty) render();
  }

  // For changes to one request. Returns true when it was saved.
  async function quoteCall(action, data, okMessage) {
    try {
      const out = await api(action, data);
      if (!out.ok) throw new Error(out.message || out.error);
      toast(okMessage);
      return true;
    } catch (e) {
      if (e.message !== "Signed out") toast("Couldn't save: " + e.message, true);
      return false;
    }
  }

  function renderQuote(panel) {
    panel.append(
      el("div", { class: "panel-head" }, el("h2", { text: "Quote requests" }),
        el("div", { class: "card-actions quote-tools" },
          el("button", { class: "btn btn-ghost btn-small", type: "button", text: "Refresh", onclick: async (e) => {
            if (!confirmLeave()) return;
            state.dirty = false;
            e.target.disabled = true;
            await loadQuotes();
          } }),
          state.quotesSheet ? el("a", { class: "btn btn-ghost btn-small", href: state.quotesSheet, target: "_blank", rel: "noopener", text: "Open the sheet ↗" }) : null)),
      el("div", { class: "card trial-note" },
        el("p", { text: "The form is in trial: customers can't find it on the website yet. Requests you send from it show up here and in your email." }),
        el("a", { class: "btn btn-primary btn-small", href: "../quote/" + (MOCK ? "?mock" : ""), target: "_blank", rel: "noopener", text: "Open the quote form" })));

    if (state.quotesError) return panel.append(el("p", { class: "empty", text: state.quotesError }));
    if (!state.quotes) return panel.append(el("p", { class: "empty", text: "Loading requests…" }));
    if (!state.quotes.length) return panel.append(el("p", { class: "empty", text: "No requests yet." }));

    const pills = el("div", { class: "pills", role: "group", "aria-label": "Show requests by status" });
    const list = el("div", {});
    panel.append(pills, list);

    function drawPills() {
      pills.replaceChildren(...["All", ...QUOTE_STATUSES].map((s) => {
        const n = s === "All" ? state.quotes.length : state.quotes.filter((q) => q.status === s).length;
        if (!n && s !== "All" && s !== quoteFilter) return null;
        return el("button", { class: "pill", type: "button", "aria-pressed": String(s === quoteFilter), text: `${s} (${n})`, onclick: () => {
          if (!confirmLeave()) return;
          state.dirty = false;
          quoteFilter = s;
          drawPills();
          drawList();
        } });
      }).filter(Boolean));
    }

    function drawList() {
      const shown = state.quotes.filter((q) => quoteFilter === "All" || q.status === quoteFilter);
      list.replaceChildren(...(shown.length ? shown.map(card) : [el("p", { class: "empty", text: "No requests with this status." })]));
    }

    function card(q) {
      const qty = Object.entries(q.quantities || {}).map(([k, v]) => `${k}: ${v}`).join(", ");
      const details = [
        ["Date needed", fmtLongDate(q.date) + (q.flexible ? " (flexible)" : "")],
        ["Occasion", q.occasion],
        ["Serving", "About " + q.guests],
        ["Quantities", qty],
        ["Pickup or delivery", q.handoff + (q.handoff === "Delivery" && q.place ? " to " + q.place : "")],
        ["Ideas", q.ideas],
        ["Flavors", q.flavors],
        ["Allergies or dietary needs", q.allergies],
        ["Budget", q.budget],
      ].filter((r) => r[1]);

      const contacts = [
        q.phone && ["Text", "sms:+1" + q.phone, "Text " + fmtPhone(q.phone)],
        q.phone && ["Call", "tel:+1" + q.phone, "Call"],
        q.email && ["Email", "mailto:" + encodeURIComponent(q.email).replace("%40", "@"), "Email " + q.email],
      ].filter(Boolean).sort((a, b) => (b[0] === q.contact) - (a[0] === q.contact));

      const status = el("select", { "aria-label": "Status of " + q.name + "'s request", onchange: async () => {
        const before = q.status;
        status.disabled = true;
        const ok = await quoteCall("quoteUpdate", { id: q.id, status: status.value }, "Status saved.");
        status.disabled = false;
        if (ok) q.status = status.value; else status.value = before;
        article.classList.toggle("is-new", q.status === "New");
        drawQuoteCount();
        drawPills();
      } }, QUOTE_STATUSES.map((s) => el("option", { value: s, selected: s === q.status, text: s })));

      const notes = el("textarea", { rows: 2, maxlength: "3000", placeholder: "Price quoted, design decisions, anything to remember" }, q.notes || "");
      const saveNotes = el("button", { class: "btn btn-primary btn-small", type: "button", text: "Save notes", hidden: true, onclick: async () => {
        const text = notes.value;
        saveNotes.disabled = true;
        const ok = await quoteCall("quoteUpdate", { id: q.id, notes: text }, "Notes saved.");
        saveNotes.disabled = false;
        if (!ok) return;
        q.notes = text;
        checkNotes();
      } });
      const checkNotes = () => {
        saveNotes.hidden = notes.value === (q.notes || "");
        state.dirty = [...list.querySelectorAll(".quote-notes button")].some((b) => !b.hidden);
      };
      notes.addEventListener("input", checkNotes);

      const photoBox = el("div", { class: "quote-photos" });
      const article = el("article", { class: "card quote" + (q.status === "New" ? " is-new" : "") },
        el("div", { class: "quote-head" },
          el("div", {},
            el("h3", { text: q.name + (q.company ? `, ${q.company}` : "") }),
            el("p", { class: "meta", text: `${q.items.join(", ")} · received ${fmtWhen(q.received)}` })),
          status),
        el("div", { class: "card-actions" }, contacts.map(([, href, text], i) =>
          el("a", { class: "btn btn-small " + (i ? "btn-ghost" : "btn-primary"), href, text }))),
        el("p", { class: "hint", text: "Prefers: " + q.contact.toLowerCase() }),
        el("dl", { class: "quote-details" }, details.flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })])),
        q.photos ? el("div", {}, el("button", { class: "btn btn-ghost btn-small", type: "button",
          text: q.photos === 1 ? "Show 1 photo" : `Show ${q.photos} photos`, onclick: (e) => showPhotos(e.target) }), photoBox) : null,
        el("div", { class: "quote-notes" }, el("label", {}, "Private notes", notes), saveNotes),
        el("button", { class: "link-btn quote-delete", type: "button", text: "Delete this request", onclick: async () => {
          if (!confirm(`Delete ${q.name}'s request? This can't be undone in the portal.`)) return;
          if (!await quoteCall("quoteDelete", { id: q.id }, "Request deleted.")) return;
          state.quotes = state.quotes.filter((x) => x !== q);
          article.remove();
          checkNotes();
          drawQuoteCount();
          if (!state.quotes.length) render(); else drawPills();
        } }));

      async function showPhotos(button) {
        button.disabled = true;
        button.textContent = "Loading…";
        const got = await Promise.all([...Array(q.photos).keys()].map((n) => api("quotePhoto", { id: q.id, n }).catch(() => ({ ok: false }))));
        photoBox.replaceChildren(...got.map((out, i) => {
          if (!out.ok) return el("p", { class: "hint", text: `Photo ${i + 1} couldn't be loaded.` });
          const bytes = Uint8Array.from(atob(out.base64), (c) => c.charCodeAt(0));
          const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
          return el("a", { href: url, target: "_blank", title: "Open full size" }, el("img", { src: url, alt: `Inspiration photo ${i + 1} from ${q.name}` }));
        }));
        button.remove();
      }
      return article;
    }

    drawPills();
    drawList();
  }

  function fmtLongDate(d) {
    const x = new Date(d + "T12:00:00");
    return isNaN(x) ? d : x.toLocaleDateString(undefined, { weekday: "short", month: "long", day: "numeric", year: "numeric" });
  }

  // ----- Gallery -------------------------------------------------------------

  function renderGallery(panel) {
    // Work on a copy; nothing is saved until "Save changes".
    let items = state.gallery.map((g, i) => ({ ...g, _orig: i }));
    const removed = new Set();
    const uploads = {}; // image path -> base64

    const markDirty = () => {
      state.dirty = true;
      bar.hidden = false;
    };

    const bar = el("div", { class: "savebar", hidden: true },
      el("span", { text: "You have unsaved gallery changes." }),
      el("button", { class: "btn btn-ghost btn-small", type: "button", text: "Undo all", onclick: () => { state.dirty = false; render(); } }),
      el("button", { class: "btn btn-primary", type: "button", text: "Save changes", onclick: saveGallery }));
    document.body.append(bar);

    const grid = el("div", { class: "gallery-grid" });
    const fileInput = el("input", { type: "file", accept: "image/*", hidden: true, onchange: addPhoto });

    panel.append(
      el("div", { class: "panel-head" },
        el("h2", { text: `Gallery (${state.gallery.length} photos)` }),
        el("button", { class: "btn btn-primary", type: "button", text: "+ Add a photo", onclick: () => fileInput.click() })),
      el("p", { class: "hint", text: "Edit captions, change the order, or remove photos, then press Save changes. The first 12 show on the website before \"Show more\"." }),
      fileInput, grid);

    function draw() {
      grid.replaceChildren(...items.map((g, i) => {
        const gone = removed.has(g);
        const caption = el("input", { type: "text", value: g.caption, oninput: (e) => { g.caption = e.target.value; markDirty(); } });
        const alt = el("textarea", { rows: 2, oninput: (e) => { g.alt = e.target.value; markDirty(); } }, g.alt || "");
        if (g._orig === undefined) caption.classList.add("changed");
        return el("article", { class: "card gitem" + (gone ? " removed" : "") },
          el("img", { class: "thumb", src: imgUrl(g.image), alt: "", loading: "lazy" }),
          el("div", { class: "pos", text: g._orig === undefined ? "New photo" : `#${i + 1}` }),
          el("label", { text: "Caption" }), caption,
          el("label", { text: "Category" }), categorySelect(g.category, (e) => { g.category = e.target.value; markDirty(); }),
          el("details", {}, el("summary", { text: "Photo description" }), alt),
          el("div", { class: "tools" },
            el("button", { class: "btn btn-ghost btn-small", type: "button", title: "Move earlier", text: "←", disabled: i === 0, onclick: () => move(i, -1) }),
            el("button", { class: "btn btn-ghost btn-small", type: "button", title: "Move later", text: "→", disabled: i === items.length - 1, onclick: () => move(i, 1) }),
            el("button", { class: "btn btn-ghost btn-small", type: "button", title: "Move to the front", text: "⇤", disabled: i === 0, onclick: () => move(i, -i) }),
            gone
              ? el("button", { class: "btn btn-ghost btn-small", type: "button", text: "Keep", onclick: () => { removed.delete(g); markDirty(); draw(); } })
              : el("button", { class: "btn btn-danger btn-small", type: "button", text: "Remove", onclick: () => { removed.add(g); markDirty(); draw(); } })));
      }));
    }

    function move(i, d) {
      const [g] = items.splice(i, 1);
      items.splice(i + d, 0, g);
      markDirty();
      draw();
    }

    async function addPhoto(e) {
      const file = e.target.files[0];
      e.target.value = "";
      if (!file) return;
      try {
        busy("Preparing photo…");
        const { dataUrl, base64 } = await resizeImage(file);
        const name = prompt("Caption for this photo (you can change it later):", "") || "New bake";
        const image = uniqueImagePath(slugify(name) + "-" + Date.now().toString(36));
        state.localImages[image] = dataUrl;
        uploads[image] = base64;
        items.unshift({ image, caption: name, alt: name, category: "cakes" });
        markDirty();
        draw();
      } catch (err) {
        toast(err.message, true);
      } finally {
        busy("");
      }
    }

    async function saveGallery() {
      const kept = items.filter((g) => !removed.has(g));
      if (kept.some((g) => !g.caption.trim())) return toast("Every photo needs a caption.", true);
      const clean = kept.map(({ image, caption, alt, category }) =>
        ({ image, caption: caption.trim(), alt: (alt || caption).trim(), category }));
      const files = [
        ...Object.entries(uploads).filter(([p]) => kept.some((g) => g.image === p)).map(([path, base64]) => ({ path, base64 })),
        ...[...removed].filter((g) => g._orig !== undefined).map((g) => ({ path: g.image, delete: true })),
        { path: "content/gallery.json", text: toJson(clean) },
        { path: "index.html", text: renderGalleryHtml(state.files["index.html"], clean) },
      ];
      const parts = [];
      if (removed.size) parts.push(`remove ${removed.size}`);
      const added = kept.filter((g) => g._orig === undefined).length;
      if (added) parts.push(`add ${added}`);
      const ok = await save("Update gallery" + (parts.length ? ` (${parts.join(", ")})` : ""), files);
      if (ok) render();
    }

    draw();
  }

  // ----- Website text --------------------------------------------------------

  const GROUPS = [
    ["hero", "Top of the page"],
    ["offer", "What we bake (the four cards)"],
    ["gallery", "Gallery heading"],
    ["menu", "Holiday menu"],
    ["nav", "Top menu"],
    ["about", "About"],
    ["order", "How to order"],
    ["corporate", "Corporate orders"],
    ["contact", "Contact"],
    ["footer", "Footer"],
    ["seo", "Google & link previews"],
  ];

  const LABELS = {
    "hero.eyebrow": "Small line above the headline", "hero.title": "Headline", "hero.lead": "Intro sentence",
    "offer1.title": "Card 1 title", "offer1.text": "Card 1 text", "offer2.title": "Card 2 title", "offer2.text": "Card 2 text",
    "offer3.title": "Card 3 title", "offer3.text": "Card 3 text", "offer4.title": "Card 4 title", "offer4.text": "Card 4 text",
    "corporate.photo": "Photo", "corporate.script": "Handwritten line", "corporate.heading": "Heading",
    "corporate.text": "Paragraph", "corporate.points": "Highlights list", "corporate.button": "Button text",
    "gallery.script": "Handwritten line", "gallery.heading": "Heading", "gallery.intro": "Intro",
    "menu.script": "Handwritten line", "menu.heading": "Heading", "menu.intro": "Intro",
    "menu.col1.title": "Left column title", "menu.col1.price": "Left column price", "menu.col1.sub": "Left column note",
    "menu.col1.items": "Left column items", "menu.col1.footnote": "Left column footnote",
    "menu.col2.title": "Right column title", "menu.col2.price": "Right column price", "menu.col2.items": "Right column items",
    "menu.note1": "Note 1", "menu.note2": "Note 2", "menu.button": "Button text",
    "nav.menu": "Holiday menu link text",
    "about.photo": "Photo", "about.script": "Handwritten line", "about.heading": "Heading",
    "about.p1": "First paragraph", "about.p2": "Second paragraph", "about.points": "Highlights list",
    "order.script": "Handwritten line", "order.heading": "Heading", "order.intro": "Intro",
    "order.step1.title": "Step 1 title", "order.step2.title": "Step 2 title", "order.step2.text": "Step 2 text",
    "order.step3.title": "Step 3 title", "order.step3.text": "Step 3 text", "order.note": "Note under the steps",
    "contact.script": "Handwritten line", "contact.heading": "Heading", "contact.intro": "Intro",
    "contact.phone_note": "Note under the phone number", "contact.location": "Location line", "contact.button": "Button text",
    "contact.social_title": "Social box title", "contact.social_text": "Social box text",
    "footer.name": "Name line", "footer.disclaimer": "Cottage food disclaimer", "footer.privacy": "Visit statistics note",
    "seo.title": "Browser tab & Google title", "seo.description": "Google description",
  };

  const HINTS = {
    list: "One item per line.",
    menulist: "One pie per line. End a line with * to add the footnote star.",
    menutext: "Start with * to show the footnote star.",
    pairs: "One pie per line, as Name | note (the note is optional). Start the note with ★ to show it as a highlight.",
  };

  function renderText(panel) {
    const html = state.files["index.html"];
    const keys = editKeys(html).filter((k) => k !== "announcement");
    panel.append(el("div", { class: "panel-head" },
      el("h2", { text: "Website text" }),
      el("p", { text: "Change the words on the website. Each section saves on its own." })));

    for (const [group, title] of GROUPS) {
      const groupKeys = keys.filter((k) => k.split(".")[0].replace(/\d+$/, "") === group);
      if (!groupKeys.length) continue;
      const inputs = [];
      const card = el("section", { class: "card group" }, el("h3", { text: title }),
        el("p", { class: "hint", text: "Tip: put **double stars** around words to make them bold." }));
      const saveBtn = el("button", { class: "btn btn-primary", type: "button", text: "Save " + title.toLowerCase(), disabled: true });

      for (const key of groupKeys) {
        const f = findField(html, key);
        const value = readField(html, key);
        const label = LABELS[key] || key;
        if (f.type === "image") {
          const preview = el("img", { src: imgUrl(value.src), alt: "" });
          const altInput = el("input", { type: "text", value: value.alt });
          const entry = { key, type: "image", value: { ...value }, original: value, upload: null };
          const pick = el("input", {
            type: "file", accept: "image/*", hidden: true, onchange: async (e) => {
              const file = e.target.files[0];
              if (!file) return;
              try {
                const { dataUrl, base64 } = await resizeImage(file, 1000);
                const path = `images/site/${key.replace(/\W+/g, "-")}-${Date.now().toString(36)}.jpg`;
                state.localImages[path] = dataUrl;
                entry.value.src = path;
                entry.upload = { path, base64 };
                preview.src = dataUrl;
                changed();
              } catch (err) { toast(err.message, true); }
            },
          });
          altInput.addEventListener("input", () => { entry.value.alt = altInput.value; changed(); });
          inputs.push(entry);
          card.append(el("label", { text: label }),
            el("div", { class: "field-image" }, preview,
              el("div", {}, el("button", { class: "btn btn-ghost btn-small", type: "button", text: "Choose a new photo", onclick: () => pick.click() }), pick)),
            el("label", { text: "Photo description" }), altInput);
          continue;
        }
        const multiline = ["list", "menulist", "pairs"].includes(f.type) || String(value).length > 70 || /\n/.test(value);
        const input = multiline
          ? el("textarea", { rows: Math.max(2, Math.min(10, String(value).split("\n").length + (String(value).length > 140 ? 2 : 0))) }, value)
          : el("input", { type: "text", value });
        const entry = { key, type: f.type, original: value, input };
        input.addEventListener("input", () => { input.classList.toggle("changed", input.value !== value); changed(); });
        inputs.push(entry);
        card.append(el("label", { text: label }), input, HINTS[f.type] ? el("p", { class: "hint", text: HINTS[f.type] }) : null);
      }

      function changed() {
        const any = inputs.some((e) => e.type === "image"
          ? e.value.src !== e.original.src || e.value.alt !== e.original.alt
          : e.input.value !== e.original);
        saveBtn.disabled = !any;
        state.dirty = any || [...document.querySelectorAll(".group .btn-primary")].some((b) => b !== saveBtn && !b.disabled);
      }

      saveBtn.addEventListener("click", async () => {
        let next = state.files["index.html"];
        const files = [];
        for (const e of inputs) {
          if (e.type === "image") {
            if (e.value.src === e.original.src && e.value.alt === e.original.alt) continue;
            next = writeField(next, e.key, e.value);
            if (e.upload) files.push(e.upload);
          } else if (e.input.value !== e.original) {
            next = writeField(next, e.key, e.input.value);
          }
        }
        files.push({ path: "index.html", text: next });
        if (await save(`Edit ${title.toLowerCase()} text`, files)) render();
      });

      card.append(el("div", { class: "card-actions" }, saveBtn));
      panel.append(card);
    }
  }

  // ----- Settings ------------------------------------------------------------

  function fmtPhone(d) { return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`; }

  function renderSettings(panel) {
    const html = state.files["index.html"];
    const js = state.files["script.js"] || "";
    panel.append(el("div", { class: "panel-head" }, el("h2", { text: "Settings" })));

    // Announcement banner
    const ann = el("textarea", { rows: 2 }, readField(html, "announcement") || "");
    panel.append(el("section", { class: "card" },
      el("h3", { text: "Announcement banner" }),
      el("p", { class: "hint", text: "A short message across the very top of the website, like \"Now taking Christmas pie orders through Dec 20!\" Leave it empty to hide the banner. Put **double stars** around words to make them bold." }),
      ann,
      el("div", { class: "card-actions" },
        el("button", { class: "btn btn-primary", type: "button", text: "Save banner", onclick: () => saveBanner(ann.value) }),
        el("button", { class: "btn btn-ghost", type: "button", text: "Remove banner", onclick: () => saveBanner("") }))));

    async function saveBanner(text) {
      const next = writeField(state.files["index.html"], "announcement", text);
      if (await save(text.trim() ? "Update announcement banner" : "Remove announcement banner", [{ path: "index.html", text: next }])) render();
    }

    // Holiday menu on/off
    const menuShown = !/<section[^>]*data-toggle="menu"[^>]*\shidden/.test(html);
    panel.append(el("section", { class: "card" },
      el("h3", { text: "Holiday menu" }),
      el("p", { class: "hint", text: "Hide the holiday menu (and its link in the top menu) when it's out of season. Its text stays saved for next time; edit it under Website text." }),
      el("p", {}, el("strong", { text: menuShown ? "The holiday menu is showing on the website." : "The holiday menu is hidden." })),
      el("button", {
        class: "btn " + (menuShown ? "btn-ghost" : "btn-primary"), type: "button",
        text: menuShown ? "Hide the holiday menu" : "Show the holiday menu",
        onclick: async () => {
          const next = state.files["index.html"].replace(/(<[a-z]+\b[^>]*\sdata-toggle="menu")( hidden)?/g, (_, a) => a + (menuShown ? " hidden" : ""));
          if (await save(menuShown ? "Hide holiday menu" : "Show holiday menu", [{ path: "index.html", text: next }])) render();
        },
      })));

    // Contact details
    const phoneDigits = (/sms:\+1(\d{10})/.exec(html) || [])[1] || "";
    const email = (/mailto:([^"?]+)/.exec(html) || [])[1] || "";
    const fb = (/facebook:\s*"([^"]*)"/.exec(js) || [])[1] || "";
    const ig = (/instagram:\s*"([^"]*)"/.exec(js) || [])[1] || "";
    const phoneIn = el("input", { type: "tel", value: phoneDigits ? fmtPhone(phoneDigits) : "" });
    const emailIn = el("input", { type: "email", value: email });
    const fbIn = el("input", { type: "url", value: fb });
    const igIn = el("input", { type: "url", value: ig });

    panel.append(el("section", { class: "card" },
      el("h3", { text: "Contact details & social links" }),
      el("p", { class: "hint", text: "Changes every place these appear on the website (text buttons, email link, social icons)." }),
      el("label", { text: "Phone number for texts and calls" }), phoneIn,
      el("label", { text: "Email address" }), emailIn,
      el("label", { text: "Facebook page address" }), fbIn,
      el("label", { text: "Instagram page address" }), igIn,
      el("div", { class: "card-actions" }, el("button", {
        class: "btn btn-primary", type: "button", text: "Save contact details",
        onclick: async () => {
          const digits = phoneIn.value.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
          if (digits.length !== 10) return toast("Please enter a 10-digit phone number.", true);
          const newEmail = emailIn.value.trim();
          if (!/^[^\s@"<>]+@[^\s@"<>]+\.[a-z]{2,}$/i.test(newEmail)) return toast("Please enter a valid email address.", true);
          const urlOk = (u) => /^https:\/\/(www\.)?(facebook|instagram)\.com\/[^\s"<>]+$/i.test(u.trim());
          if (!urlOk(fbIn.value) || !urlOk(igIn.value)) return toast("Social links should start with https://www.facebook.com/ or https://www.instagram.com/", true);
          let nextHtml = state.files["index.html"];
          if (phoneDigits) nextHtml = nextHtml.split("+1" + phoneDigits).join("+1" + digits).split(fmtPhone(phoneDigits)).join(fmtPhone(digits));
          if (email) nextHtml = nextHtml.split(email).join(newEmail);
          const nextJs = state.files["script.js"]
            .replace(/(facebook:\s*")[^"]*(")/, (_, a, b) => a + fbIn.value.trim() + b)
            .replace(/(instagram:\s*")[^"]*(")/, (_, a, b) => a + igIn.value.trim() + b);
          const files = [];
          if (nextHtml !== state.files["index.html"]) files.push({ path: "index.html", text: nextHtml });
          if (nextJs !== state.files["script.js"]) files.push({ path: "script.js", text: nextJs });
          if (!files.length) return toast("Nothing changed.");
          if (await save("Update contact details", files)) render();
        },
      }))));

    // Change PIN
    const curPin = el("input", { type: "password", inputmode: "numeric", autocomplete: "current-password" });
    const newPin = el("input", { type: "password", inputmode: "numeric", autocomplete: "new-password" });
    const newPin2 = el("input", { type: "password", inputmode: "numeric", autocomplete: "new-password" });
    panel.append(el("section", { class: "card" },
      el("h3", { text: "Change the PIN" }),
      el("p", { class: "hint", text: "4 to 12 digits. Longer is safer. After 5 wrong tries, sign-in locks for an hour. If the PIN is ever forgotten, it can be looked up or reset from the admin service." }),
      el("label", { text: "Current PIN" }), curPin,
      el("label", { text: "New PIN" }), newPin,
      el("label", { text: "New PIN again" }), newPin2,
      el("div", { class: "card-actions" }, el("button", {
        class: "btn btn-primary", type: "button", text: "Change PIN",
        onclick: async () => {
          if (!/^\d{4,12}$/.test(newPin.value)) return toast("The new PIN must be 4 to 12 digits.", true);
          if (newPin.value !== newPin2.value) return toast("The two new PINs don't match.", true);
          busy("Saving…");
          try {
            const out = await api("changePin", { current: curPin.value, next: newPin.value });
            if (!out.ok) throw new Error(out.message || out.error);
            curPin.value = newPin.value = newPin2.value = "";
            toast("PIN changed. Use the new PIN next time you sign in.");
          } catch (e) {
            if (e.message !== "Signed out") toast(e.message, true);
          } finally { busy(""); }
        },
      }))));
  }

  // ----- Site usage ----------------------------------------------------------

  const fmtSecs = (s) => !s ? "–" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  const fmtNum = (n) => Number(n || 0).toLocaleString();

  function usageChart(daily) {
    const W = 760, H = 210, L = 34, R = 8, T = 10, B = 26;
    const pw = W - L - R, ph = H - T - B;
    const raw = Math.max(1, ...daily.map((d) => d.visits));
    const step = raw <= 5 ? 1 : raw <= 10 ? 2 : raw <= 25 ? 5 : raw <= 50 ? 10 : Math.pow(10, Math.floor(Math.log10(raw))) * (raw / Math.pow(10, Math.floor(Math.log10(raw))) > 5 ? 2 : 1);
    const max = Math.ceil(raw / step) * step;
    const band = pw / daily.length;
    const bw = Math.max(1, band - 2);
    const y = (v) => T + ph - (v / max) * ph;
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("class", "chart-svg");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Visits per day");
    const add = (tag, attrs, text) => {
      const n = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      if (text !== undefined) n.textContent = text;
      svg.append(n);
      return n;
    };
    for (let v = 0; v <= max; v += step) {
      add("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v === 0 ? "axis" : "grid" });
      add("text", { x: L - 6, y: y(v) + 4, class: "tick", "text-anchor": "end" }, v);
    }
    const every = Math.ceil(daily.length / 7);
    const tip = el("div", { class: "chart-tip", hidden: true });
    daily.forEach((d, i) => {
      const x = L + i * band + 1;
      if (d.visits > 0) {
        const top = y(d.visits), h = T + ph - top, r = Math.min(4, h, bw / 2);
        add("path", { class: "bar", d: `M${x},${T + ph} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${T + ph} Z` });
      }
      if ((daily.length - 1 - i) % every === 0) {
        add("text", { x: x + bw / 2, y: H - 8, class: "tick", "text-anchor": "middle" }, fmtDate(d.date).replace(/, \d{4}$/, ""));
      }
      const hit = add("rect", { x: L + i * band, y: T, width: band, height: ph, class: "hit" });
      const show = () => {
        tip.replaceChildren(el("strong", { text: fmtDate(d.date) }), el("br"),
          `${fmtNum(d.visits)} visit${d.visits === 1 ? "" : "s"} · ${fmtNum(d.unique)} unique`);
        tip.hidden = false;
        const box = svg.getBoundingClientRect(), s = box.width / W;
        tip.style.left = Math.min(box.width - 150, Math.max(0, (x + bw / 2) * s - 75)) + "px";
        tip.style.top = Math.max(0, y(d.visits) * s - 54) + "px";
      };
      hit.addEventListener("mouseenter", show);
      hit.addEventListener("click", show);
      hit.addEventListener("mouseleave", () => (tip.hidden = true));
    });
    const table = el("table", { class: "usage-table" },
      el("thead", {}, el("tr", {}, el("th", { text: "Day" }), el("th", { text: "Visits" }), el("th", { text: "Unique visitors" }))),
      el("tbody", {}, [...daily].reverse().map((d) => el("tr", {}, el("td", { text: fmtDate(d.date) }), el("td", { text: fmtNum(d.visits) }), el("td", { text: fmtNum(d.unique) })))));
    return el("div", {}, el("div", { class: "chart-wrap" }, svg, tip), el("details", {}, el("summary", { text: "Show as a table" }), table));
  }

  function rankedList(title, items, opts = {}) {
    const card = el("section", { class: "card" }, el("h3", { text: title }));
    if (opts.hint) card.append(el("p", { class: "hint", text: opts.hint }));
    if (!items.length) { card.append(el("p", { class: "hint", text: "Nothing yet." })); return card; }
    const max = items[0].count;
    card.append(el("ul", { class: "ranked" }, items.slice(0, opts.limit || 10).map((it) => {
      const thumb = opts.thumb && opts.thumb(it.name);
      return el("li", {},
        thumb ? el("img", { src: thumb, alt: "", loading: "lazy" }) : null,
        el("div", { class: "ranked-main" },
          el("div", { class: "ranked-row" },
            el("span", { class: "ranked-name", text: it.name }),
            el("span", { class: "ranked-val", text: fmtNum(it.count) + (opts.unique && it.unique ? ` · ${fmtNum(it.unique)} ${it.unique === 1 ? "person" : "people"}` : "") })),
          el("div", { class: "ranked-bar" }, el("span", { style: `width:${Math.max(2, (it.count / max) * 100)}%` }))));
    })));
    return card;
  }

  async function renderUsage(panel) {
    const days = Number(sessionStorage.getItem("btb-usage-days")) || 30;
    const ranges = [[7, "7 days"], [30, "30 days"], [90, "90 days"], [365, "1 year"]];
    const noTrack = !!localStorage.getItem("btb-no-track");
    panel.append(
      el("div", { class: "panel-head" },
        el("h2", { text: "Site usage" }),
        el("div", { class: "range", role: "group", "aria-label": "Time range" }, ranges.map(([d, label]) =>
          el("button", { type: "button", class: d === days ? "on" : "", text: label, onclick: () => { sessionStorage.setItem("btb-usage-days", d); render(); } })))),
      MOCK ? el("p", { class: "hint", text: "Test mode: these numbers are made up." }) : null);
    const body = el("div", {}, el("p", { class: "hint", text: "Loading…" }));
    panel.append(body);

    let s;
    try { s = await api("stats", { days }); } catch (e) { body.replaceChildren(el("p", { text: e.message })); return; }
    if (!s.ok) { body.replaceChildren(el("p", { text: s.message || s.error })); return; }

    const t = s.totals;
    const tile = (label, value, note) => el("div", { class: "tile" },
      el("div", { class: "tile-label", text: label }), el("div", { class: "tile-value", text: value }), note ? el("div", { class: "tile-note", text: note }) : null);
    const byCaption = Object.fromEntries(state.gallery.map((g) => [g.caption, imgUrl(g.image)]));

    body.replaceChildren(
      el("div", { class: "tiles" },
        tile("Visits", fmtNum(t.visits)),
        tile("Unique visitors", fmtNum(t.uniqueIps), "different IP addresses"),
        tile("Returning visitors", fmtNum(t.returning), "came back more than once"),
        tile("Average time on site", fmtSecs(t.avgSeconds)),
        tile("Photos viewed", fmtNum(t.photoViews)),
        tile("Text, call & email taps", fmtNum(t.contactTaps))),
      el("section", { class: "card" }, el("h3", { text: "Visits per day" }), usageChart(s.daily)),
      el("div", { class: "usage-grid" },
        rankedList("Where visitors are from", s.locations, { unique: true, hint: "Approximate, based on IP address. Phones often show the carrier's nearest city." }),
        rankedList("How they found the site", s.referrers, { unique: true }),
        rankedList("Most viewed photos", s.photos, { thumb: (name) => byCaption[name] }),
        rankedList("What they tapped", s.clicks),
        rankedList("Sections people scrolled to", s.sections),
        rankedList("Devices", s.devices, { unique: true }),
        rankedList("Browsers", s.browsers, { limit: 8 })),
      el("section", { class: "card" },
        el("h3", { text: "Recent visits" }),
        s.recent.length ? el("div", { class: "table-scroll" }, el("table", { class: "usage-table" },
          el("thead", {}, el("tr", {}, ["When", "Where", "IP address", "Device", "Came from", "Photos", "Taps", "Time"].map((h) => el("th", { text: h })))),
          el("tbody", {}, s.recent.map((v) => el("tr", {},
            el("td", { text: fmtWhen(v.time) }),
            el("td", { text: v.place, title: v.network || "" }),
            el("td", { class: "mono", text: v.ip || "–" }),
            el("td", { text: [v.device, v.browser].filter(Boolean).join(", ") }),
            el("td", { text: v.referrer }),
            el("td", { text: v.photos }),
            el("td", { text: v.clicks }),
            el("td", { text: fmtSecs(v.seconds) + (v.returning ? " ↻" : "") })))))) : el("p", { class: "hint", text: "No visits yet." }),
        el("p", { class: "hint", text: "↻ = returning visitor. Hover a location to see the internet provider." })),
      el("section", { class: "card" },
        el("label", { class: "switch" },
          el("input", { type: "checkbox", checked: noTrack, onchange: (e) => {
            if (e.target.checked) localStorage.setItem("btb-no-track", "1"); else localStorage.removeItem("btb-no-track");
            toast(e.target.checked ? "Visits from this device won't be counted." : "Visits from this device will be counted.");
          } }),
          "Don't count my own visits from this device"),
        el("p", { class: "hint", text: "This is turned on automatically on any device that signs in here." }),
        s.sheetUrl ? el("p", {}, el("a", { href: s.sheetUrl, target: "_blank", rel: "noopener", text: "Open all the raw data (Google Sheet) ↗" })) : null));
  }

  function mockStats(days) {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const daily = Array.from({ length: days }, (_, i) => {
      const d = new Date(Date.now() - (days - 1 - i) * 86400000);
      const visits = Math.round(rnd() * 14 + (d.getDay() === 0 || d.getDay() === 6 ? 8 : 2));
      return { date: d.toISOString().slice(0, 10), visits, unique: Math.max(0, visits - Math.round(rnd() * 3)) };
    });
    const total = daily.reduce((a, d) => a + d.visits, 0);
    const list = (names, scale) => names.map((n, i) => ({ name: n, count: Math.max(1, Math.round(total * scale / (i + 1.4))), unique: Math.max(1, Math.round(total * scale * 0.8 / (i + 1.6))) }));
    return {
      ok: true, days, sheetUrl: "",
      totals: { visits: total, uniqueIps: Math.round(total * 0.72), uniqueDevices: Math.round(total * 0.75), returning: Math.round(total * 0.18), avgSeconds: 94, photoViews: Math.round(total * 1.9), contactTaps: Math.round(total * 0.11) },
      daily,
      locations: list(["Carmel, Indiana, United States", "Indianapolis, Indiana, United States", "Westfield, Indiana, United States", "Fishers, Indiana, United States", "Zionsville, Indiana, United States"], 0.5),
      referrers: list(["Facebook", "Instagram", "Direct (typed or bookmarked)", "Google"], 0.45),
      photos: list(state.gallery.slice(0, 6).map((g) => g.caption), 0.4),
      clicks: list(["Text: Text us about an order", "Social: Instagram", "Gallery filter: Cakes", "Menu: Holiday Menu", "Email: tiffanybornetobake@gmail.com"], 0.12),
      sections: list(["Gallery", "Holiday menu", "How to order", "Contact", "About"], 0.6),
      devices: list(["Phone", "Computer", "Tablet"], 0.6),
      browsers: list(["Safari on iOS", "Facebook app on iOS", "Chrome on Android", "Chrome on Windows"], 0.4),
      recent: Array.from({ length: 12 }, (_, i) => ({
        time: new Date(Date.now() - i * 3.7 * 3600000).toISOString(), ip: `73.${100 + i}.${(i * 37) % 255}.${(i * 91) % 255}`,
        place: ["Carmel, Indiana, United States", "Indianapolis, Indiana, United States", "Fishers, Indiana, United States"][i % 3],
        network: "Comcast Cable", device: i % 3 ? "Phone" : "Computer", browser: i % 3 ? "Safari" : "Chrome",
        referrer: ["Facebook", "Instagram", "Direct (typed or bookmarked)"][i % 3], returning: i % 4 === 0,
        photos: (i * 3) % 7, clicks: i % 3, seconds: 30 + ((i * 47) % 200),
      })),
    };
  }

  // ----- Recent changes ------------------------------------------------------

  async function renderHistory(panel) {
    panel.append(el("div", { class: "panel-head" },
      el("h2", { text: "Recent changes" }),
      el("a", { class: "btn btn-ghost btn-small", href: "../", target: "_blank", rel: "noopener", text: "View the website ↗" })));
    const box = el("section", { class: "card" }, el("p", { class: "hint", text: "Loading…" }));
    panel.append(box);
    let out;
    try { out = await api("history"); } catch (e) { box.replaceChildren(el("p", { text: e.message })); return; }
    if (!out.ok) { box.replaceChildren(el("p", { text: out.message || out.error })); return; }
    const list = el("ul", { class: "history-list" }, out.commits.map((c, i) => el("li", {},
      el("span", { text: c.message.replace(/^Admin: /, "") }),
      c.fromPortal ? null : el("span", { class: "chip", text: "website update" }),
      el("span", { class: "when", text: fmtWhen(c.date) }),
      i === 0 && c.fromPortal ? el("button", {
        class: "btn btn-ghost btn-small", type: "button", text: "Undo",
        onclick: async () => {
          if (!confirm(`Undo "${c.message.replace(/^Admin: /, "")}"?`)) return;
          busy("Undoing…");
          try {
            const r = await api("undo", { sha: c.sha });
            if (!r.ok) throw new Error(r.message || r.error);
            await loadAll();
            toast("Undone. The website will update in about a minute.");
            watchStatus();
            render();
          } catch (e) { toast(e.message, true); } finally { busy(""); }
        },
      }) : null)));
    box.replaceChildren(
      el("p", { class: "hint", text: "The most recent change made here can be undone. \"Website update\" means a change made outside the portal, like the nightly post check." }),
      list);
  }

  // ---------------------------------------------------------------------------
  // Sign in / out
  // ---------------------------------------------------------------------------

  function signOut(message) {
    if (state.session && !MOCK) api("logout").catch(() => {});
    state.session = "";
    state.quotes = null;
    sessionStorage.removeItem("btb-session");
    $("#app").hidden = true;
    $("#login").hidden = false;
    $("#login-msg").textContent = message || "";
    $("#pin").value = "";
    $("#pin").focus();
  }

  async function enterPortal() {
    busy("Loading…");
    try {
      await loadAll();
      $("#login").hidden = true;
      $("#app").hidden = false;
      render();
      watchStatus();
      loadQuotes();
    } catch (e) {
      if (e.message !== "Signed out") signOut(e.message);
    } finally {
      busy("");
    }
  }

  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = $("#login-msg");
    msg.textContent = "";
    busy("Checking…");
    try {
      const out = await api("login", { pin: $("#pin").value });
      if (!out.ok) {
        msg.textContent = out.message + (out.triesLeft ? ` (${out.triesLeft} tries left)` : "");
        $("#pin").value = "";
        return;
      }
      state.session = out.session;
      sessionStorage.setItem("btb-session", out.session);
      localStorage.setItem("btb-no-track", "1"); // don't count the admin's own visits
      await enterPortal();
    } catch (err) {
      msg.textContent = err.message;
    } finally {
      busy("");
    }
  });

  $("#sign-out").addEventListener("click", () => { if (confirmLeave()) signOut(); });

  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.tab === state.tab || !confirmLeave()) return;
    state.tab = b.dataset.tab;
    sessionStorage.setItem("btb-tab", state.tab);
    render();
  }));

  window.addEventListener("beforeunload", (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ""; } });

  // ---------------------------------------------------------------------------
  // Test mode (?mock): no backend, nothing leaves the browser
  // ---------------------------------------------------------------------------

  const mock = { store: null, n: 1, commits: [] };

  async function mockApi(action, d) {
    await sleep(250);
    if (action === "login") {
      // Test mode only: any PIN works. The real PIN is checked by the backend and never appears here.
      return { ok: true, session: "mock" };
    }
    if (action === "load") {
      if (!mock.store) {
        mock.store = {};
        for (const p of ["index.html", "script.js", "content/gallery.json", "content/pending.json"]) {
          const r = await fetch("../" + p, { cache: "no-store" });
          mock.store[p] = r.ok ? await r.text() : null;
        }
        const pend = JSON.parse(mock.store["content/pending.json"] || '{"posts":[],"history":[]}');
        if (!pend.posts.length) {
          pend.posts = [
            { id: "MOCK1", image: "images/pending/MOCK1.jpg", caption: "Blackberry Buttercream Cake", alt: "Test post", category: "cakes", posted_on: "2026-12-12",
              sources: [{ network: "instagram", url: "https://www.instagram.com/borne_to_bake/" }, { network: "facebook", url: "https://www.facebook.com/TiffanyBornetoBake/" }],
              original_text: "Sample post text for test mode." },
            { id: "MOCK2", image: "images/pending/MOCK2.jpg", caption: "Christmas Cookie Box", alt: "Test post", category: "cookies", posted_on: "2026-12-13",
              sources: [{ network: "instagram", url: "https://www.instagram.com/borne_to_bake/" }] },
          ];
          state.localImages["images/pending/MOCK1.jpg"] = "../images/gallery/blackberry-cake.jpg";
          state.localImages["images/pending/MOCK2.jpg"] = "../images/gallery/christmas-sugar-cookies.jpg";
          mock.store["content/pending.json"] = toJson(pend);
        }
      }
      return { ok: true, sha: "mock" + mock.n, files: { ...mock.store } };
    }
    if (action === "commit") {
      if (d.base !== "mock" + mock.n) return { ok: false, error: "conflict", message: "Conflict (test mode)." };
      for (const f of d.files) {
        if (typeof f.text === "string") mock.store[f.path] = f.text;
        if (f.copyFrom) state.localImages[f.path] = imgUrl(f.copyFrom);
      }
      mock.n++;
      mock.commits.unshift({ sha: "mock" + mock.n, message: "Admin: " + d.message, date: new Date().toISOString(), fromPortal: true });
      window.__mockCommits = (window.__mockCommits || []).concat([{ message: d.message, files: d.files.map((f) => ({ ...f, base64: f.base64 ? `(${f.base64.length} chars)` : undefined })) }]);
      return { ok: true, sha: "mock" + mock.n };
    }
    if (action === "history") {
      return { ok: true, commits: mock.commits.concat([{ sha: "x", message: "Nightly post check", date: "2026-12-14T14:05:00Z", fromPortal: false }]) };
    }
    if (action === "undo") return { ok: false, message: "Undo isn't available in test mode." };
    if (action === "changePin") return /^\d{4,12}$/.test(d.next) ? { ok: true } : { ok: false, message: "Bad PIN" };
    if (action === "stats") return mockStats(d.days);
    if (action === "quotes") {
      mock.quotes = mock.quotes || [
        { id: "mockquote1", name: "Sample Customer", company: "", contact: "Text", phone: "3175550100", email: "sample@example.com", items: ["Cake", "Cupcakes"],
          occasion: "Birthday", date: "2027-02-20", flexible: true, guests: 25, quantities: { Cupcakes: "2 dozen" }, handoff: "Delivery", place: "Zionsville",
          ideas: "Pastel butterflies", flavors: "Lemon with raspberry", allergies: "", budget: "", photos: 2, received: new Date(Date.now() - 36e5).toISOString(), status: "New", notes: "" },
        { id: "mockquote2", name: "Sample Office", company: "Example Co.", contact: "Email", phone: "", email: "office@example.com", items: ["Cookies"],
          occasion: "Corporate", date: "2027-03-05", flexible: false, guests: 80, quantities: {}, handoff: "Pickup", place: "",
          ideas: "", flavors: "", allergies: "One nut allergy", budget: "", photos: 0, received: "2026-12-28T15:00:00Z", status: "Quoted", notes: "Sent the price Monday" },
      ];
      return { ok: true, sheetUrl: "https://docs.google.com/", quotes: mock.quotes.map((q) => ({ ...q })) };
    }
    if (action === "quoteUpdate") {
      const q = mock.quotes.find((x) => x.id === d.id);
      for (const k of ["status", "notes"]) if (d[k] !== undefined) q[k] = d[k];
      return { ok: true };
    }
    if (action === "quoteDelete") { mock.quotes = mock.quotes.filter((x) => x.id !== d.id); return { ok: true }; }
    if (action === "quotePhoto") {
      const buf = new Uint8Array(await (await fetch("../images/gallery/" + ["blackberry-cake.jpg", "christmas-sugar-cookies.jpg"][d.n])).arrayBuffer());
      return { ok: true, base64: btoa(Array.from(buf, (b) => String.fromCharCode(b)).join("")) };
    }
    if (action === "status") return { ok: true, live: true };
    if (action === "logout") return { ok: true };
    return { ok: false, error: "unknown" };
  }

  // ---------------------------------------------------------------------------

  if (MOCK) document.title += " (test mode)";
  if (state.session) enterPortal();
  else signOut();

  // Exposed for testing in the browser console.
  window.__admin = { readField, writeField, renderGalleryHtml, editKeys, state };
})();
