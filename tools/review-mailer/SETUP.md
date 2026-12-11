# Setting up the review email (one time, about 10 minutes)

Each week the review email comes from the Google account you set this up in. Use the account
you want the email to come from.

1. **Make the sheet.** Go to [sheets.new](https://sheets.new) and name it
   *Borne to Bake – Post Reviews*. Every post and decision gets recorded here.
2. **Add the code.** In the sheet, choose **Extensions → Apps Script**.
   - Replace everything in `Code.gs` with the contents of [Code.gs](Code.gs).
   - Click **+** next to *Files* → **HTML**, name it `Review` (exactly), and paste the contents of
     [Review.html](Review.html).
   - Click **Save**.
3. **Run setup.** At the top, pick the `setup` function and click **Run**. Google asks for
   permission to use the sheet and send email as you: approve it. (You may see "Google hasn't
   verified this app". It's your own script, so click *Advanced → Go to … (unsafe)*.)
   The log at the bottom shows a long **SECRET**. Copy it.
4. **Set the properties.** Click the gear (**Project Settings**) → *Script Properties* → **Add**:
   - `TO_EMAIL`: Tiffany's email address
   - `CC_EMAIL` (optional): your address, if you want a copy
   - `SECRET` is already there from step 3.
5. **Deploy.** Click **Deploy → New deployment** → gear → **Web app**.
   - *Execute as:* **Me**
   - *Who has access:* **Anyone** (Tiffany taps the buttons without signing in. Every link carries
     a code made from the SECRET, so nobody can guess one.)
   - Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).
6. **Save the URL.** Back in *Project Settings → Script Properties*, add `WEB_APP_URL` = that URL.
7. **Test it.** Temporarily set `TO_EMAIL` to your own address, pick `sendTestEmail`, and click
   **Run**. You should get a sample email. (Its buttons say "link doesn't work" because the test
   post isn't real.) Then set `TO_EMAIL` back to Tiffany.
8. **Give Claude the URL and SECRET.** They go in `tools/review-mailer/.config.json` on this
   computer, a file that is never committed to GitHub:
   ```json
   { "url": "https://script.google.com/macros/s/…/exec", "secret": "…" }
   ```

## If you change the code later

Paste the new code, then **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**.
That keeps the same URL, so links in emails already sent keep working.
