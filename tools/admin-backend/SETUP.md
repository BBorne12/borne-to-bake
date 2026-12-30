# Setting up the admin portal (one time, about 15 minutes)

The admin portal lives at **bornetobakebakery.com/admin/**. The page itself is public, but
everything it does goes through a small Google Apps Script service. That service checks the PIN
and saves changes to GitHub, and it holds the two secrets, the PIN and a GitHub key. Neither is
ever in the public repository.

## 1. Make a GitHub key for this one repository

1. Signed in to GitHub as **BBorne12**, open
   [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new).
2. **Token name:** `Borne to Bake admin portal`. **Expiration:** the longest you're comfortable
   with (GitHub offers up to a year). When it expires, the portal stops saving until you make a
   new one and paste it in (step 3).
3. **Repository access:** *Only select repositories* → `borne-to-bake`.
4. **Permissions → Repository permissions:**
   - **Contents:** Read and write
   - **Pages:** Read-only (lets the portal show "Website up to date")
5. **Generate token** and copy it. GitHub shows it only once.

## 2. Create the Apps Script service

1. Go to [script.google.com](https://script.google.com) → **New project**. Name it
   *Borne to Bake admin*.
2. Replace everything in `Code.gs` with the contents of [Code.gs](Code.gs), then **Save**.

## 3. Add the settings

**Project Settings** (gear icon) → *Script Properties* → **Add script property**, once for each:

| Property       | Value                         |
|----------------|-------------------------------|
| `ADMIN_PIN`    | the portal PIN                |
| `GITHUB_TOKEN` | the key from step 1           |
| `GITHUB_REPO`  | `BBorne12/borne-to-bake`      |

## 4. Check it

Back in the editor, pick **checkSetup** at the top and click **Run**. Google asks for permission
for the script to connect to an external service (GitHub) and to create a Google Sheet (where
site usage is stored): approve it. If you see "Google hasn't
verified this app", it's your own script, so click *Advanced → Go to Borne to Bake admin*.
The log should say `GitHub OK`, list each file as `ok`, and show the address of the new
*Borne to Bake – site usage* sheet in your Google Drive.

Then pick **makeRecoveryKey** and click **Run**. The log shows a `RECOVERY_KEY`. It lets Claude look
up or reset the PIN for you from this computer.

## 5. Publish it

**Deploy → New deployment** → gear → **Web app**:
- *Execute as:* **Me**
- *Who has access:* **Anyone** (the PIN protects it; after 5 wrong PINs sign-in locks for an hour)

Click **Deploy**, then copy the **Web app URL** (ends in `/exec`).

## 6. Hand off to Claude

Give Claude the **Web app URL** and the **RECOVERY_KEY**. Claude will:
- put the URL in `admin/config.js` (`backendUrl`) and `stats.js` (`STATS_URL`). That address is safe
  to publish.
- save the URL and key in `tools/admin-backend/.recovery.json` on this computer only. The file is
  never committed.

## 7. Switch on quote requests

The form at `/quote/` sends requests to the same service. They are stored in a private Google
Sheet and Drive folder in your account, and emailed to Tiffany.

1. In the *Borne to Bake admin* project at [script.google.com](https://script.google.com), replace
   everything in `Code.gs` with the current [Code.gs](Code.gs), then **Save**.
2. Pick **setupQuotes** at the top and click **Run**. Google asks for new permissions: sending email
   as you (the alerts and confirmations) and using Google Drive (the photos). The log shows the new
   sheet and folder, and a test email goes to Tiffany.
3. **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. The URL stays the same.
   Opening it should show `"version":2`.

To send the alerts somewhere else, add a Script Property `QUOTE_EMAIL` with the address.

## Later

- **Change the PIN:** in the portal under **Settings → Change the PIN**, or ask Claude
  (`py tools/pin.py set <new PIN>`), or edit `ADMIN_PIN` in Script Properties.
- **Forgot the PIN:** ask Claude (`py tools/pin.py get`), or look at `ADMIN_PIN` in Script Properties.
  `py tools/pin.py unlock` clears the one-hour lock after too many wrong tries.
- **Site usage data** is kept for about 13 months in the *Borne to Bake – site usage* sheet.
- **Update the code:** paste the new code, then **Deploy → Manage deployments → ✏️ →
  Version: New version → Deploy**. The URL stays the same.
- **Try the portal without saving anything:** open `/admin/?mock` (any PIN works there).
