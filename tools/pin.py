"""Read or reset the admin portal PIN (for the owner, run on their computer).

Needs tools/admin-backend/.recovery.json (never committed):
    {"url": "https://script.google.com/macros/s/.../exec", "key": "<RECOVERY_KEY>"}

    py tools/pin.py get          show the current PIN
    py tools/pin.py set 123456   change the PIN (also clears a sign-in lock)
    py tools/pin.py unlock       clear the one-hour lock after too many wrong PINs
"""
import json
import sys
import urllib.request
from pathlib import Path

CONFIG = Path(__file__).resolve().parent / "admin-backend" / ".recovery.json"


def main(argv):
    if not argv or argv[0] not in ("get", "set", "unlock") or (argv[0] == "set" and len(argv) != 2):
        sys.exit(__doc__)
    cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    body = {"action": "recover", "key": cfg["key"], "op": argv[0]}
    if argv[0] == "set":
        body["pin"] = argv[1]
    req = urllib.request.Request(cfg["url"], data=json.dumps(body).encode("utf-8"), method="POST")
    with urllib.request.urlopen(req, timeout=60) as resp:  # Apps Script redirects; urllib follows
        out = json.loads(resp.read().decode("utf-8"))
    if not out.get("ok"):
        sys.exit("Failed: " + str(out.get("error")))
    print({"get": f"Current PIN: {out.get('pin')}", "set": f"PIN changed to {out.get('pin')}",
           "unlock": "Sign-in lock cleared."}[argv[0]])


if __name__ == "__main__":
    main(sys.argv[1:])
