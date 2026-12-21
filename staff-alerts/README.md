# Booking vessel alerts — staff page (LX Pantos staff only)

Staff page at https://vessel-alert.pages.dev/ (2026-12-18 layout): **1 Customer** (pills) → **2 HQ PIC** (expand; tick which of that customer's HQ PICs get the alerts, edit the list) → **3 Booking list upload (Excel)**.

How it works: staff upload a booking list (booking no., B/L no., POL, POD, vessel, voyage, memo) for a customer (`POST /api/uploads`, raw body + headers `x-filename`, `x-customer`, `x-cc` = ticked HQ PICs; max 5 MB, KV `up:<id>` meta + `upf:<id>` bytes). A Claude scheduled task on the MacBook (task id `mbl-excel-bulk-register`, Mon/Wed/Fri 08:30 KST) reads `GET /api/uploads/pending` (items + `routes:[{routeId,label}]`) and `GET /api/uploads/<id>/file` (tracker token), maps POL/POD to a routeId, and posts `POST /api/uploads/<id>/process {rows:[{row, bookingNo, bl?, routeId, vessel, voyage?, memo?}], skipped:[{row, bookingNo, reason}]}`. Each row's vessel must be on that route's schedule (`build/data/<routeId>.json` via `DATA_BASE`); its ETD/ETA there become `origEtd/origEta`. Booking records `b:<id>` keep `customer`, `bl`, `notify` = uploader, `pics` = ticked HQ PICs. The uploader gets a result mail; then file and upload record are deleted.

