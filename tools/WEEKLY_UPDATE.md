# Weekly gallery update (instructions for the scheduled Claude task)

Runs Monday mornings on this computer, in this repository. It has two parts: first publish what
Tiffany approved last time, then collect new posts and email them to her for review.
Talk to the review mailer only through `py tools/review_client.py` (see [review-mailer/SETUP.md](review-mailer/SETUP.md)).

## 0. Get ready
- `git pull` on `main`. If the working tree has someone else's uncommitted changes, stop and report.
- `py tools/review_client.py ping` must answer `ok`. If it fails, stop and report: nothing gets
  emailed this week.

## 1. Publish last week's decisions
`py tools/review_client.py decisions`
- **approved**: for each, add the photo to the gallery:
  - Copy `review-queue/<post_id>.jpg` to `images/gallery/<slug>.jpg`. If the queued file is
    missing, download the post's image again at the same low resolution (about 640 px wide is fine).
  - Add a `<figure class="gallery-item" data-category="<category>">` block at the **top** of
    `.gallery-grid` in `index.html`, with the `alt` text and the caption, in the same style as the
    existing blocks (HTML entities for curly quotes and apostrophes).
- **rejected**: nothing to add.
- Commit the approved ones together (for example "Add 3 approved posts to the gallery"), push to
  `main` (GitHub Pages publishes bornetobakebakery.com), then
  `py tools/review_client.py mark published <ids…>` and `py tools/review_client.py mark closed <rejected ids…>`.
  Delete their files from `review-queue/`.
- **pending**: leave them. Next week's email reminds Tiffany about them.

## 2. Collect new posts
- Check Instagram `@borne_to_bake` (https://www.instagram.com/borne_to_bake/) and Facebook
  (https://www.facebook.com/TiffanyBornetoBake/) for posts newer than `last_checked` in
  `.instagram-sync.json`.
- Skip any post id already in `reviewed_post_ids` or already in the review sheet (`decisions` lists
  every pending, approved and rejected id). Facebook often repeats Instagram posts: when it shows
  the same photo, keep only the Instagram one. Give Facebook ids a `fb_` prefix.
- Only photos of bakes belong in the gallery. Skip videos with no clear still, text-only posts,
  menus and announcements. Mention what you skipped in the run summary.
- For each kept post, save its image (the normal low-resolution one is fine) as
  `review-queue/<post_id>.jpg`, then write:
  - `caption`: a short gallery title, like the existing ones ("Pink Castle Drip Cake")
  - `alt`: one plain sentence describing the photo
  - `category`: `cakes`, `cupcakes` or `cookies`
  - `slug`: lowercase-hyphenated file name, not already used in `images/gallery/`
  - `posted_on`: the post date (ISO), `post_url`, `source` (`instagram` or `facebook`)

## 3. Email Tiffany
- Write `review-queue/batch.json` (`{"batch": "<today>", "posts": [... with "image": "review-queue/<id>.jpg"]}`)
  and run `py tools/review_client.py submit review-queue/batch.json`.
  This also reminds her about anything still pending. With nothing new and nothing pending, no
  email is sent.
- Add the new ids to `reviewed_post_ids` (newest first) and set `last_checked` to today in
  `.instagram-sync.json`. Commit and push.

## Finish
Summarize in a few lines: what was published, what was emailed, what was skipped and why, and
anything that failed.
