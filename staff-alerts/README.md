# Booking Vessel Alerts (LX Pantos staff only)

Operations staff register a new booking (customer → route → vessel → booking no.). If another sailing on the same route (POL→POD) will **arrive earlier than the booked vessel** (for example because the booked vessel is delayed), the people on the booking get a "review vessel change" e-mail.

Recipients: the booker who registered it + that customer's HQ PIC (set once per customer in the HQ PIC section at the bottom of the page, auto-copied on every alert). All must be `@lxpantos.com`.

- Opening screen: the booker picks their country (Vietnam, Indonesia, China, Hong Kong, Taiwan, Korea), then their e-mail from that country's list (editable on the same screen). The chosen e-mail is the booker who gets the alerts. Only that country's POLs are offered. For **Korea** (HQ, oversees everything) the list is Korean staff plus every HQ PIC, and every POL is offered. Remembered in the browser, changeable from the header.
- Customers: SAE-A, HANSOLL, YAKJIN, SHINWON, HANSAE, SSTS, NOBRAND (`CUSTOMERS` in `src/worker.js`)
- Schedules: the homepage's own data, `build/data/<route>.json` (lxpantosfashion.co.kr)
- Access: **employee no. + password**, approved people only (`src/auth.js`). Approved numbers come from the `SEED_EMPNOS` secret (comma-separated), the old `STAFF_PASSWORDS` list, or the admin's approvals; all start with password `0000` and must set their own (6+ characters, plus their @lxpantos.com e-mail if unknown) at the first sign-in. Others use "Request access": the request is mailed to `ADMIN_MAIL` (default `SMTP_USER`) with an approve / reject page. Admins (`ADMIN_EMPNOS` secret) also get a "Staff access" panel: approve, add, reset to 0000, remove. Accounts live in KV (`acct:<no>`, requests `areq:<no>`). Employee numbers are never committed (public repo): set them with `sh deploy-access.sh`. Overseas staff without numbers still use "Sign in with name" (overseas booker list + shared `STAFF_PASSWORD`). Each person's office country comes from those lists (anyone else is Korea). The cookie lasts a year and is signed over the password hash, so a reset or removal signs the person out. 5 wrong tries per IP (10 per employee no.) lock for an hour.
- Storage: bookings live only in Cloudflare KV. This GitHub repo is public, so booking numbers never go into it.
- Mail: sent from Gmail (kohhousemac@gmail.com, shown as "LX Pantos Vessel Alerts") over SMTP with an app password

## Alert rule

Every day at 09:00 KST each active booking is checked. A mail is sent when the same route has a sailing that

- arrives before the booked vessel's current ETA,
- departs on or after the booked ETD (an earlier ship may leave before the cargo is ready), and
- is not ⛔ booking-closed and has not sailed.

This applies whether or not the booked vessel itself has been delayed; the mail says so when it has.

The same situation is mailed only once. A new mail goes out when the ETA slips further or the list of faster sailings changes. Once the booked vessel sails, the booking is deleted and no more alerts go out. HQ PICs and Korea bookers get the mail in Korean; overseas bookers in English.

**Find booking** (top of the page): search by booking number to see everything registered, then
- **Change vessel** — rebook onto another sailing on the same route; alerts restart from the new vessel's ETA, and the change is kept in the booking's history.
- **Cancel booking** — stops alerts; the booking stays visible as Cancelled for 30 days.

## One-time setup

### 1. Deploy to Cloudflare
```bash
cd staff-alerts
npm install
npx wrangler login
npx wrangler kv namespace create BOOKINGS   # put the printed id in wrangler.toml (REPLACE_WITH_KV_ID)
npx wrangler deploy                         # Worker (PAGE_URL = https://vessel-alert.pages.dev/)
(cd proxy && npx wrangler pages deploy --branch main)   # front door on our own domain
```

### 2. Staff password
```bash
npx wrangler secret put STAFF_PASSWORD    # the shared password
openssl rand -base64 48 | npx wrangler secret put SESSION_SECRET
```
To change the password later, run the first line again; everyone has to enter the new one.

Korea employee numbers (replaces the whole list each time, so include everyone):
```bash
printf '%s' '{"name@lxpantos.com":"1234"}' | npx wrangler secret put STAFF_PASSWORDS
```

### 3. Sending mail (Gmail)
1. On the Google account (2-Step Verification on), create an **app password**: https://myaccount.google.com/apppasswords
2. Cloudflare dashboard → Workers & Pages → lxpantosfashionstaff → Settings → Variables and Secrets → Add → type **Secret**, name `SMTP_PASS`, value = the 16-letter app password.
3. Set `MAIL_MODE = "gmail"` in `wrangler.toml` and `npx wrangler deploy`. Use **Send test mail** on the page to confirm.

Gmail allows about 500 recipients a day, far more than this needs.

## Local testing
```bash
npm test                       # comparison logic tests (includes every real lane file)
printf 'STAFF_PASSWORD=test\nSESSION_SECRET=dev\n' > .dev.vars
npx wrangler dev --test-scheduled
# browser: http://localhost:8787   run a check: curl "http://localhost:8787/__scheduled?cron=15+*/3+*+*+*"
```
`.dev.vars` is not committed.

## Address: vessel-alert.pages.dev

Company networks block `*.workers.dev`, and the user wanted no company name in the
address, so staff use https://vessel-alert.pages.dev/. `proxy/` is a Cloudflare Pages
project (`vessel-alert`) that forwards every request to the Worker over a service binding.
Deploy it with `cd proxy && npx wrangler pages deploy --branch main`.

