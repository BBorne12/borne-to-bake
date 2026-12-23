// =========================================================
// Site usage statistics, shown in the admin portal's "Site usage" tab.
// Records each visit (IP address and approximate location from get.geojs.io, device,
// where the visitor came from), the photos opened, the links and buttons tapped, the
// sections scrolled to, and time on the page. Sent to the admin service (Google Apps Script).
// Devices that have signed in to the admin portal are not counted.
// =========================================================
(() => {
  const STATS_URL = "https://script.google.com/macros/s/AKfycbw4rrCc-4eQHBXuqrqN6T1ZB_4MLBSumP7KQdiA8Yzg4ptUNS5CyA6CsVogHUG0Re6k/exec"; // the admin service's /exec address (same as admin/config.js)

  if (!STATS_URL || !navigator.sendBeacon) return;
  if (!/(^|\.)bornetobakebakery\.com$/.test(location.hostname)) return;
  try { if (localStorage.getItem("btb-no-track")) return; } catch (e) { return; }

  const rid = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  const store = (s, key) => { let v = s.getItem(key); if (!v) { v = rid(); s.setItem(key, v); } return v; };
  const visitor = store(localStorage, "btb-v");
  const session = store(sessionStorage, "btb-s");
  const queue = [];
  let visit = null;

  function send() {
    if (!queue.length && !visit) return;
    const body = { action: "track", v: visitor, s: session, events: queue.splice(0, 60) };
    if (visit) { body.visit = visit; visit = null; }
    navigator.sendBeacon(STATS_URL, JSON.stringify(body));
  }

  const log = (type, label, detail) => queue.push({ t: Date.now(), type, label: String(label || "").trim().slice(0, 150), detail: detail === undefined ? "" : String(detail) });

  // ---- The visit itself (once per browser session)
  if (!sessionStorage.getItem("btb-sent")) {
    sessionStorage.setItem("btb-sent", "1");
    const ua = navigator.userAgent;
    const device = /iPad|Tablet/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "Tablet"
      : /Mobi|Android|iPhone/i.test(ua) ? "Phone" : "Computer";
    const browser = /Edg\//.test(ua) ? "Edge" : /FBAN|FBAV/.test(ua) ? "Facebook app" : /Instagram/.test(ua) ? "Instagram app"
      : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Safari/.test(ua) ? "Safari" : "Other";
    const os = /iPhone|iPad|iPod/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows"
      : /Mac OS X/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "Other";
    const base = {
      referrer: document.referrer && !document.referrer.includes(location.hostname) ? document.referrer : "",
      landing: location.pathname + location.hash, device, browser, os,
      screen: `${screen.width}x${screen.height}`, language: navigator.language || "",
    };
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 4000);
    fetch("https://get.geojs.io/v1/ip/geo.json", { signal: ctrl.signal })
      .then((r) => r.json())
      .then((g) => ({ ip: g.ip, city: g.city, region: g.region, country: g.country, lat: g.latitude, lon: g.longitude, network: g.organization_name }))
      .catch(() => ({}))
      .then((geo) => { visit = { ...base, ...geo }; send(); });
  }

  // ---- Photos opened in the viewer (including next/previous)
  const lb = document.getElementById("lightbox");
  if (lb) {
    const lbImg = lb.querySelector("img");
    new MutationObserver(() => {
      if (!lb.hidden && lbImg.getAttribute("src")) log("photo", lb.querySelector("figcaption").textContent);
    }).observe(lbImg, { attributes: true, attributeFilter: ["src"] });
  }

  // ---- Links and buttons
  document.addEventListener("click", (e) => {
    const t = e.target.closest("a, button");
    if (!t || t.closest("#lightbox")) return;
    const href = t.getAttribute("href") || "";
    const text = (t.textContent || t.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    if (href.startsWith("sms:")) log("click", text, "Text");
    else if (href.startsWith("tel:")) log("click", text, "Call");
    else if (href.startsWith("mailto:")) log("click", href.slice(7), "Email");
    else if (t.dataset.social) log("click", t.dataset.social === "facebook" ? "Facebook" : "Instagram", "Social");
    else if (t.classList.contains("filter")) log("click", text, "Gallery filter");
    else if (t.classList.contains("show-more")) log("click", "Show more photos", "Gallery");
    else if (t.closest(".site-nav")) log("click", text, "Menu");
    else if (href.startsWith("#")) log("click", text, "Button");
    else if (href) log("click", text || href, "Link");
  }, true);

  // ---- Sections scrolled to (once each)
  const names = { corporate: "Corporate orders", gallery: "Gallery", menu: "Holiday menu", about: "About", order: "How to order", contact: "Contact" };
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((entries) => entries.forEach((en) => {
      if (!en.isIntersecting) return;
      log("section", names[en.target.id] || en.target.id);
      io.unobserve(en.target);
    }), { rootMargin: "-45% 0px -45% 0px" }); // counts once the section crosses the middle of the screen
    document.querySelectorAll("section[id]").forEach((s) => { if (!s.hidden) io.observe(s); });
  }

  // ---- Time on the page (only while it's on screen), sent when leaving
  let shownSince = document.visibilityState === "visible" ? Date.now() : 0;
  let seconds = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (shownSince) seconds += (Date.now() - shownSince) / 1000;
      shownSince = 0;
      log("leave", "", Math.round(seconds));
      send();
    } else {
      shownSince = Date.now();
    }
  });

  setInterval(send, 15000);
})();
