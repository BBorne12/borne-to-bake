# Borne to Bake

Website for **Borne to Bake**, a home-based cottage bakery in Carmel, Indiana.

A simple static site (plain HTML, CSS and JavaScript, no build step) showing recent bakes,
the current holiday menu, how to order, and contact and social links.

## Files

- `index.html` – all page content
- `styles.css` – look and layout (brand colors are at the top)
- `script.js` – Facebook/Instagram links (set once at the top), gallery filter, photo viewer, mobile menu
- `images/gallery/` – gallery photos
- `images/logo-round.webp` – logo with transparent background

## Updating

- **Add a gallery photo:** put the image in `images/gallery/`, then copy a `<figure>` block in the
  gallery section of `index.html` and change the image path, description and caption.
- **Holiday menu:** the menu section in `index.html` is marked as seasonal; edit or remove it when the menu changes.

## Viewing locally

Open `index.html` in a browser, or run `python -m http.server` in this folder and visit http://localhost:8000.
