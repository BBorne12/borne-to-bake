# Nightly post check (instructions for the scheduled Claude task)

Runs every night around 1 a.m. on this computer, in this repository. It collects new Instagram and Facebook
posts and adds them to the review list in the admin portal (bornetobakebakery.com/admin/, tab
**New posts**), where Tiffany approves or rejects them. This task never adds anything to the
public gallery itself: only the portal does that.

## 1. Get ready
- `git pull` on `main`. If the working tree has uncommitted changes you didn't make, stop and report.

## 2. Find new posts
- Look at Instagram `@borne_to_bake` (https://www.instagram.com/borne_to_bake/) and Facebook
  (https://www.facebook.com/TiffanyBornetoBake/) for posts newer than `last_checked` in
  `.instagram-sync.json`.
- Skip any post already in `reviewed_post_ids`, or already waiting in `content/pending.json`
  (`posts[].id`, `posts[].sources[].url`).
- **One entry per bake, not per network.** Tiffany usually shares the same post on both. When a
  Facebook post matches an Instagram post (same photo, or same caption within a few days), make it
  **one** entry with both links in `sources`, using the Instagram post id. Add a Facebook-only
  post with the id `fb_<facebook post id>`.
- Only photos of bakes belong in the gallery. Skip text-only posts, menus, flyers, announcements,
  and videos without a clear still. For a carousel, use the photo that best shows the bake. List
  what you skipped in the run summary.

## 3. Add them to the review list
For each new post:
- Save its image at normal social-media resolution (about 640 px wide is plenty; the site doesn't
  need high resolution) as `images/pending/<id>.jpg`.
- Add an entry at the **top** of `posts` in `content/pending.json`:
  ```json
  {
    "id": "DgxM4AAh5Kx",
    "image": "images/pending/DgxM4AAh5Kx.jpg",
    "caption": "Pink Castle Drip Cake",
    "alt": "Pink drip cake with sprinkles, hearts, macarons and a pink glitter castle topper",
    "category": "cakes",
    "posted_on": "2026-12-14",
    "original_text": "the post's own text, shortened if very long",
    "sources": [
      { "network": "instagram", "url": "https://www.instagram.com/p/DgxM4AAh5Kx/" },
      { "network": "facebook", "url": "https://www.facebook.com/…" }
    ]
  }
  ```
  - `caption`: a short gallery title in the style of `content/gallery.json` ("Pink Castle Drip Cake")
  - `alt`: one plain sentence describing the photo
  - `category`: `cakes` (shown as "Custom Cakes"), `wedding`, `cupcakes`, `cookies`, `pies`, `corporate` (only when the post is clearly an order for a business, like company logo cookies or client gift boxes) or `misc` (anything else, like king cakes, bread or candy)
- Add every id you looked at (kept or skipped) to the front of `reviewed_post_ids` in
  `.instagram-sync.json`, and set `last_checked` to today.
- Leave `history` in `content/pending.json`, `content/gallery.json` and `index.html` alone.

## 4. Save
- If nothing new was found, still update `last_checked`. Commit (for example "Nightly post check: 3 new posts to review") and push to `main`.
  If the push is rejected because the portal saved something meanwhile, `git pull --rebase` and push again.

## Finish
Summarize in a few lines: how many posts were added for review, what was skipped and why, and
anything that failed (for example, Instagram asking to sign in).
