# Khusela — System Architecture (MVP v0.1)

> *Khusela* (isiZulu/isiXhosa): **to protect**.
> One survivor-support service, many doors in. Every door leads to the same backend
> and the same **File**.

---

## 1. Design principles

| # | Principle | What it means in the code |
|---|-----------|---------------------------|
| P1 | **The survivor picks the channel** | App (private phone), USSD (watched phone / feature phone), phone lines (children, people who can't type). All three hit one backend. |
| P2 | **Silence** | Khusela never sends SMS, calls or push notifications *to the survivor*. She checks status when it is safe (re-dial or open the app). |
| P3 | **Anonymity by default** | Shelters see a request reference, a head-count and an arrival window — never a name, phone number or origin area. Names enter the File only at intake, with recorded consent. |
| P4 | **Tell your story once** | One File per survivor that follows her across shelters, police, court and legal aid. Statement recorded once, versioned, hashed. |
| P5 | **Evidence nobody can tamper with — or read without permission** | Witness (Ufakazi) recordings are encrypted *on the phone* with a vault public key. The phone and the server cannot decrypt them. Every File event is hash-chained. |
| P6 | **Works for everyone** | 5 languages, Easy mode, read-aloud, screen-reader labels, 48px+ one-tap targets, Kids mode with no sign-up. |
| P7 | **Works with bad connectivity** | USSD needs no data. The app is an offline-first PWA; requests queue and send when the signal returns. |
| P8 | **Zero-install deploy** | Backend is pure Python 3 standard library + SQLite. `python3 server.py` and you're live. |

---

## 2. System context

```
                         ┌────────────────────────────────────────────────────────┐
   SURVIVOR CHANNELS     │                 KHUSELA CORE (one backend)              │   RESPONDERS & PARTNERS
                         │                                                        │
 ┌───────────────┐ HTTPS │  ┌──────────┐  ┌──────────────┐  ┌──────────────────┐  │  ┌──────────────────────┐
 │ Khusela app   │──────►│  │ App API  │  │ File service │  │ Matching engine  │  │  │ Dashboard (web)      │
 │ (PWA, offline)│       │  │ /api/*   │─►│ events, hash │◄─│ + worker (15s)   │  │◄─│  • Responder desk    │
 └───────────────┘       │  └──────────┘  │ chain, flags │  └──────────────────┘  │  │  • Shelter staff     │
 ┌───────────────┐ USSD  │  ┌──────────┐  │ share codes  │  ┌──────────────────┐  │  │  • Caseworker        │
 │ Any phone     │──AT──►│  │ USSD     │─►│ consent      │  │ Notifier (SMS    │──┼─►│  • Partner (lawyer)  │
 │ *135# voucher │gateway│  │ engine   │  └──────┬───────┘  │ outbox → AT SMS) │  │  └──────────────────────┘
 └───────────────┘       │  │ /ussd    │         │          └──────────────────┘  │  ┌──────────────────────┐
 ┌───────────────┐ voice │  └──────────┘  ┌──────▼───────┐  ┌──────────────────┐  │  │ Trusted contact /    │
 │ Fast Dial     │──────►│ (existing      │ SQLite (WAL) │  │ Evidence store   │  │  │ responder phones     │
 │ Childline,    │       │  lines: GBVCC, │              │  │ encrypted chunks │  │  │ (receive SMS alerts) │
 │ GBVCC, 10111  │       │  Childline)    └──────────────┘  └──────────────────┘  │  └──────────────────────┘
 └───────────────┘       └────────────────────────────────────────────────────────┘
```

---

## 3. Channels

### 3.1 Khusela app — a super-app of mini-apps (PWA)
Installable from the browser, cached for offline use, no app store needed for the MVP.

| Mini-app | Before PIN? | What it does |
|----------|:-----------:|--------------|
| **Kids** | ✅ | Three picture buttons → Childline, police, GBV Command Centre. No sign-up, no data stored. Reads itself aloud. |
| **Fast Dial** | ✅ | One-tap tiles for help lines and USSD codes. Falls back to a big "copy code" view where a phone blocks `*`/`#` links. |
| **Find Help** | ✅ | Directory by need + area with live bed counts and "updated x ago" freshness. |
| **Learn** | ✅ | Pamphlets (rights, protection orders, safety plan, what to pack). Cached offline. App only — too long for USSD. |
| **Emergency** | 🔒 | Hold-to-activate (2s). Alerts responder desk + trusted contact with location; starts **Witness**; screen goes dark. Offline: big "Dial" buttons + queued alert. |
| **Express** | 🔒 | "How many dependents?" → background search for a shelter that fits everyone. |
| **Standard** | 🔒 | Dependents + leave date → search starts 48h before (NGOs can't hold beds longer). |
| **My File** | 🔒 | Status, arrival code, next step, quick actions (police turned me away / case number / call me), Witness recordings, timeline, share codes, access approvals. |
| **Settings** | 🔒 | Language, Easy mode, read-aloud, text size, contrast, Witness video on/off, trusted contact, PIN. |

### 3.2 USSD (any phone, zero data)
Simulates sitting inside a network operator's own menu (target: `*135#`). Khusela is reached by typing a PIN into **"Recharge with voucher"**. Implements the Africa's Talking callback contract (`sessionId, serviceCode, phoneNumber, text` → `CON …` / `END …`), so the same endpoint works with the sandbox simulator, a real short code, or the built-in simulator at `/sim`.

```
*135# ─► Network Services: 1 Balance · 2 Buy data · 3 Recharge with voucher · 4 Help
              │ 3
              ▼
        Enter voucher number:
   ┌──────────┼──────────────────────────┬──────────────────────────────┐
 [PIN]     [80080 activation]        [anything else]
   │          │                           │
   ▼          ▼                           ▼
 Khusela   1 Help now  2 Register      "Invalid voucher number."   ◄── identical for
 1 Emergency            │                                              every wrong input
 2 Express              language → PIN → PIN again → area → trusted contact
 3 Standard             → "Voucher loaded. Ref: KH-1234"
 4 My File ─► 1 Turned away · 2 Case no. · 3 Call me · 4 Access requests · 5 I'm going
```

### 3.3 Phone lines
The MVP links to existing staffed lines (GBV Command Centre, Childline, SAPS, EMS). A Khusela-operated toll-free line is roadmap.

---

## 4. Backend modules (`khusela/`)

| Module | Responsibility |
|--------|----------------|
| `http.py` | Tiny router, JSON/form parsing, static files, security headers. |
| `db.py` | Schema, migrations-on-start, seed data. |
| `security.py` | PBKDF2 PIN hashing, session tokens, login throttling, random codes (no ambiguous characters). |
| `files.py` | File service: hash-chained events, timeline, accountability flags, consent, share codes, access requests. |
| `matching.py` | Express/Standard matching, holds, arrival codes, expiry; background worker. |
| `notify.py` | SMS outbox; `console` provider (demo) or `africastalking` provider (live). |
| `ussd.py` | USSD state machine (stateless — rebuilt from the `text` history each hop). |
| `i18n.py` | Server-side strings for USSD (5 languages). |
| `api.py` | Survivor app API (`/api/*`). |
| `staff.py` | Dashboard API (`/staff/*`) with role-based access + access logging. |

### Why stateless USSD?
Africa's Talking sends the **whole input history** every hop (`3*12345*2*3`). Re-deriving state from it means no session store, no race conditions, and restarts never break a live session. Side effects (emergency, request creation) are made idempotent with a `(sessionId, action)` key.

---

## 5. Data model (SQLite)

```
users ──1:1── files ──1:N── events (hash chain)
                 │ ├─1:N── requests ──N:1── ngos
                 │ ├─1:N── witness_sessions ──1:N── evidence_chunks
                 │ ├─1:N── share_codes ──1:N── access_requests ──► consents
                 │ ├─1:N── statements (versioned)
                 │ ├─1:N── state_contacts (police, court, protection orders)
                 │ ├─1:N── callbacks
                 │ └─1:N── access_log
emergencies (may exist without a user — "Help now" from unregistered phone)
staff (roles: responder, shelter, caseworker, partner) ──N:1── ngos
outbox (every SMS, for audit + demo)
```

Key fields:
* `requests.ref` (`REQ-7F3A`) — the **only** identifier a shelter sees. It is not the File number, so shelter records can't be joined to other services.
* `requests.arrival_code` — 4 characters, shown to the survivor; the shelter enters it at the door to check her in.
* `events.hash = SHA256(prev_hash | file_no | type | summary | detail | created_at)` — any edit breaks the chain; the dashboard has a **Verify chain** button.

---

## 6. Core flows

### 6.1 Express
```
Survivor (app/USSD)        Core                          Shelter dashboard
  dependents=3 ─────────►  request(searching, people=4)
                           worker: find NGO with beds≥4,
                           accepts children, same area,
                           freshest data ───────────────► "REQ-7F3A · 4 people · Express"
                                                 ◄──────── Accept, hold 3h
                           beds −4, hold_until, arrival code K7QM
  re-dial/open My File ◄── "Approved: Ikhaya, go by 15:00, code K7QM"
  "I'm going" ──────────►  confirmed
                                                 ◄──────── Check in: K7QM
                           arrived · lead NGO set · caseworker assigned
```
Hold expires without arrival → beds returned, request re-searched, event logged.
No match within the window → `needs_placement`, flagged for caseworkers.

### 6.2 Standard
Same as Express, but the request sits in `booked` until 48h before the leave date (demo: a **fast-forward** button on the dashboard).

### 6.3 Emergency + Witness (Ufakazi)
```
App: hold 2s ─► POST /api/emergency {lat,lng}  ─► emergencies + File event + SMS (desk, trusted contact)
            └─► Witness: getUserMedia → MediaRecorder(5s slices)
                 per session: AES-GCM key K (random), wrapped with vault RSA-OAEP public key
                 per chunk: encrypt(K, iv) → upload {ciphertext, iv, sha256}
                 screen goes black; tap 5× + PIN to stop
Server: stores ciphertext only (cannot decrypt) · chunk hashes · seals session on stop/inactivity
Dashboard: authorised staff load the vault PRIVATE key into their browser → unwrap K → decrypt → play
```
USSD Emergency = alert + File event (no recording possible over USSD — stated honestly).

### 6.4 Share codes & consent
```
Survivor: create code "For my lawyer" → KHS-7Q4M-9PXD (random; reveals nothing)
Lawyer (dashboard): enter code + scopes [statement, evidence] + reason → access request
Survivor (app or USSD My File → 4): Allow / Deny per request
Allowed → consent row → lawyer sees ONLY granted scopes · every view logged
Survivor can revoke a code at any time (pending requests die with it)
```

### 6.5 Accountability flags (computed live)
* `turned_away` event logged
* police visit with no case number after 48h
* no File activity for 14 days
* protection order granted but not served after 7 days

**Escalation pack** = printable dated timeline addressed to the station commander and the Civilian Secretariat for Police.

---

## 6.6 Universal Survivor ID

The ID ties every channel, organisation and phone number to one File.

* **Format** `KH-NNNN-C`: random digits plus a Luhn check digit. It holds no personal data, it's easy to read aloud and type on a keypad, and one wrong digit is detected. It grows to more digits when needed.
* **Same everywhere:** the USSD receipt (*Voucher loaded. Ref: KH-4821-7*), the app's ID card and QR code, the Journey header, the dashboard and the escalation pack.
* **Verify** (`POST /staff/verify`, any staff role including the `verifier` role for police and clinics) returns only: valid, managed by, caseworker, contact number, opened date, status. Every check is logged, and the survivor sees *"Your ID was checked by Sgt. Mokoena, SAPS"* in her Journey and on her ID screen.
* **QR** (`GET /api/id/qr`) encodes the dashboard Verify link. It's generated server-side by `qr.py` with no dependencies.
* **Move to a new number** (`POST /staff/move-id`, caseworker or responder, after confirming her identity): updates the phone number, signs out every session on the old phone, and clears the PIN. She sets a new PIN on the new phone (in the app, or on USSD with the activation code) and gets the **same ID and Journey** back.
* **Linked numbers:** police case numbers, court and order references attach to the ID through the File's police and court record.

## 7. Roles & what each can see

| Role | Sees | Never sees |
|------|------|------------|
| **Responder desk** | Emergencies (phone + location, needed to dispatch), SMS outbox, network bed totals, assisted registration | Statements, evidence |
| **Shelter staff** | Own beds, anonymous requests routed to them (`REQ-ref`, head-count, window), check-in | Names, phones, File numbers, origin areas |
| **Caseworker** | Files where their NGO is lead (after check-in): timeline, statement, state contacts, flags, evidence | Files of other NGOs (unless transferred with consent) |
| **Partner** (lawyer, other NGO) | Only scopes the survivor approved via a share code | Anything else |
| **Verifier** (police desk, clinic, court) | Whether a Survivor ID is valid, and who to call | Any File content |

Every staff read of a File writes to `access_log`, which the survivor can see.

---

## 8. Security

* PINs: PBKDF2-HMAC-SHA256, 200k iterations, per-user salt. 5 wrong tries → 15-minute lock (per phone). On USSD a locked account still shows "Invalid voucher number" — no oracle.
* App unlock works offline: the app keeps a PBKDF2 hash of the PIN locally to unlock; tokens are refreshed online.
* Session tokens: 32 random bytes, server-side, expiring.
* USSD request bodies are never logged (they contain the PIN).
* Evidence: client-side AES-256-GCM, key wrapped with RSA-OAEP-2048 (vault key). Server stores ciphertext + SHA-256 only. **Demo vault key is shipped for convenience — generate a new one from the dashboard before any real use.**
* Security headers: CSP, no-referrer, no-store on API responses, `X-Frame-Options: DENY`.
* Quick exit on every app screen: wipes the view and replaces history with a neutral site.

## 9. Offline strategy

| Situation | Behaviour |
|-----------|-----------|
| No data, feature phone | USSD (zero data). |
| App, no signal | App shell, Fast Dial, Find Help (last known), Learn, Kids all work from cache. |
| Emergency offline | Big "Dial *135#" / "Call 0800 428 428" buttons; alert queued; Witness keeps recording and retries uploads. |
| Express/Standard offline | Request queued in local storage, sent automatically on reconnect. |

## 10. Accessibility & language

* Target WCAG 2.2 AA: labelled controls, visible focus, contrast ≥ 4.5:1, text to 200%, no gesture-only actions.
* **Easy mode**: only Emergency, My File and Fast Dial, extra-large.
* **Read-aloud** via Web Speech API in the chosen language where the device has a voice.
* Deaf / hard-of-hearing: every call option has a text alternative (SMS 31531, "ask my caseworker to message me").
* Languages: English, isiZulu, isiXhosa, Sesotho, Afrikaans (UI + USSD). **All non-English strings need native-speaker review before launch.**

## 11. Deployment

```
MVP / hackathon:   laptop ── python3 server.py ── ngrok ── Africa's Talking sandbox
Pilot:             1 small VM (or container) + SQLite on encrypted disk + TLS (Caddy)
Scale:             Postgres, object storage for evidence, separate evidence-custodian service,
                   operator USSD integration, HSM-held vault key
```

## 12. Key decisions (ADR summary)

1. **Standard library only** — anyone on the team can run it; no dependency breakage on demo day.
2. **PWA, not native** — no app-store delay; installable; offline. Native Android later for better background recording.
3. **Stateless USSD** — robust to restarts and gateway retries.
4. **Request refs ≠ File numbers** — prevents shelter-side data being linked to a person.
5. **Client-side evidence encryption** — the server operator can't read evidence; a breach leaks ciphertext only.
6. **Hash-chained File events** — tamper evidence without a blockchain.
7. **Link existing toll-free lines** — staffed 24/7 lines already exist; building our own is roadmap.

## 13. Roadmap

Operator USSD partnership (inside `*135#`) · reverse-billed USSD (works with R0 airtime) · network-based location with consent · Khusela 24/7 line · native Android · survivor-held keys (full E2E) · SASL video support · all 12 official languages · in-person help points · GBV Command Centre integration · masked calling · POPIA review, retention rules · legal review of Witness evidence (RICA, admissibility).
