"""The File: a survivor's case record that follows her forward.

Every change is an event in a per-File SHA-256 hash chain, so tampering is detectable.
"""
import hashlib
import json
import secrets
from datetime import timedelta

from . import config, notify
from .db import local_date, local_hhmm, now, now_iso, parse_iso, rows
from .http import HTTPError
from .security import hash_pin, random_code

GENESIS = "0" * 64

SCOPES = {
    "placement": "Shelter placement status",
    "statement": "Your statement",
    "evidence": "Witness recordings",
    "legal": "Police & court record",
}

STATE_CONTACT_TYPES = {
    "police_visit": "Police station visit",
    "case_opened": "Case opened",
    "turned_away": "Turned away by police",
    "protection_order_applied": "Protection order applied for",
    "protection_order_granted": "Protection order granted",
    "protection_order_served": "Protection order served",
    "court_date": "Court date",
    "other": "Other",
}


# ---------------------------------------------------------------- hash chain
def _hash(prev_hash, file_no, type_, summary, detail, created_at):
    payload = "|".join([prev_hash, file_no, type_, summary, detail, created_at])
    return hashlib.sha256(payload.encode()).hexdigest()


def add_event(db, file_no, type_, summary, detail=None, actor="system"):
    detail_json = json.dumps(detail or {}, sort_keys=True, default=str)
    last = db.one("SELECT hash FROM events WHERE file_no=? ORDER BY id DESC LIMIT 1", (file_no,))
    prev_hash = last["hash"] if last else GENESIS
    created_at = now_iso()
    h = _hash(prev_hash, file_no, type_, summary, detail_json, created_at)
    db.insert("INSERT INTO events(file_no, type, summary, detail, actor, created_at, prev_hash, hash) "
              "VALUES (?,?,?,?,?,?,?,?)", (file_no, type_, summary, detail_json, actor, created_at, prev_hash, h))
    return h


def verify_chain(db, file_no):
    prev = GENESIS
    events = db.all("SELECT * FROM events WHERE file_no=? ORDER BY id", (file_no,))
    for e in events:
        expected = _hash(prev, e["file_no"], e["type"], e["summary"], e["detail"], e["created_at"])
        if e["prev_hash"] != prev or e["hash"] != expected:
            return {"valid": False, "broken_at": e["id"], "events": len(events)}
        prev = e["hash"]
    return {"valid": True, "events": len(events), "head": prev}


# ---------------------------------------------------------------- users & files
# ---------------------------------------------------------------- Universal Survivor ID
# Format KH-NNNN-C: no personal data inside, easy to read aloud and type on a keypad.
# C is a Luhn check digit, so one wrong digit on USSD or over the phone is caught.
def luhn_digit(digits):
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2 == 0:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return str((10 - total % 10) % 10)


def parse_id(raw):
    """Returns (canonical_id, problem). problem is None, 'format' or 'typo'."""
    cleaned = "".join(ch for ch in str(raw or "").upper() if ch.isalnum())
    if cleaned.startswith("KH"):
        cleaned = cleaned[2:]
    if not cleaned.isdigit() or not 5 <= len(cleaned) <= 9:
        return None, "format"
    body, check = cleaned[:-1], cleaned[-1]
    if luhn_digit(body) != check:
        return None, "typo"
    return f"KH-{body}-{check}", None


def new_file_no(db):
    for digits in (4, 4, 4, 5, 6, 7):
        body = f"{secrets.randbelow(10 ** digits):0{digits}d}"
        candidate = f"KH-{body}-{luhn_digit(body)}"
        if not db.one("SELECT 1 FROM files WHERE file_no=?", (candidate,)):
            return candidate
    raise RuntimeError("Could not allocate a Survivor ID")


