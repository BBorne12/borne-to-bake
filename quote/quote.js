/* Request a Quote: TRIAL. Nothing is sent or saved; "Send" only shows the confirmation and a
 * preview of what Tiffany would receive. Add ?view=page to open the one-page layout. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const form = $("#quote-form");
  const steps = $$(".step");
  const progress = $$("#progress li");
  const MAX_PHOTOS = 3;
  let view = new URLSearchParams(location.search).get("view") === "page" ? "page" : "steps";
  let current = 0;
  let reached = 0;
  let photos = []; // {file, url}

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
    const paged = view === "steps";
    steps.forEach((s, i) => (s.hidden = paged && i !== current));
    $("#progress").hidden = !paged;
    progress.forEach((li, i) => {
      li.classList.toggle("is-done", i < current);
      li.toggleAttribute("aria-current", i === current);
      if (i === current) li.setAttribute("aria-current", "step");
      $("button", li).disabled = i > reached;
    });
    $("#back").hidden = !paged || current === 0;
    $("#next").textContent = paged && current < steps.length - 1 ? "Next" : "Send my request";
    $$("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
    if (focus) {
      $("h2", steps[current]).focus({ preventScroll: true });
      $("#progress").scrollIntoView({ block: "start" });
    }
  }

  function go(i) { current = i; reached = Math.max(reached, i); draw(true); }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const last = view === "page" || current === steps.length - 1;
    // Sending checks everything, in case an earlier answer was changed
    for (const i of last ? steps.keys() : [current]) {
      const bad = validate(steps[i]);
      if (bad) {
        if (view === "steps" && i !== current) go(i);
        return showProblem(bad);
      }
    }
    if (last) finish(); else go(current + 1);
  });
  form.addEventListener("input", refresh);
  form.addEventListener("change", refresh);
  $("#back").addEventListener("click", () => go(current - 1));
  progress.forEach((li, i) => $("button", li).addEventListener("click", () => {
    if (i > current) { const bad = validate(steps[current]); if (bad) return showProblem(bad); }
    go(i);
  }));
  $$("[data-view]").forEach((b) => b.addEventListener("click", () => { view = b.dataset.view; draw(false); }));

  // ----- Photos (kept in this browser tab only)
  $("#photo-input").addEventListener("change", (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    const images = files.filter((f) => f.type.startsWith("image/"));
    const room = MAX_PHOTOS - photos.length;
    photos.push(...images.slice(0, room).map((file) => ({ file, url: URL.createObjectURL(file) })));
    const err = $("#photo-error");
    err.textContent = images.length < files.length ? "Only photos can be added here." : images.length > room ? `You can add up to ${MAX_PHOTOS} photos.` : "";
    err.hidden = !err.textContent;
    drawPhotos();
  });

  function photoImg(p, i) {
    const img = new Image();
    img.src = p.url;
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
        URL.revokeObjectURL(p.url);
        photos.splice(i, 1);
        $("#photo-error").hidden = true;
        drawPhotos();
      });
      box.append(x);
      $("#add-photo").before(box);
    });
    $("#add-photo").hidden = photos.length >= MAX_PHOTOS;
  }

  // ----- Confirmation
  function finish() {
    const how = { Text: "text you", Call: "call you", Email: "email you" }[val("contact")];
    const day = chosenDate().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    $("#done-title").textContent = `We've got your request, ${val("name").split(/\s+/)[0]}!`;
    $("#done-text").textContent = `Tiffany will ${how} to go over the details and put together your quote.`;

    const p = digits(val("phone"));
    const qty = ["Cupcakes", "Cookies", "Pies"].filter((i) => picked().includes(i) && val("qty_" + i)).map((i) => `${i}: ${val("qty_" + i)}`);
    const rows = [
      ["Name", val("name")],
      ["Company", val("occasion") === "Corporate" ? val("company") : ""],
      ["Follow up by", val("contact")],
      ["Phone", p ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : ""],
      ["Email", val("email")],
      ["Interested in", picked().join(", ")],
      ["Occasion", val("occasion")],
      ["Date", day + (val("flexible") ? " (flexible)" : "")],
      ["Serving", "About " + val("guests")],
      ["Quantities", qty.join("\n")],
      ["Pickup/delivery", val("handoff") + (val("handoff") === "Delivery" ? ` to ${val("place")}` : "")],
      ["Ideas", val("ideas")],
      ["Flavors", val("flavors")],
      ["Allergies/dietary", val("allergies")],
      ["Budget", val("budget")],
    ];
    $("#summary").replaceChildren(...rows.filter((r) => r[1]).flatMap(([k, v]) => {
      const dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = k; dd.textContent = v;
      return [dt, dd];
    }));
    $("#summary-photos").replaceChildren(...photos.map(photoImg));
    $("#ask").hidden = true;
    $("#done").hidden = false;
    $("#done-title").focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  $("#again").addEventListener("click", () => {
    form.reset();
    photos.forEach((p) => URL.revokeObjectURL(p.url));
    photos = [];
    drawPhotos();
    current = reached = 0;
    $("#done").hidden = true;
    $("#ask").hidden = false;
    refresh();
    draw(false);
    window.scrollTo(0, 0);
  });

  const t = today();
  $("#date").min = [t.getFullYear(), String(t.getMonth() + 1).padStart(2, "0"), String(t.getDate()).padStart(2, "0")].join("-");
  refresh();
  draw(false);
})();
