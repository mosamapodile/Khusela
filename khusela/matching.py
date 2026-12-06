"""Express / Standard shelter matching, bed holds, arrival codes and the background worker."""
import json
import threading
import time
from datetime import datetime, timedelta

from . import config
from .db import DB, SAST, local_hhmm, now, now_iso, parse_iso
from .files import add_event
from .http import HTTPError
from .security import random_code

ACTIVE = ("booked", "searching", "pending_ngo", "approved", "confirmed", "needs_placement")


def active_request(db, file_no):
    q = "SELECT * FROM requests WHERE file_no=? AND status IN (%s) ORDER BY id DESC LIMIT 1" % ",".join("?" * len(ACTIVE))
    return db.one(q, (file_no, *ACTIVE))


def parse_leave_date(value):
    """Accepts YYYY-MM-DD (app) or DDMM (USSD). Returns aware datetime at 08:00 SAST, or None."""
    value = (value or "").strip()
    try:
        if len(value) == 4 and value.isdigit():
            today = datetime.now(SAST)
            d = datetime(today.year, int(value[2:]), int(value[:2]), 8, 0, tzinfo=SAST)
            if d.date() < today.date():
                d = d.replace(year=today.year + 1)
        else:
            y, m, dd = (int(x) for x in value.split("-"))
            d = datetime(y, m, dd, 8, 0, tzinfo=SAST)
    except (ValueError, TypeError):
        return None
    if d < datetime.now(SAST) - timedelta(days=1) or d > datetime.now(SAST) + timedelta(days=180):
        return None
    return d


def create_request(db, user, mode, dependents, leave_date=None, channel="app"):
    if mode not in ("express", "standard"):
        raise HTTPError(400, "Unknown request type")
    try:
        dependents = int(dependents)
    except (TypeError, ValueError):
        raise HTTPError(400, "Number of dependents must be 0–9")
    if not 0 <= dependents <= 9:
        raise HTTPError(400, "Number of dependents must be 0–9")
    if active_request(db, user["file_no"]):
        raise HTTPError(409, "You already have an active request. Check My File.", "active_request")
    leave_iso = None
    status = "searching"
    if mode == "standard":
        d = parse_leave_date(leave_date)
        if not d:
            raise HTTPError(400, "Please give a valid leave date", "bad_date")
        leave_iso = d.isoformat()
        if d - now() > timedelta(hours=config.STANDARD_SEARCH_WINDOW_HOURS):
            status = "booked"
    ref = "REQ-" + random_code(4)
    ts = now_iso()
    rid = db.insert("INSERT INTO requests(ref, file_no, mode, dependents, people, area, leave_date, status, channel, "
                    "search_started_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                    (ref, user["file_no"], mode, dependents, dependents + 1, user["area"], leave_iso, status,
                     channel, ts if status == "searching" else None, ts, ts))
    db.execute("UPDATE files SET dependents=? WHERE file_no=?", (dependents, user["file_no"]))
    label = "Express" if mode == "express" else "Standard"
    summary = f"{label} shelter request: you + {dependents} dependent(s)"
    if leave_iso:
        summary += f", leaving {parse_iso(leave_iso).astimezone(SAST).strftime('%d %b')}"
    add_event(db, user["file_no"], "REQUEST_" + mode.upper(), summary, {"ref": ref, "channel": channel}, "survivor")
    run_matching(db)  # try immediately so a demo doesn't wait for the worker
    return rid


def _candidates(db, req):
    declined = json.loads(req["declined_ngo_ids"] or "[]")
    fresh_cutoff = (now() - timedelta(hours=24)).isoformat()
    rows_ = db.all(
        "SELECT * FROM ngos WHERE kind='shelter' AND beds_free >= ? AND (? = 0 OR accepts_children = 1) "
        "ORDER BY (area = ?) DESC, (updated_at >= ?) DESC, updated_at DESC",
        (req["people"], req["dependents"], req["area"] or "", fresh_cutoff))
    return [r for r in rows_ if r["id"] not in declined]


def run_matching(db):
    t = now()
    # Standard bookings enter the search window.
    for r in db.all("SELECT * FROM requests WHERE status='booked'"):
        if parse_iso(r["leave_date"]) - t <= timedelta(hours=config.STANDARD_SEARCH_WINDOW_HOURS):
            db.execute("UPDATE requests SET status='searching', search_started_at=?, updated_at=? WHERE id=?",
                       (now_iso(), now_iso(), r["id"]))
            add_event(db, r["file_no"], "SEARCH_STARTED", "Search started for your leave date", {"ref": r["ref"]})
    # Searching → offer to a shelter.
    for r in db.all("SELECT * FROM requests WHERE status='searching'"):
        cands = _candidates(db, r)
        if cands:
            db.execute("UPDATE requests SET status='pending_ngo', ngo_id=?, updated_at=? WHERE id=?",
                       (cands[0]["id"], now_iso(), r["id"]))
            add_event(db, r["file_no"], "MATCH_FOUND", "A place was found; waiting for the shelter to confirm",
                      {"ref": r["ref"]})
        elif t - parse_iso(r["search_started_at"] or r["created_at"]) > timedelta(minutes=config.NEEDS_PLACEMENT_MINUTES):
            db.execute("UPDATE requests SET status='needs_placement', updated_at=? WHERE id=?", (now_iso(), r["id"]))
            add_event(db, r["file_no"], "NEEDS_PLACEMENT", "No automatic match yet; a caseworker is arranging a place",
                      {"ref": r["ref"]})
    # Holds that ran out → give beds back and search again.
    for r in db.all("SELECT * FROM requests WHERE status IN ('approved','confirmed') AND hold_until < ?", (now_iso(),)):
        declined = json.loads(r["declined_ngo_ids"] or "[]") + [r["ngo_id"]]
        db.execute("UPDATE ngos SET beds_free = beds_free + ?, updated_at=? WHERE id=?",
                   (r["people"], now_iso(), r["ngo_id"]))
        db.execute("UPDATE requests SET status='searching', ngo_id=NULL, hold_until=NULL, arrival_code=NULL, "
                   "declined_ngo_ids=?, search_started_at=?, updated_at=? WHERE id=?",
                   (json.dumps(declined), now_iso(), now_iso(), r["id"]))
        add_event(db, r["file_no"], "HOLD_EXPIRED", "The held place expired; searching again", {"ref": r["ref"]})
    # Witness sessions that went quiet (phone switched off / taken) are sealed.
    cutoff = (t - timedelta(seconds=config.WITNESS_SEAL_AFTER_SECONDS)).isoformat()
    for w in db.all("SELECT * FROM witness_sessions WHERE status='recording' AND COALESCE(last_chunk_at, started_at) < ?",
                    (cutoff,)):
        from .witness import seal  # local import avoids a cycle
        seal(db, w["id"], reason="connection lost")