def verify_id(db, staff, raw):
    """What a police officer, clinic or court may see: that the ID is real, and who to call. Nothing else."""
    file_no, problem = parse_id(raw)
    if problem == "typo":
        return {"valid": False, "reason": "typo", "message": "One of the digits is wrong (the check digit does not match). Ask her to read it again."}
    if problem:
        return {"valid": False, "reason": "format", "message": "That is not a Khusela ID. IDs look like KH-4821-7."}
    f = db.one("SELECT * FROM files WHERE file_no=?", (file_no,))
    if not f:
        return {"valid": False, "reason": "unknown", "message": "No Khusela File has this ID."}
    who = f"{staff['name']} — {staff['org_name']}"
    log_access(db, file_no, who, "verified ID")
    add_event(db, file_no, "ID_VERIFIED", f"Your ID was checked by {staff['name']}, {staff['org_name']}", {}, f"staff:{staff['username']}")
    ngo = db.one("SELECT name, phone FROM ngos WHERE id=?", (f["lead_ngo_id"],)) if f["lead_ngo_id"] else None
    cw = db.one("SELECT name FROM staff WHERE id=?", (f["lead_caseworker_id"],)) if f["lead_caseworker_id"] else None
    return {"valid": True, "id": file_no, "status": f["status"], "since": f["created_at"],
            "managed_by": ngo["name"] if ngo else "Khusela Response Desk",
            "contact_phone": ngo["phone"] if ngo else None,
            "caseworker": cw["name"] if cw else None,
            "note": "This confirms a Khusela File exists. To see anything more, ask her for a share code; she decides."}


def move_id(db, staff, raw, new_phone, confirmed, reason):
    """Lost phone or new number: a caseworker confirms who she is, then moves her ID. Old phone loses access."""
    file_no, problem = parse_id(raw)
    if problem:
        raise HTTPError(400, "Check the ID: " + ("a digit is wrong." if problem == "typo" else "it should look like KH-4821-7."))
    if not confirmed:
        raise HTTPError(400, "Confirm you have checked who she is, in person or with her caseworker.")
    if not new_phone:
        raise HTTPError(400, "Enter her new phone number.")
    f = db.one("SELECT * FROM files WHERE file_no=?", (file_no,))
    if not f:
        raise HTTPError(404, "No Khusela File has this ID.")
    if db.one("SELECT 1 FROM users WHERE phone=?", (new_phone,)):
        raise HTTPError(409, "That number is already linked to a Khusela ID.")
    user = db.one("SELECT * FROM users WHERE id=?", (f["user_id"],))
    db.execute("UPDATE users SET phone=?, pin_hash=NULL, pin_salt=NULL WHERE id=?", (new_phone, user["id"]))
    db.execute("DELETE FROM sessions WHERE kind='user' AND subject_id=?", (user["id"],))
    db.execute("DELETE FROM login_attempts WHERE key=?", ("phone:" + user["phone"],))
    who = f"{staff['name']}, {staff['org_name']}"
    log_access(db, file_no, f"{staff['name']} — {staff['org_name']}", "moved ID to a new number")
    add_event(db, file_no, "ID_MOVED", f"Your ID moved to a new number by {who}. Old phone signed out.",
              {"reason": (reason or "")[:200]}, f"staff:{staff['username']}")
    return {"id": file_no, "activation_code": config.ACTIVATION_CODE}


def create_user(db, phone, pin, language, area, trusted_contact, via):
    existing = db.one("SELECT * FROM users WHERE phone=?", (phone,))
    if existing and existing["pin_hash"]:
        raise HTTPError(409, "This phone number is already registered.", "already_registered")
    pin_hash, salt = hash_pin(pin)
    if existing:  # pre-registered by a caseworker (assisted route) – complete it
        db.execute("UPDATE users SET pin_hash=?, pin_salt=?, language=?, area=COALESCE(?, area), "
                   "trusted_contact=? WHERE id=?",
                   (pin_hash, salt, language, area, trusted_contact, existing["id"]))
        file_no = existing["file_no"]
        add_event(db, file_no, "REGISTERED", "Sign-up completed", {"channel": via}, "survivor")
        return existing["id"], file_no
    file_no = new_file_no(db)
    user_id = db.insert("INSERT INTO users(phone, pin_hash, pin_salt, language, area, trusted_contact, file_no, "
                        "created_via, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
                        (phone, pin_hash, salt, language, area, trusted_contact, file_no, via, now_iso()))
    db.execute("INSERT INTO files(file_no, user_id, created_at) VALUES (?,?,?)", (file_no, user_id, now_iso()))
    add_event(db, file_no, "FILE_OPENED", "File opened", {"channel": via, "area": area}, "survivor")
    return user_id, file_no


