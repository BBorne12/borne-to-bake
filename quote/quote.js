/* Request a Quote. Sends the request to the admin service (tools/admin-backend/Code.gs, action
 * "quote"), which stores it privately and emails Tiffany. On localhost, or with ?mock, nothing is
 * sent; the request is printed in the browser console instead. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const form = $("#quote-form");
  const steps = $$(".step");
  const progress = $$("#progress li");
  const MAX_PHOTOS = 3;
  const BACKEND_URL = "https://script.google.com/macros/s/AKfycbw4rrCc-4eQHBXuqrqN6T1ZB_4MLBSumP7KQdiA8Yzg4ptUNS5CyA6CsVogHUG0Re6k/exec"; // same as admin/config.js
  const MOCK = new URLSearchParams(location.search).has("mock") || location.hostname === "localhost";
  // One id per request, so a retry after a dropped connection doesn't send it twice
  const requestId = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
  let current = 0;
  let reached = 0;
  let photos = []; // JPEG data URLs
  let sending = false;

  const val = (name) => String(new FormData(form).get(name) || "").trim();
  const picked = () => new FormData(form).getAll("items");
  const digits = (s) => s.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const chosenDate = () => { const v = val("date"); return v ? new Date(v + "T00:00:00") : null; };

  // Each returns true when the answer is fine. Keys match data-need in the page.
  const checks = {
    items: () => picked().length > 0,
    occasion: () => !!val("occasion"),
    date: () => { const d = chosenDate(); return !!d && d >= today(); },
    guests: () => Number(val("guests")) >= 1,
    handoff: () => !!val("handoff"),
    place: () => val("handoff") !== "Delivery" || !!val("place"),
    name: () => !!val("name"),
    phone: () => (val("contact") === "Email" && !val("phone")) || digits(val("phone")).length === 10,
    email: () => (val("contact") !== "Email" && !val("email")) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val("email")),
  };

  function mark(box, ok) {
    box.classList.toggle("has-error", !ok);
    const msg = $(".error", box);
    msg.hidden = ok;
    msg.id = "err-" + box.dataset.need;
    $$("input", box).forEach((i) => {
      if (ok) { i.removeAttribute("aria-invalid"); i.removeAttribute("aria-describedby"); }
      else { i.setAttribute("aria-invalid", "true"); i.setAttribute("aria-describedby", msg.id); }
    });
  }

  function validate(section) {
    const bad = $$("[data-need]", section).filter((box) => {
      const ok = checks[box.dataset.need]();
      mark(box, ok);
      return !ok;
    });
    return bad[0] || null;
  }

  function showProblem(box) {
    $("input", box).focus({ preventScroll: true });
    box.scrollIntoView({ block: "center" });
  }

  // Questions that depend on earlier answers
  function refresh() {
    const items = picked();
    $$(".qty").forEach((q) => (q.hidden = !items.includes(q.dataset.item)));
    $("#quantities").hidden = $$(".qty").every((q) => q.hidden);
    $("#where").hidden = val("handoff") !== "Delivery";
    $("#company-field").hidden = val("occasion") !== "Corporate";
    const byEmail = val("contact") === "Email";
    $("#phone-opt").hidden = !byEmail;
    $("#email-opt").hidden = byEmail;
    const d = chosenDate();
    $("#soon").hidden = !d || d < today() || (d - today()) / 864e5 >= 6.9;
    // Clear a message as soon as its answer is fixed
    $$(".has-error").forEach((box) => { if (checks[box.dataset.need]()) mark(box, true); });
  }

  function draw(focus) {
    steps.forEach((s, i) => (s.hidden = i !== current));
    progress.forEach((li, i) => {
      li.classList.toggle("is-done", i < current);
      li.toggleAttribute("aria-current", i === current);
      if (i === current) li.setAttribute("aria-current", "step");
      $("button", li).disabled = i > reached;
    });
    $("#back").hidden = current === 0;
    $("#next").textContent = current < steps.length - 1 ? "Next" : "Send my request";
    if (focus) {
      $("h2", steps[current]).focus({ preventScroll: true });
      $("#progress").scrollIntoView({ block: "start" });
    }
  }

  function go(i) { current = i; reached = Math.max(reached, i); draw(true); }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (sending) return;
    $("#send-error").hidden = true;
    const last = current === steps.length - 1;
    // Sending checks everything, in case an earlier answer was changed
    for (const i of last ? steps.keys() : [current]) {
      const bad = validate(steps[i]);
      if (bad) {
        if (i !== current) go(i);
        return showProblem(bad);
      }
    }
    if (last) send(); else go(current + 1);
  });
  form.addEventListener("input", refresh);
  form.addEventListener("change", refresh);
  $("#back").addEventListener("click", () => go(current - 1));
  progress.forEach((li, i) => $("button", li).addEventListener("click", () => {
    if (i > current) { const bad = validate(steps[current]); if (bad) return showProblem(bad); }
    go(i);
  }));

  // ----- Photos (made smaller here, sent with the request)
  function shrink(file, max = 1600) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL("image/jpeg", 0.8));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("unreadable")); };
      img.src = url;
    });
  }

  $("#photo-input").addEventListener("change", async (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    let problem = "";
    for (const file of files) {
      if (photos.length >= MAX_PHOTOS) { problem = `You can add up to ${MAX_PHOTOS} photos.`; break; }
      try {
        const small = await shrink(file);
        if (photos.length < MAX_PHOTOS) photos.push(small);
      } catch (err) { problem = `We couldn't open "${file.name}". Please try a JPG or PNG photo.`; }
      drawPhotos();
    }
    $("#photo-error").textContent = problem;
    $("#photo-error").hidden = !problem;
  });

  function photoImg(p, i) {
    const img = new Image();
    img.src = p;
    img.alt = `Inspiration photo ${i + 1}`;
    const box = document.createElement("div");
    box.className = "photo";
    box.append(img);
    return box;
  }

  function drawPhotos() {
    $$("#photos .photo").forEach((n) => n.remove());
    photos.forEach((p, i) => {
      const box = photoImg(p, i);
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "×";
      x.setAttribute("aria-label", `Remove photo ${i + 1}`);
      x.addEventListener("click", () => {
        photos.splice(i, 1);
        $("#photo-error").hidden = true;
        drawPhotos();
      });
      box.append(x);
      $("#add-photo").before(box);
    });
    $("#add-photo").hidden = photos.length >= MAX_PHOTOS;
  }

  // ----- Sending
  async function post(body) {
    if (MOCK) {
      console.log("Quote request (test mode, not sent)", body);
      await new Promise((r) => setTimeout(r, 400));
      return { ok: true, copied: !!body.form.email };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90000);
    try {
      // No Content-Type header: keeps this a "simple" request that Apps Script accepts
      const res = await fetch(BACKEND_URL, { method: "POST", body: JSON.stringify(body), signal: ctrl.signal });
      return await res.json();
    } finally { clearTimeout(timer); }
  }

  async function send() {
    const items = picked();
    const quantities = {};
    $$(".qty").forEach((q) => { const v = val("qty_" + q.dataset.item); if (v && items.includes(q.dataset.item)) quantities[q.dataset.item] = v; });
    const answers = {
      items, quantities, flexible: !!val("flexible"),
      company: val("occasion") === "Corporate" ? val("company") : "",
      place: val("handoff") === "Delivery" ? val("place") : "",
    };
    ["occasion", "date", "guests", "handoff", "ideas", "flavors", "allergies", "budget", "name", "contact", "phone", "email"]
      .forEach((k) => (answers[k] = val(k)));

    sending = true;
    $("#next").disabled = $("#back").disabled = true;
    $("#next").textContent = "Sending…";
    let out;
    try {
      out = await post({ action: "quote", id: requestId, form: answers, photos: photos.map((p) => p.split(",")[1]), trap: val("leave_empty") });
    } catch (err) { out = { ok: false }; }
    sending = false;
    $("#next").disabled = $("#back").disabled = false;
    draw(false);
    if (out.ok) return finish(out.copied);

    const box = $("#send-error");
    const link = document.createElement("a");
    link.href = "../#contact";
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "text or email Tiffany";
    box.replaceChildren((out.message || "Sorry, your request didn't go through. Please try again in a moment.") + " Your answers are still here. You can also ", link, ".");
    box.hidden = false;
    box.scrollIntoView({ block: "center" });
  }

  function finish(copied) {
    const how = { Text: "text you", Call: "call you", Email: "email you" }[val("contact")];
    $("#done-title").textContent = `We've got your request, ${val("name").split(/\s+/)[0]}!`;
    $("#done-text").textContent = `Tiffany will ${how} to go over the details and put together your quote.` +
      (copied ? " We've also emailed you a confirmation." : "");
    $("#ask").hidden = true;
    $("#done").hidden = false;
    $("#done-title").focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  const t = today();
  $("#date").min = [t.getFullYear(), String(t.getMonth() + 1).padStart(2, "0"), String(t.getDate()).padStart(2, "0")].join("-");
  refresh();
  draw(false);
})();
