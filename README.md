# Borne to Bake

Website for **Borne to Bake**, a home-based cottage bakery in Carmel, Indiana.

A simple static site (plain HTML, CSS and JavaScript, no build step), published by GitHub Pages at
[bornetobakebakery.com](https://bornetobakebakery.com).

## Admin portal

[bornetobakebakery.com/admin/](https://bornetobakebakery.com/admin/) is PIN-protected. From it you can:

- approve or reject new Instagram/Facebook posts for the gallery (collected nightly),
- edit, reorder, remove or add gallery photos,
- edit the text on the website, set an announcement banner, show or hide the holiday menu,
- change the phone number, email and social links,
- see quote requests, track their status and keep private notes,
- see site usage: visits, unique visitors, approximate locations, where visitors came from, photos viewed and links tapped,
- change the PIN,
- see recent changes and undo the last one.

Each save becomes a commit on `main`, and the site updates about a minute later. The portal talks
to a Google Apps Script service that checks the PIN and holds the GitHub key; see
[tools/admin-backend/SETUP.md](tools/admin-backend/SETUP.md). The nightly post check is described in
[tools/NIGHTLY_POST_CHECK.md](tools/NIGHTLY_POST_CHECK.md).

## Files

- `index.html`: all page content. Elements with `data-edit="…"` are editable in the portal.
  The gallery between the `gallery:start` and `gallery:end` comments is generated from
  `content/gallery.json`, so edit that file (or use the portal) rather than the figures themselves.
- `content/gallery.json`: gallery photos, in display order
- `content/pending.json`: posts waiting for review, plus recent decisions
- `styles.css`: look and layout (brand colors are at the top)
- `script.js`: Facebook/Instagram links (set once at the top), gallery filter, photo viewer, mobile menu
- `stats.js`: sends visit statistics to the admin service (only on bornetobakebakery.com)
- `images/gallery/`: gallery photos. `images/pending/`: photos waiting for review.
  `images/site/`: photos uploaded in the portal.
- `quote/`: "Request a Quote" form, in trial (opened from the portal only). Requests go to the admin
  service, which keeps them in a private Google Sheet and Drive folder, never in this repository
- `admin/`: the admin portal
- `.instagram-sync.json`: posts already looked at by the nightly check

## Viewing locally

Run `python -m http.server` in this folder and visit http://localhost:8000.
Try the portal without saving anything at http://localhost:8000/admin/?mock (any PIN works there).