def preregister(db, phone, area, staff_label):
    """Assisted route: a caseworker/desk adds the phone; the survivor sets her own PIN later."""
    existing = db.one("SELECT * FROM users WHERE phone=?", (phone,))
    if existing:
        raise HTTPError(409, "This phone number is already registered.", "already_registered")
    file_no = new_file_no(db)
    user_id = db.insert("INSERT INTO users(phone, language, area, file_no, created_via, created_at) "
                        "VALUES (?,?,?,?,?,?)", (phone, "en", area, file_no, "assisted", now_iso()))
    db.execute("INSERT INTO files(file_no, user_id, created_at) VALUES (?,?,?)", (file_no, user_id, now_iso()))
    add_event(db, file_no, "FILE_OPENED", "File opened by assisted registration", {"area": area}, staff_label)
    return file_no


def get_file(db, file_no):
    f = db.one("SELECT * FROM files WHERE file_no=?", (file_no,))
    if not f:
        raise HTTPError(404, "File not found")
    return f


# ---------------------------------------------------------------- emergency
def raise_emergency(db, file_no, phone, area, channel, lat=None, lng=None, accuracy=None, trusted_contact=None):
    eid = db.insert("INSERT INTO emergencies(file_no, phone, area, lat, lng, accuracy, channel, created_at) "
                    "VALUES (?,?,?,?,?,?,?,?)", (file_no, phone, area, lat, lng, accuracy, channel, now_iso()))
    if lat is not None and lng is not None:
        where = f"https://maps.google.com/?q={lat:.5f},{lng:.5f}"
    else:
        where = f"area {area or 'unknown'}"
    ref = file_no or "no File"
    notify.queue_sms(db, config.RESPONDER_DESK_NUMBER,
                     f"KHUSELA URGENT: {ref} needs help now. Phone {phone}. Location: {where}. "
                     f"Contact SAPS 10111 / EMS 10177. GBVCC 0800 428 428.", "emergency_desk")
    if trusted_contact:
        notify.queue_sms(db, trusted_contact,
                         f"Khusela alert: {phone}, who trusts you, may be in danger ({where}). "
                         f"Call carefully or call SAPS 10111. Ref {ref}.", "emergency_contact")
    if file_no:
        add_event(db, file_no, "EMERGENCY", "Emergency alert raised",
                  {"channel": channel, "location": "gps" if lat is not None else "area", "emergency_id": eid},
                  "survivor")
    return eid


# ---------------------------------------------------------------- survivor actions
def survivor_action(db, file_no, action, value=None, channel="app"):
    if action == "turned_away":
        db.insert("INSERT INTO state_contacts(file_no, type, notes, recorded_by, created_at) VALUES (?,?,?,?,?)",
                  (file_no, "turned_away", f"Reported by survivor via {channel}", "survivor", now_iso()))
        add_event(db, file_no, "TURNED_AWAY", "Survivor reported being turned away by police",
                  {"channel": channel}, "survivor")
    elif action == "case_number":
        value = (value or "").strip()[:40]
        if not value:
            raise HTTPError(400, "Case number is required")
        db.insert("INSERT INTO state_contacts(file_no, type, reference, recorded_by, created_at) VALUES (?,?,?,?,?)",
                  (file_no, "case_opened", value, "survivor", now_iso()))
        add_event(db, file_no, "CASE_NUMBER", f"Case number added: {value}", {"channel": channel}, "survivor")
    elif action == "callback":
        db.insert("INSERT INTO callbacks(file_no, channel, created_at) VALUES (?,?,?)", (file_no, channel, now_iso()))
        add_event(db, file_no, "CALLBACK_REQUESTED", "Asked caseworker to call", {"channel": channel}, "survivor")
    else:
        raise HTTPError(400, "Unknown action")


# ---------------------------------------------------------------- share codes & consent
def create_share_code(db, file_no, label):
    label = (label or "Shared code").strip()[:60]
    for _ in range(10):
        code = f"KHS-{random_code(4)}-{random_code(4)}"
        if not db.one("SELECT 1 FROM share_codes WHERE code=?", (code,)):
            break
    db.execute("INSERT INTO share_codes(code, file_no, label, created_at) VALUES (?,?,?,?)",
               (code, file_no, label, now_iso()))
    add_event(db, file_no, "SHARE_CODE_CREATED", f"Share code created: {label}", {"code_tail": code[-4:]}, "survivor")
    return code


