"""Talk to the Borne to Bake review mailer (Google Apps Script web app).

Config comes from tools/review-mailer/.config.json (not committed):
    {"url": "https://script.google.com/macros/s/.../exec", "secret": "..."}

Usage:
    py tools/review_client.py ping
    py tools/review_client.py decisions
    py tools/review_client.py submit review-queue/batch.json
        batch.json: {"batch": "2026-12-14", "posts": [{"post_id", "source", "post_url",
        "posted_on", "caption", "alt", "category", "slug", "image": "review-queue/<id>.jpg"}]}
        Each "image" path is read and sent inline as base64.
    py tools/review_client.py mark published <post_id> [<post_id> ...]
    py tools/review_client.py mark closed <post_id> [<post_id> ...]
"""
import base64
import json
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
CONFIG = HERE / "review-mailer" / ".config.json"


def call(payload):
    cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    payload = dict(payload, secret=cfg["secret"])
    req = urllib.request.Request(
        cfg["url"],
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    # Apps Script answers with a redirect to the result, which urllib follows as a GET.
    with urllib.request.urlopen(req, timeout=120) as resp:
        body = resp.read().decode("utf-8")
    try:
        out = json.loads(body)
    except ValueError:
        sys.exit("Unexpected reply (is the web app deployed for 'Anyone'?):\n" + body[:500])
    if not out.get("ok"):
        sys.exit("Error: " + str(out.get("error")))
    return out


def main(argv):
    if not argv:
        sys.exit(__doc__)
    cmd = argv[0]
    if cmd == "ping":
        out = call({"action": "ping"})
    elif cmd == "decisions":
        out = call({"action": "decisions"})
    elif cmd == "submit":
        batch_file = Path(argv[1])
        batch = json.loads(batch_file.read_text(encoding="utf-8"))
        root = HERE.parent
        for post in batch["posts"]:
            image = post.pop("image", None)
            if image:
                post["image_b64"] = base64.b64encode((root / image).read_bytes()).decode("ascii")
                post["image_mime"] = "image/webp" if image.endswith(".webp") else "image/jpeg"
        out = call({"action": "submit", **batch})
    elif cmd == "mark":
        out = call({"action": "mark", "status": argv[1], "post_ids": argv[2:]})
    else:
        sys.exit(__doc__)
    print(json.dumps(out, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1:])