Upload rules (user 2026-12-21): bookings are identified and de-duplicated by **MBL (B/L) number** (`bl`; the file's "booking no." column often holds LX Pantos SO numbers, kept as `soNo`). Rows without an MBL are listed as not registered. Left out quietly (only counted in the result mail): Central America PODs (Guatemala, Nicaragua — `isCentralAmerica`), LCL (`lcl`/`type`/memo "LCL"/"CFS"), vessels already sailed, and bookings where no other open sailing leaving within 14 days of the booked ETD has a shorter transit or earlier ETA (`hasFasterOption`) — those vessels will not change. The task should send `pol`, `pod` and `lcl`/`type` with each row and skipped row so these can be told apart.

Daily check (cron `0 0 * * *` = 09:00 KST, `runCheck` in `src/worker.js`, `evaluate` in `src/logic.js`): if another sailing on the same route arrives earlier than the booked vessel (often after the booked one slips), the uploader + PICs get the "Vessel change" mail (`alertMail` in `src/mail.js`, with booking and B/L number; Korean / English / local language by the booker's office). Same alert is not repeated; a booking is deleted once its vessel departs. Booking vessel alerts were briefly removed on 2026-12-18 by mistake and restored the same day.

MBL arrival tracking (homepage form, below) is a **separate** feature and has no staff-page upload.


- Customers: SAE-A, HANSOLL, YAKJIN, SHINWON, HANSAE, SSTS, NOBRAND, F&F (`CUSTOMERS` in `src/worker.js`)
- Access: **employee no. + password**, approved people only (`src/auth.js`). Approved numbers come from the `SEED_EMPNOS` secret (comma-separated), the old `STAFF_PASSWORDS` list, or the admin's approvals; all start with password `0000` and must set their own (6+ characters, plus their @lxpantos.com e-mail if unknown) at the first sign-in. Others use "Request access": the request is mailed to `ADMIN_MAIL` (default `SMTP_USER`) with an approve / reject page. Admins (`ADMIN_EMPNOS` secret) also get a "Staff access" panel: approve, add, reset to 0000, remove. Accounts live in KV (`acct:<no>`, requests `areq:<no>`). Employee numbers are never committed (public repo): set them with `sh deploy-access.sh`. Overseas staff without numbers still use "Sign in with name" (overseas booker list + shared `STAFF_PASSWORD`). Each person's office country comes from those lists (anyone else is Korea). The cookie lasts a year and is signed over the password hash, so a reset or removal signs the person out. 5 wrong tries per IP (10 per employee no.) lock for an hour.
- Mail: sent from Gmail (kohhousemac@gmail.com, shown as "LX Pantos Vessel Alerts") over SMTP with an app password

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
printf 'STAFF_PASSWORD=test\nSESSION_SECRET=dev\nTRACKER_TOKEN=dev\nMAIL_MODE=log\n' > .dev.vars
npx wrangler dev
# browser: http://localhost:8787
```
`.dev.vars` is not committed.

## Address: vessel-alert.pages.dev

Company networks block `*.workers.dev`, and the user wanted no company name in the
address, so staff use https://vessel-alert.pages.dev/. `proxy/` is a Cloudflare Pages
project (`vessel-alert`) that forwards every request to the Worker over a service binding.
Deploy it with `cd proxy && npx wrangler pages deploy --branch main`.

The older front door, Pages project `lxpantosstaff` on staff.lxpantosfashion.co.kr
(Gabia `staff CNAME lxpantosstaff.pages.dev.`), still works but is no longer linked.

## Market rate entry (admins, 2026-12-19)

Staff page card **시장가 입력** (admins only, `ADMIN_EMPNOS`). Replaces mailing the market-rate Excel around.
- Type a rate (lane · period · 40ft USD · carrier optional · memo optional) or read an Excel in the browser: the US FAK mail file (셀링 sheet, same rules as `build/us_fak.py`, 40ft only) or any table with lane / period / 40ft columns (template CSV on the page). Rows go to a check list (shows the homepage's current value), then **Save**.
- Period `2026-12` = monthly (note "12월"); `2026-12-14` = dated/weekly (note "W51", ISO week). Asia lanes: carrier blank; US lanes: one row per carrier.
- Stored in KV `mkt:rows` (`src/market.js`, checks in `src/market-core.js`). A row replaces the homepage's built-in `market_rate_40` row with the same lane + date + carrier.
- `GET /api/mkt/public` (anyone, CORS, 60 s cache) is fetched by the homepage (`build/src/mkt.html`) on load and laid over `market_rate_40`, so saved rates show within a minute without a rebuild. Lanes with no built-in rate get a hidden Market rate panel that appears once a rate exists.
- Admin API: `GET /api/mkt` (rows, lanes, current values), `POST /api/mkt {rows}`, `POST /api/mkt/delete {keys}`. Deleting a row brings back the built-in value.
- These rows are not copied into the dashboard artifact or `build/data/market_rate_40.json`.

## MBL arrival tracking (homepage footer)

The footer of lxpantosfashion.co.kr has a form: **MBL No. + carrier + e-mail + optional CC (up to 5 addresses)**; allowed domains (2026-12-09): @lxpantos.com, @sae-a.com, @yakjin.com, @ssts.co.kr, @shinwon.com, @hansae.com (`MAIL_RE` in `src/mbl.js`, `RE` in `build/src/mbl.html`). Optional PO No., Fashion No. and Remark fields (2026-12-09) are stored on the tracking record (`po`, `fashion`, `memo`) and shown in the confirmation and daily mails; registering the same MBL + e-mail again updates them. CC people get every mail too (real Cc header); registering the same MBL + e-mail again adds the new CC addresses. The person gets a confirmation mail, then a report mail every morning until the carrier shows the cargo arrived at POD (then a final mail and tracking ends). Mails have no "Stop tracking" link (mail scanners kept opening it and stopping tracking seconds after registration); since 2026-12-09 the homepage panel has a **stop request** form (MBL + e-mail): if the address is the registrant or a Cc of an active tracking of that MBL it gets a mail with a `/mbl/stop?k=` link (48 h); the link opens a page with a confirm button and only the button's POST acts (registrant → tracking stopped + last mail to everyone; Cc → that address removed from Cc), so mail scanners opening links change nothing. Admin (tracker token): `GET /api/mbl/admin/list`, `POST /api/mbl/admin/cc-remove {email, registrant?}`.

- Code: `src/mbl.js` (wired into `src/worker.js`). Requests live in KV under `t:<id>`, never in this public repo.
- MBL Excel upload on the staff page existed briefly on 2026-12-18 and was removed (the staff page is for booking vessel alerts).
- Carriers offered: every carrier the schedule pages collect (`CARRIERS` in `src/mbl.js`, `MBL_CARRIERS` in `build/build.py` — keep both lists the same).
- Limits: 30 active per e-mail, 20 new per IP per day, 300 active in total; stops after 5 days in a row "not found" or 90 days.
- Who reads the carrier sites: a Claude scheduled task on the user's MacBook ("MBL 도착 추적 데일리", task id `mbl-arrival-tracking-daily`), every day at 09:00 while the Claude app is open. It reads `GET /api/mbl/queue` (header `x-tracker-token`, token in `~/.config/lxpantos/tracker_token`), looks each MBL up on the carrier's own tracking page (no CAPTCHA solving, no getting around IP blocks; unreadable = `blocked`), and posts `POST /api/mbl/<id>/report` `{status: in_transit|not_departed|arrived|not_found|blocked, vessel, voyage, pol, pod, etd, atd, eta, ata, transshipment, events[{date,location,event,vessel,voyage}], summary, sourceUrl}`. The Worker sends the mail (once per day per MBL; a repeated "blocked" is not re-mailed). The cloud routine on the Mac mini (8:43 KST) runs too, with its own token in secret `TRACKER_TOKEN_CLOUD`; the server accepts either and takes one report per MBL per day, so whichever runs first reports.
- New token: `./deploy-mbl.sh <TRACKER_TOKEN>` sets the secret and deploys. Write the same value to `~/.config/lxpantos/tracker_token` on the Mac that runs the task.

## Vessel tracking (2026-12-09)

Homepage top bar **모선 추적**: vessel name + voyage (optional) + carrier + destination port + `@lxpantos.com` e-mail (+ up to 5 `@lxpantos.com` Cc, remark). Code: `src/vessel.js` (KV `v:<id>`), panel `build/src/vsl.html`. Every morning the Claude tracker reads the vessel's schedule on the **carrier's own website** (not AIS sites) and posts `POST /api/vsl/<id>/report {status: en_route|arrived|not_found|blocked, summary, voyage, port, eta, ata, calls:[{port, eta, etd, ata, atd}], sourceUrl}` (queue: `GET /api/vsl/queue`, admin: `GET /api/vsl/admin/list`, tracker token). The mail shows the destination ETA (first reported date struck through when it moves) and the port rotation; `arrived` sends the last mail and ends tracking; 5 days of `not_found` or 60 days end it too. Stop: the panel's 추적 중단 요청 (`POST /api/vsl/stop {vessel, email}`) uses the same confirm-mail + button page as MBL tracking (`/mbl/stop?k=`).