def revoke_share_code(db, file_no, code):
    sc = db.one("SELECT * FROM share_codes WHERE code=? AND file_no=?", (code, file_no))
    if not sc:
        raise HTTPError(404, "Share code not found")
    db.execute("UPDATE share_codes SET revoked=1 WHERE code=?", (code,))
    db.execute("UPDATE access_requests SET status='revoked', decided_at=? WHERE share_code=? AND status IN "
               "('pending','approved')", (now_iso(), code))
    add_event(db, file_no, "SHARE_CODE_REVOKED", f"Share code cancelled: {sc['label']}", {}, "survivor")


def request_access(db, staff, code, scopes, reason):
    code = (code or "").strip().upper()
    sc = db.one("SELECT * FROM share_codes WHERE code=?", (code,))
    # Same message for unknown and revoked codes: a code reveals nothing.
    if not sc or sc["revoked"]:
        raise HTTPError(404, "That code is not valid.", "invalid_code")
    scopes = [s for s in (scopes or []) if s in SCOPES]
    if not scopes:
        raise HTTPError(400, "Choose at least one thing to request.")
    rid = db.insert("INSERT INTO access_requests(share_code, file_no, staff_id, org_name, scopes, reason, created_at) "
                    "VALUES (?,?,?,?,?,?,?)",
                    (code, sc["file_no"], staff["id"], staff["org_name"], json.dumps(scopes),
                     (reason or "")[:300], now_iso()))
    add_event(db, sc["file_no"], "ACCESS_REQUESTED", f"{staff['org_name']} asked to see: {', '.join(scopes)}",
              {"request_id": rid}, f"staff:{staff['username']}")
    return rid


def decide_access(db, file_no, request_id, allow, channel="app"):
    ar = db.one("SELECT * FROM access_requests WHERE id=? AND file_no=?", (request_id, file_no))
    if not ar or ar["status"] != "pending":
        raise HTTPError(404, "Request not found")
    status = "approved" if allow else "denied"
    db.execute("UPDATE access_requests SET status=?, decided_at=? WHERE id=?", (status, now_iso(), request_id))
    add_event(db, file_no, "ACCESS_" + status.upper(),
              f"{'Allowed' if allow else 'Refused'} {ar['org_name']}: {', '.join(json.loads(ar['scopes']))}",
              {"request_id": request_id, "channel": channel}, "survivor")


def granted_scopes(db, file_no, staff_id):
    scopes = set()
    for ar in db.all("SELECT scopes FROM access_requests WHERE file_no=? AND staff_id=? AND status='approved'",
                     (file_no, staff_id)):
        scopes.update(json.loads(ar["scopes"]))
    return scopes


# ---------------------------------------------------------------- views
def current_request(db, file_no):
    return db.one("SELECT r.*, n.name AS ngo_name, n.area AS ngo_area FROM requests r "
                  "LEFT JOIN ngos n ON n.id=r.ngo_id WHERE r.file_no=? AND r.status NOT IN ('cancelled') "
                  "ORDER BY r.id DESC LIMIT 1", (file_no,))


def status_line(db, file_no):
    """Short, plain status for USSD (English base; ussd.py localises by key)."""
    r = current_request(db, file_no)
    if not r:
        return ("none", {})
    data = {"ngo": r["ngo_name"], "area": r["ngo_area"], "people": r["people"], "deps": r["dependents"],
            "until": local_hhmm(r["hold_until"]), "code": r["arrival_code"], "date": local_date(r["leave_date"])}
    return (r["status"], data)