def accept(db, staff, request_id, hours):
    r = db.one("SELECT * FROM requests WHERE id=?", (request_id,))
    if not r or r["ngo_id"] != staff["ngo_id"] or r["status"] != "pending_ngo":
        raise HTTPError(404, "Request not available")
    hours = max(1, min(int(hours or config.DEFAULT_HOLD_HOURS), 24))
    ngo = db.one("SELECT * FROM ngos WHERE id=?", (staff["ngo_id"],))
    if ngo["beds_free"] < r["people"]:
        raise HTTPError(409, f"Not enough free beds ({ngo['beds_free']}) for {r['people']} people")
    hold_until = (now() + timedelta(hours=hours)).isoformat()
    code = random_code(4)
    db.execute("UPDATE ngos SET beds_free = beds_free - ?, updated_at=? WHERE id=?", (r["people"], now_iso(), ngo["id"]))
    db.execute("UPDATE requests SET status='approved', hold_until=?, arrival_code=?, updated_at=? WHERE id=?",
               (hold_until, code, now_iso(), r["id"]))
    add_event(db, r["file_no"], "PLACE_APPROVED",
              f"Approved: {ngo['name']}, {ngo['area']}. {r['people']} bed(s) held until {local_hhmm(hold_until)}",
              {"ref": r["ref"]}, f"shelter:{ngo['name']}")


def decline(db, staff, request_id):
    r = db.one("SELECT * FROM requests WHERE id=?", (request_id,))
    if not r or r["ngo_id"] != staff["ngo_id"] or r["status"] != "pending_ngo":
        raise HTTPError(404, "Request not available")
    declined = json.loads(r["declined_ngo_ids"] or "[]") + [staff["ngo_id"]]
    db.execute("UPDATE requests SET status='searching', ngo_id=NULL, declined_ngo_ids=?, updated_at=? WHERE id=?",
               (json.dumps(declined), now_iso(), r["id"]))
    run_matching(db)


def confirm_going(db, file_no):
    r = db.one("SELECT * FROM requests WHERE file_no=? AND status='approved' ORDER BY id DESC LIMIT 1", (file_no,))
    if not r:
        raise HTTPError(404, "Nothing to confirm")
    db.execute("UPDATE requests SET status='confirmed', updated_at=? WHERE id=?", (now_iso(), r["id"]))
    add_event(db, file_no, "ON_THE_WAY", "Survivor confirmed she is on her way", {"ref": r["ref"]}, "survivor")


def check_in(db, staff, code):
    code = (code or "").strip().upper()
    r = db.one("SELECT * FROM requests WHERE arrival_code=? AND ngo_id=? AND status IN ('approved','confirmed')",
               (code, staff["ngo_id"]))
    if not r:
        raise HTTPError(404, "Arrival code not recognised for your shelter")
    db.execute("UPDATE requests SET status='arrived', arrival_code=NULL, updated_at=? WHERE id=?", (now_iso(), r["id"]))
    cw = db.one("SELECT id FROM staff WHERE role='caseworker' AND ngo_id=? ORDER BY id LIMIT 1", (staff["ngo_id"],))
    db.execute("UPDATE files SET lead_ngo_id=?, lead_caseworker_id=?, next_step=? WHERE file_no=?",
               (staff["ngo_id"], cw["id"] if cw else None, "Meet your caseworker for intake", r["file_no"]))
    ngo = db.one("SELECT name FROM ngos WHERE id=?", (staff["ngo_id"],))
    add_event(db, r["file_no"], "ARRIVED", f"Arrived safely at {ngo['name']} with {r['dependents']} dependent(s)",
              {"ref": r["ref"]}, f"shelter:{ngo['name']}")
    return {"ref": r["ref"], "people": r["people"]}


def fast_forward_standard(db):
    n = 0
    for r in db.all("SELECT * FROM requests WHERE status='booked'"):
        db.execute("UPDATE requests SET leave_date=? WHERE id=?", ((now() + timedelta(hours=2)).isoformat(), r["id"]))
        n += 1
    run_matching(db)
    return n


def start_worker():
    def loop():
        while True:
            time.sleep(config.WORKER_INTERVAL_SECONDS)
            try:
                with DB() as db:
                    run_matching(db)
            except Exception as exc:  # keep the worker alive
                print(f"[worker] error: {exc}")
    threading.Thread(target=loop, daemon=True, name="khusela-worker").start()
