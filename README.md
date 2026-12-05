# Perlage Link Monitor

Browser based URL monitoring with Playwright, Google Sheets and Telegram.

## Schedule

Runs twice daily, at 8:00 AM and 8:00 PM Philippine time. GitHub scheduled workflows may start slightly late. You can run it manually from **Actions > Perlage Link Monitor > Run workflow**.

## Setup

1. Open the Google Sheet's **Extensions > Apps Script** project.
2. Click **+ > Script**, name it `Bridge`, and copy the code from [apps-script-bridge.gs](apps-script-bridge.gs).
3. Open **Project Settings > Script Properties**, add `BRIDGE_SECRET` with a long random string you generate. It is a separate secret from your Telegram token.
4. Deploy via **Deploy > New deployment > Web app**. Set **Execute as: Me** and **Who has access: Anyone**. Authorize the deployment. Copy the Web App URL ending in `/exec`.
5. In GitHub, open **Settings > Secrets and variables > Actions > New repository secret**. Create these three secrets:
   * `WEB_APP_URL`: the Apps Script Web App URL ending in `/exec`
   * `BRIDGE_SECRET`: same secret as your Apps Script property
   * `TELEGRAM_TOKEN`: Telegram bot token (regenerate in BotFather if previously shared)
6. Open **Actions > Perlage Link Monitor > Run workflow** to test.
7. Confirm the results in Google Sheets and your Telegram channel. If satisfactory, turn off the old Apps Script monitor by running `disableAutoMonitor` in Apps Script so the old hourly trigger stops.

**Keep all tokens and the bridge secret out of code and chat.** The Telegram channel ID is already configured in the workflow.

## Understanding results

* **Working**: a nonrestricted website rendered successfully with substantive text.
* **Error**: confirmed HTTP error or visible error wording; errors are retried before being reported.
* **Blocked**: automated requests were rate limited or challenged.
* **Unverified**: the browser could not confidently establish whether a profile exists.

Instagram and OnlyFans are marked **Unverified** when no explicit error appears. They are not assumed to work merely because they return HTTP 200. Both platforms may challenge cloud browsers; a browser does not guarantee reliable profile verification.

The Google Sheet's `Links` tab is authoritative. Add a name and full URL on a new row to monitor it. Column H set to `off` disables Telegram alerts for that row. The `History` tab records status transitions.

GitHub retains screenshots for 7 days in its workflow artifacts. Confirmed error alerts also send the screenshot to Telegram when possible.

## Limitations

* This project does not log in to Instagram or OnlyFans and does not attempt to bypass CAPTCHAs or access controls.
* GitHub cannot guarantee exact schedule start times.
* Broken short links can often be verified without a browser, but access restrictions can cause false uncertainty.
* Google Apps Script's public web app URL is protected by `BRIDGE_SECRET`; keep the secret confidential.