def flags(db, file_no):
    out = []
    sc = rows(db.all("SELECT * FROM state_contacts WHERE file_no=? ORDER BY id", (file_no,)))
    t_now = now()
    if any(c["type"] == "turned_away" for c in sc):
        last = [c for c in sc if c["type"] == "turned_away"][-1]
        out.append({"level": "red", "code": "turned_away",
                    "text": f"Turned away by police ({local_date(last['created_at'])}). Follow up with station commander."})
    visits = [c for c in sc if c["type"] in ("police_visit", "turned_away")]
    has_case = any(c["type"] == "case_opened" for c in sc)
    if visits and not has_case and t_now - parse_iso(visits[0]["created_at"]) > timedelta(hours=48):
        out.append({"level": "red", "code": "no_case_number",
                    "text": "Police visit more than 48h ago and still no case number."})
    granted = [c for c in sc if c["type"] == "protection_order_granted"]
    served = any(c["type"] == "protection_order_served" for c in sc)
    if granted and not served and t_now - parse_iso(granted[-1]["created_at"]) > timedelta(days=7):
        out.append({"level": "amber", "code": "order_not_served",
                    "text": "Protection order granted more than 7 days ago but not served."})
    last_event = db.one("SELECT created_at FROM events WHERE file_no=? ORDER BY id DESC LIMIT 1", (file_no,))
    if last_event and t_now - parse_iso(last_event["created_at"]) > timedelta(days=14):
        out.append({"level": "amber", "code": "stale", "text": "No activity on this File for 14 days."})
    if db.one("SELECT 1 FROM callbacks WHERE file_no=? AND status='open'", (file_no,)):
        out.append({"level": "amber", "code": "callback", "text": "Survivor asked to be called back."})
    return out


def survivor_file_view(db, user):
    file_no = user["file_no"]
    f = get_file(db, file_no)
    r = current_request(db, file_no)
    req = None
    if r:
        req = {"id": r["id"], "mode": r["mode"], "status": r["status"], "people": r["people"],
               "dependents": r["dependents"], "leave_date": r["leave_date"], "hold_until": r["hold_until"],
               "arrival_code": r["arrival_code"] if r["status"] in ("approved", "confirmed") else None,
               "ngo_name": r["ngo_name"] if r["status"] in ("approved", "confirmed", "arrived") else None,
               "ngo_area": r["ngo_area"] if r["status"] in ("approved", "confirmed", "arrived") else None}
    caseworker = None
    if f["lead_caseworker_id"]:
        cw = db.one("SELECT name, org_name FROM staff WHERE id=?", (f["lead_caseworker_id"],))
        caseworker = dict(cw) if cw else None
    events = rows(db.all("SELECT id, type, summary, actor, created_at, hash FROM events WHERE file_no=? "
                         "ORDER BY id DESC LIMIT 100", (file_no,)))
    witness = rows(db.all("SELECT id, kind, status, chunk_count, seal_hash, started_at, sealed_at "
                          "FROM witness_sessions WHERE file_no=? ORDER BY started_at DESC", (file_no,)))
    codes = rows(db.all("SELECT code, label, revoked, created_at FROM share_codes WHERE file_no=? "
                        "ORDER BY created_at DESC", (file_no,)))
    access = []
    for ar in db.all("SELECT a.*, s.name AS staff_name FROM access_requests a JOIN staff s ON s.id=a.staff_id "
                     "WHERE a.file_no=? ORDER BY a.id DESC", (file_no,)):
        d = dict(ar)
        d["scopes"] = json.loads(d["scopes"])
        d["code_label"] = (db.one("SELECT label FROM share_codes WHERE code=?", (ar["share_code"],)) or {"label": ""})["label"]
        d.pop("share_code", None)
        access.append(d)
    views = rows(db.all("SELECT who, action, created_at FROM access_log WHERE file_no=? ORDER BY id DESC LIMIT 30",
                        (file_no,)))
    id_checks = [v for v in views if v["action"] in ("verified ID", "moved ID to a new number")]
    statement = db.one("SELECT version, created_at, sha256 FROM statements WHERE file_no=? ORDER BY version DESC LIMIT 1", (file_no,))
    legal = rows(db.all("SELECT type, place, reference, saps508, created_at FROM state_contacts WHERE file_no=? ORDER BY id DESC",
                        (file_no,)))
    return {"journey": journey(db, file_no), "statement": dict(statement) if statement else None, "legal": legal,
            "dependents": f["dependents"], "created_at": f["created_at"],
            "file_no": file_no, "next_step": f["next_step"], "status": f["status"], "request": req,
            "caseworker": caseworker, "events": events, "witness": witness, "share_codes": codes,
            "access_requests": access, "access_log": views, "id_checks": id_checks, "chain": verify_chain(db, file_no)}


def log_access(db, file_no, who, action):
    db.insert("INSERT INTO access_log(file_no, who, action, created_at) VALUES (?,?,?,?)",
              (file_no, who, action, now_iso()))