The older front door, Pages project `lxpantosstaff` on staff.lxpantosfashion.co.kr
(Gabia `staff CNAME lxpantosstaff.pages.dev.`), still works but is no longer linked.

## MBL arrival tracking (homepage footer)

The footer of lxpantosfashion.co.kr has a form: **MBL No. + carrier + e-mail + optional CC (up to 5 addresses)**; allowed domains (2026-12-09): @lxpantos.com, @sae-a.com, @yakjin.com, @ssts.co.kr, @shinwon.com, @hansae.com (`MAIL_RE` in `src/mbl.js`, `RE` in `build/src/mbl.html`). Optional PO No., Fashion No. and Remark fields (2026-12-09) are stored on the tracking record (`po`, `fashion`, `memo`) and shown in the confirmation and daily mails; registering the same MBL + e-mail again updates them. CC people get every mail too (real Cc header); registering the same MBL + e-mail again adds the new CC addresses. The person gets a confirmation mail, then a report mail every morning until the carrier shows the cargo arrived at POD (then a final mail and tracking ends). Mails have no "Stop tracking" link (mail scanners kept opening it and stopping tracking seconds after registration); since 2026-12-09 the homepage panel has a **stop request** form (MBL + e-mail): if the address is the registrant or a Cc of an active tracking of that MBL it gets a mail with a `/mbl/stop?k=` link (48 h); the link opens a page with a confirm button and only the button's POST acts (registrant → tracking stopped + last mail to everyone; Cc → that address removed from Cc), so mail scanners opening links change nothing. Admin (tracker token): `GET /api/mbl/admin/list`, `POST /api/mbl/admin/cc-remove {email, registrant?}`.

- Code: `src/mbl.js` (wired into `src/worker.js`). Requests live in KV under `t:<id>`, never in this public repo.
- **Excel bulk upload (staff page, 2026-12-18):** signed-in staff upload an .xlsx/.xls/.csv list in the "MBL tracking — Excel upload" card (`POST /api/mbl/uploads`, raw body + `x-filename`, max 5 MB, KV `up:<id>` meta + `upf:<id>` bytes). A Claude scheduled task on the MacBook ("MBL 엑셀 일괄 등록", Mon/Wed/Fri 08:30 KST) reads `GET /api/mbl/uploads/pending` and `GET /api/mbl/uploads/<id>/file` (tracker token), works out the columns itself, and posts `POST /api/mbl/uploads/<id>/process {rows:[{row, mbl, carrier, email?, cc?, hbl?, po?, fashion?, memo?}], skipped:[{row, mbl, reason}]}`. Rows go through the same validation as the homepage form (no per-IP or per-person limit; a row without e-mail goes to the uploader); each requester gets **one summary mail** instead of one confirmation per MBL, and the uploader gets a result mail listing rows that were not registered. The stored file is deleted after processing.
- Carriers offered: every carrier the schedule pages collect (`CARRIERS` in `src/mbl.js`, `MBL_CARRIERS` in `build/build.py` — keep both lists the same).
- Limits: 30 active per e-mail, 20 new per IP per day, 300 active in total; stops after 5 days in a row "not found" or 90 days.
- Who reads the carrier sites: a Claude scheduled task on the user's MacBook ("MBL 도착 추적 데일리", task id `mbl-arrival-tracking-daily`), every day at 09:00 while the Claude app is open. It reads `GET /api/mbl/queue` (header `x-tracker-token`, token in `~/.config/lxpantos/tracker_token`), looks each MBL up on the carrier's own tracking page (no CAPTCHA solving, no getting around IP blocks; unreadable = `blocked`), and posts `POST /api/mbl/<id>/report` `{status: in_transit|not_departed|arrived|not_found|blocked, vessel, voyage, pol, pod, etd, atd, eta, ata, transshipment, events[{date,location,event,vessel,voyage}], summary, sourceUrl}`. The Worker sends the mail (once per day per MBL; a repeated "blocked" is not re-mailed). The cloud routine on the Mac mini (8:43 KST) runs too, with its own token in secret `TRACKER_TOKEN_CLOUD`; the server accepts either and takes one report per MBL per day, so whichever runs first reports.
- New token: `./deploy-mbl.sh <TRACKER_TOKEN>` sets the secret and deploys. Write the same value to `~/.config/lxpantos/tracker_token` on the Mac that runs the task.

## Vessel tracking (2026-12-09)

Homepage top bar **모선 추적**: vessel name + voyage (optional) + carrier + destination port + `@lxpantos.com` e-mail (+ up to 5 `@lxpantos.com` Cc, remark). Code: `src/vessel.js` (KV `v:<id>`), panel `build/src/vsl.html`. Every morning the Claude tracker reads the vessel's schedule on the **carrier's own website** (not AIS sites) and posts `POST /api/vsl/<id>/report {status: en_route|arrived|not_found|blocked, summary, voyage, port, eta, ata, calls:[{port, eta, etd, ata, atd}], sourceUrl}` (queue: `GET /api/vsl/queue`, admin: `GET /api/vsl/admin/list`, tracker token). The mail shows the destination ETA (first reported date struck through when it moves) and the port rotation; `arrived` sends the last mail and ends tracking; 5 days of `not_found` or 60 days end it too. Stop: the panel's 추적 중단 요청 (`POST /api/vsl/stop {vessel, email}`) uses the same confirm-mail + button page as MBL tracking (`/mbl/stop?k=`).
