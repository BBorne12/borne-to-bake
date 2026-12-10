// =========================================================
// SOCIAL LINKS — paste the real page addresses here and every
// Facebook / Instagram link on the site will update.
// =========================================================
const SOCIAL_LINKS = {
  facebook: "https://www.facebook.com/TiffanyBornetoBake/",
  instagram: "https://www.instagram.com/borne_to_bake/",
};

document.querySelectorAll("[data-social]").forEach((link) => {
  const url = SOCIAL_LINKS[link.dataset.social];
  if (url) {
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
  }
});

// Footer year
document.getElementById("year").textContent = new Date().getFullYear();

// ---------- Mobile menu ----------
const toggle = document.querySelector(".nav-toggle");
const nav = document.getElementById("site-nav");

function setMenu(open) {
  nav.classList.toggle("is-open", open);
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
}
toggle.addEventListener("click", () => setMenu(!nav.classList.contains("is-open")));
nav.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => setMenu(false)));

// ---------- Gallery filter ----------
const filters = document.querySelectorAll(".filter");
const items = [...document.querySelectorAll(".gallery-item")];

// Hide filter buttons for categories that have no photos yet
filters.forEach((btn) => {
  const f = btn.dataset.filter;
  if (f !== "all" && !items.some((i) => i.dataset.category === f)) btn.hidden = true;
});

filters.forEach((btn) => {
  btn.addEventListener("click", () => {
    filters.forEach((b) => b.classList.toggle("is-active", b === btn));
    const f = btn.dataset.filter;
    items.forEach((item) => {
      item.classList.toggle("is-hidden", f !== "all" && item.dataset.category !== f);
    });
  });
});

// ---------- Lightbox ----------
const lb = document.getElementById("lightbox");
const lbImg = lb.querySelector("img");
const lbCap = lb.querySelector("figcaption");
let current = 0;
let lastFocus = null;

const visibleItems = () => items.filter((i) => !i.classList.contains("is-hidden"));

function show(index) {
  const list = visibleItems();
  current = (index + list.length) % list.length;
  const item = list[current];
  const img = item.querySelector("img");
  lbImg.src = img.src;
  lbImg.alt = img.alt;
  lbCap.textContent = item.querySelector("figcaption").textContent;
}

function openLightbox(item) {
  lastFocus = document.activeElement;
  show(visibleItems().indexOf(item));
  lb.hidden = false;
  document.body.style.overflow = "hidden";
  lb.querySelector(".lb-close").focus();
}

function closeLightbox() {
  lb.hidden = true;
  document.body.style.overflow = "";
  if (lastFocus) lastFocus.focus();
}

items.forEach((item) => {
  item.tabIndex = 0;
  item.setAttribute("role", "button");
  item.setAttribute("aria-label", `View larger: ${item.querySelector("figcaption").textContent}`);
  item.addEventListener("click", () => openLightbox(item));
  item.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openLightbox(item);
    }
  });
});

lb.querySelector(".lb-close").addEventListener("click", closeLightbox);
lb.querySelector(".lb-prev").addEventListener("click", () => show(current - 1));
lb.querySelector(".lb-next").addEventListener("click", () => show(current + 1));
lb.addEventListener("click", (e) => { if (e.target === lb) closeLightbox(); });

document.addEventListener("keydown", (e) => {
  if (lb.hidden) return;
  if (e.key === "Escape") closeLightbox();
  if (e.key === "ArrowLeft") show(current - 1);
  if (e.key === "ArrowRight") show(current + 1);
});
