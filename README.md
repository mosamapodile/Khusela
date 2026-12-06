# Khusela MVP

> **Presenting? Quick start:** run `python3 server.py`, open **http://localhost:8090**, click **▶ Start the demo**. Thandi opens already signed in (PIN 12345), with her Universal Survivor ID and QR code on the Home screen and her journey filled in. The hub links to the police check, the dashboards and the USSD phone.

*Khusela* (isiZulu/isiXhosa): **to protect**.

Khusela is one survivor-support service with three ways in: a smartphone super-app, USSD on any phone, and existing help lines. All three use the same backend and the same **File** for each survivor.

- **Emergency** sends an alert to the responder desk and the survivor's trusted person, with location. It also starts **Witness** (Ufakazi): encrypted audio or video evidence recorded while the screen goes black.
- **Express** finds a shelter bed for her and all her dependents now. **Standard** books a leave date and starts searching 48 hours before it.
- **My File** is a case record that follows her. She tells her story once. It holds a tamper-evident history, police accountability flags and escalation packs, and share codes that reveal nothing until she approves access.
- **Anonymous by design.** Shelters see a head-count and a request reference, never a name, phone number or File number.
- **For everyone.** Kids mode needs no sign-up. The app also has Easy mode, read-aloud, high contrast, large text, and 5 languages (English, isiZulu, isiXhosa, Sesotho, Afrikaans).
- **Works offline.** The app opens with no signal, and requests queue until the phone reconnects. USSD needs no data at all.

- **Universal Survivor ID.** Every survivor gets one ID, like `KH-4821-7`, that follows her across every channel (USSD, the app, the help lines), every organisation (shelters, police, courts, clinics) and every phone number. It contains no personal details. The last digit is a check digit, so one wrong digit is caught. Police and clinics can **verify** that it's real and see who to call, and nothing else. A caseworker can **move** it to a new number if her phone is lost or taken. Her app shows it as a card with a QR code; scanning the QR opens Verify.

See **ARCHITECTURE.md** for the full design.

---

## Run it (no installs needed)

Requirements: Python 3.10 or newer. It uses the standard library only. No pip and no database server.

```bash
python3 server.py
```

| Open | What it is |
|------|-----------|
| http://localhost:8090/ | Demo hub with links to everything |
| http://localhost:8090/app/ | Khusela super-app: mini-apps for Emergency, Express, Standard, My File, Fast Dial, Fast Call, Find help, Learn, Kids. Use your browser's phone view. |
| http://localhost:8090/app/#/dial | Fast Dial: the in-app dialer. On the **Demo network** it runs `*135#` USSD sessions against the same backend, so no separate simulator is needed. |
| http://localhost:8090/dashboard/ | Dashboard. Demo accounts are on the sign-in page. |

To reset all data, stop the server, delete the `data/` folder, and start it again.

**Seeing an old version of the app?** Open **http://localhost:8090/app/reset.html**. It removes old saved copies in your browser (you stay signed in) and opens the newest version. The app's version number is shown at the bottom of the **Me** page (currently **Version 6**), and the server prints its build number when it starts.

> Camera, microphone and location only work on `localhost` or HTTPS. To test on a real phone, use ngrok (below), which gives you HTTPS.

### Demo accounts (dashboard)

| Role | Username | PIN |
|------|----------|-----|
| Responder desk | `desk` | `11111` |
| Shelter: Ikhaya Safe House (Soweto) | `ikhaya` | `22222` |
| Shelter: Siyakhana (Alexandra) | `siyakhana` | `33333` |
| Shelter: Masakhane Haven (Tembisa) | `masakhane` | `33334` |
| Caseworker: Ikhaya | `caseworker` | `44444` |
| Caseworker: Masakhane | `caseworker2` | `44445` |
| Partner: Legal Aid (demo) | `lawyer` | `55555` |
| Police: SAPS Moroka (demo), verify only | `police` | `66666` |

The USSD activation code for self sign-up is `80080`.

### Run the tests

```bash
python3 tests/test_flows.py      # 50 end-to-end checks on a fresh, temporary database
```

---

## Connect real USSD and SMS (Africa's Talking)