# ---------------------------------------------------------------- the journey (6 stages)
JOURNEY = ["help", "place", "story", "police", "court", "forward"]


def journey(db, file_no):
    """The survivor's journey, end to end. Each stage: done | active | attention | todo."""
    f = get_file(db, file_no)
    ev = db.all("SELECT type, created_at, detail FROM events WHERE file_no=? ORDER BY id", (file_no,))
    types = [e["type"] for e in ev]
    first = lambda *ts: next((e["created_at"] for e in ev if e["type"] in ts), None)
    sc = rows(db.all("SELECT * FROM state_contacts WHERE file_no=? ORDER BY id", (file_no,)))
    sc_types = [c["type"] for c in sc]
    stmt = db.one("SELECT version, created_at FROM statements WHERE file_no=? ORDER BY version DESC LIMIT 1", (file_no,))
    req = current_request(db, file_no)
    st = {}
    # 1 asked for help
    asked = first("EMERGENCY", "REQUEST_EXPRESS", "REQUEST_STANDARD", "CALLBACK_REQUESTED")
    emergencies = types.count("EMERGENCY")
    st["help"] = {"status": "done" if asked else "active", "date": asked or f["created_at"],
                  "data": {"emergencies": emergencies, "channels": sorted({json.loads(e["detail"]).get("channel", "") for e in ev
                                                                             if e["type"] in ("EMERGENCY", "FILE_OPENED", "REQUEST_EXPRESS", "REQUEST_STANDARD")} - {""})}}
    # 2 a safe place
    if req and req["status"] == "arrived":
        st["place"] = {"status": "done", "date": req["updated_at"], "data": {"ngo": req["ngo_name"], "people": req["people"]}}
    elif req:
        st["place"] = {"status": "attention" if req["status"] == "needs_placement" else "active", "date": req["updated_at"],
                       "data": {"request_status": req["status"], "mode": req["mode"], "people": req["people"]}}
    else:
        st["place"] = {"status": "todo", "date": None, "data": {}}
    # 3 story told once
    if stmt:
        st["story"] = {"status": "done", "date": stmt["created_at"], "data": {"version": stmt["version"]}}
    else:
        st["story"] = {"status": "active" if st["place"]["status"] == "done" else "todo", "date": None, "data": {}}
    # 4 police
    case = next((c for c in reversed(sc) if c["type"] == "case_opened"), None)
    if case:
        st["police"] = {"status": "done", "date": case["created_at"], "data": {"reference": case["reference"]}}
    elif "turned_away" in sc_types:
        st["police"] = {"status": "attention", "date": next(c["created_at"] for c in sc if c["type"] == "turned_away"), "data": {"turned_away": True}}
    elif "police_visit" in sc_types:
        st["police"] = {"status": "active", "date": next(c["created_at"] for c in sc if c["type"] == "police_visit"), "data": {}}
    else:
        st["police"] = {"status": "active" if st["story"]["status"] == "done" else "todo", "date": None, "data": {}}
    # 5 court & protection order
    if "protection_order_served" in sc_types:
        st["court"] = {"status": "done", "date": next(c["created_at"] for c in sc if c["type"] == "protection_order_served"), "data": {}}
    elif any(t in sc_types for t in ("protection_order_applied", "protection_order_granted", "court_date")):
        last = [c for c in sc if c["type"] in ("protection_order_applied", "protection_order_granted", "court_date")][-1]
        st["court"] = {"status": "active", "date": last["created_at"], "data": {"last": last["type"], "place": last["place"]}}
    else:
        st["court"] = {"status": "todo", "date": None, "data": {}}
    # 6 moving forward
    if f["status"] == "closed":
        st["forward"] = {"status": "done", "date": None, "data": {}}
    else:
        st["forward"] = {"status": "active" if st["court"]["status"] == "done" else "todo", "date": None, "data": {}}
    stages = [dict(key=k, **st[k]) for k in JOURNEY]
    done = sum(1 for s in stages if s["status"] == "done")
    current = next((s["key"] for s in stages if s["status"] in ("attention", "active")), JOURNEY[-1])
    return {"stages": stages, "done": done, "total": len(JOURNEY), "current": current}