1. Copy `.env.example` to `.env`.
2. Expose your laptop: `ngrok http 8000`.
3. In the Africa's Talking **sandbox**, go to USSD, create a channel, and set the callback to `https://<your-ngrok>.ngrok.io/ussd`.
4. Open the sandbox **simulator** and dial your channel code. The flows are the same as Fast Dial's Demo network.
5. To send real SMS alerts, set the following in `.env` and restart:
   ```
   KHUSELA_SMS_PROVIDER=africastalking
   AT_USERNAME=<your live username>
   AT_API_KEY=<your key>
   KHUSELA_RESPONDER_NUMBER=+27XXXXXXXXX   # a judge's phone for the demo
   ```
   Sandbox SMS only shows up in the simulator. Use a live account with a little credit to reach a real phone.

Khusela never sends an SMS to the survivor's own phone.

---

## 3-minute demo script

1. **Feature phone (USSD).** In the app, open **Fast Dial** (Demo network), set *Dialling as* to a new number, dial `*135#`, choose `3` (Recharge with voucher), and enter `80080`. Choose `2` (Register), pick isiZulu, set a PIN, pick Soweto, and add a trusted contact. The screen shows *"Voucher loaded. Ref: KH-1234"*.
2. Dial again: `3`, then your PIN. The Khusela menu opens in isiZulu. Choose **2** (Express) and enter **3** dependents.
3. **Shelter dashboard** (`ikhaya / 22222`). You see *"4 people, 1 adult + 3 dependents"*, with no name and no number. Click **Accept & hold**.
4. Back on USSD, open **My File**. It shows *"Approved: Ikhaya Safe House… Code: XHYT"*.
5. **Smartphone app.** Sign in with the same phone and PIN. **Press and hold Emergency.** The screen goes black while Witness records. Tap 5 times and enter your PIN to stop.
6. **Responder desk** (`desk / 11111`). The emergency appears in red with GPS, and *SMS sent* shows the alert text.
7. **Shelter** enters the arrival code. She is checked in, and the File moves to the caseworker.
8. **Caseworker** (`caseworker / 44444`). Go to Evidence vault, choose *Use demo key*, then open the File and choose **Unlock & play**. The recording decrypts in the browser. Click **Verify chain**. Log *"Turned away by police"* and generate the **Escalation pack**.
9. **Share codes.** In the app, open My File and make a code *"For my lawyer"*. As `lawyer`, ask for *Statement + Recordings*. She allows it (in the app, or USSD My File, option 4). The lawyer now sees only those two things, and her *Who opened your File* list shows it.
10. **Universal Survivor ID.** In the app, open *My ID* and show the QR code. Sign in as `police` (66666) on the dashboard (or scan the QR): Verify shows *Valid Khusela File, managed by Ikhaya, call Zanele* and nothing more. Change one digit and Verify catches the typo. Then, as `caseworker`, use *Move ID to new number*. The old phone is signed out; on a new phone, *Create account* with the new number brings back the same ID and the whole journey.
11. **Kids mode** and **Easy mode.** Show the three picture buttons, read-aloud, and the language switch.

---

## Project layout

```
server.py              entry point (python3 server.py)
khusela/
  config.py            settings (.env)
  http.py              tiny router + static files + security headers
  db.py                SQLite schema + demo seed
  security.py          PIN hashing, sessions, lockout, codes
  files.py             the File: hash chain, flags, consent, share codes
  matching.py          Express/Standard matching, holds, worker
  witness.py           encrypted evidence storage (ciphertext only)
  qr.py                self-contained QR code generator (for the ID card)
  notify.py            SMS outbox + Africa's Talking
  ussd.py              USSD state machine (Africa's Talking format)
  i18n.py              USSD strings, 5 languages
  api.py               survivor app API
  staff.py             dashboard API + escalation pack
  demo_keys/           DEMO vault key pair (replace before real use)
web/
  app/                 survivor PWA (mini-apps, offline, i18n, Witness)
  dashboard/           responder / shelter / caseworker / partner
  sim/                 redirects to Fast Dial (kept for old links)
  home/                demo hub
tests/test_flows.py    end-to-end tests
```

## Before any real-world use

- **Translations.** All non-English text is a first draft. Have native speakers review it.
- **Vault key.** As the responder desk, open Evidence vault and choose *Create and install new key*. Keep the private key offline with evidence custodians. The demo key ships in this repo and is not secret.
- **Hosting.** Use HTTPS (for example Caddy in front of the app), an encrypted disk, backups, and a POPIA review with a data-retention policy.
- **Legal review.** Check Witness recordings against evidence law and RICA.
- **Demo data.** Shelter names, addresses and numbers are fictional. The national help-line numbers are real.
