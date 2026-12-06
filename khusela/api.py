"""Survivor app API (/api/*). JSON in, JSON out. Bearer-token auth."""
import json

from . import config, files, matching, witness
from .db import DB, get_setting, now, parse_iso, rows
from .http import HTTPError, Response
from .security import (clear_failures, create_session, is_locked, normalise_phone, record_failure,
                       session_subject, valid_pin_format, verify_pin)


def _user(db, req):
    uid = session_subject(db, req.bearer(), "user")
    if not uid:
        raise HTTPError(401, "Please unlock Khusela again.", "auth")
    user = db.one("SELECT * FROM users WHERE id=?", (uid,))
    if not user:
        raise HTTPError(401, "Please unlock Khusela again.", "auth")
    return user


def _profile(user):
    return {"phone": user["phone"], "language": user["language"], "area": user["area"],
            "trusted_contact": user["trusted_contact"], "file_no": user["file_no"]}


def register_routes(r):

    @r.route("GET", "/api/config")
    def cfg(req):
        with DB() as db:
            vault = get_setting(db, "vault_public_jwk")
        return {"build": config.BUILD, "ussd_code": config.USSD_SERVICE_LABEL, "areas": config.AREAS, "languages": config.LANGUAGES,
                "vault_ready": bool(vault)}

    @r.route("GET", "/api/resources")
    def resources(req):
        with DB() as db:
            res = rows(db.all("SELECT id, name, kind, area, phone, sms, hours, note FROM resources ORDER BY area='National' DESC, name"))
        return {"resources": res}

    @r.route("GET", "/api/availability")
    def availability(req):
        """Anonymous shelter capacity per area. Shelter names/addresses are never public."""
        out = {}
        with DB() as db:
            for n in db.all("SELECT area, beds_free, accepts_children, updated_at FROM ngos WHERE kind='shelter'"):
                a = out.setdefault(n["area"], {"area": n["area"], "shelters": 0, "with_space": 0,
                                               "beds_free": 0, "family_ok": 0, "latest_update": None})
                a["shelters"] += 1
                if n["beds_free"] > 0:
                    a["with_space"] += 1
                    a["beds_free"] += n["beds_free"]
                    if n["accepts_children"]:
                        a["family_ok"] += 1
                if not a["latest_update"] or n["updated_at"] > a["latest_update"]:
                    a["latest_update"] = n["updated_at"]
        for a in out.values():
            age = now() - parse_iso(a["latest_update"])
            a["minutes_since_update"] = int(age.total_seconds() // 60)
        return {"areas": sorted(out.values(), key=lambda x: x["area"])}

    # ------------------------------------------------------------ auth
    @r.route("POST", "/api/auth/register")
    def register(req):
        b = req.json
        phone = normalise_phone(b.get("phone"))
        pin = str(b.get("pin") or "")
        language = b.get("language") if b.get("language") in config.LANGUAGES else "en"
        area = b.get("area") if b.get("area") in config.AREAS else "Other"
        contact = normalise_phone(b.get("trusted_contact")) if b.get("trusted_contact") else None
        if not phone:
            raise HTTPError(400, "Please enter a valid phone number.", "phone")
        if not valid_pin_format(pin):
            raise HTTPError(400, "PIN must be exactly 5 numbers.", "pin")
        with DB() as db:
            user_id, file_no = files.create_user(db, phone, pin, language, area, contact, "app")
            token = create_session(db, "user", user_id)
            user = db.one("SELECT * FROM users WHERE id=?", (user_id,))
        return {"token": token, "profile": _profile(user)}

    @r.route("POST", "/api/auth/login")
    def login(req):
        b = req.json
        phone = normalise_phone(b.get("phone"))
        pin = str(b.get("pin") or "")
        if not phone:
            raise HTTPError(400, "Please enter a valid phone number.", "phone")
        key = "phone:" + phone
        with DB() as db:
            if is_locked(db, key):
                raise HTTPError(429, "Too many tries. Please wait 15 minutes.", "locked")
            user = db.one("SELECT * FROM users WHERE phone=?", (phone,))
            if not user or not verify_pin(pin, user["pin_hash"], user["pin_salt"]):
                record_failure(db, key)
                raise HTTPError(401, "Phone number or PIN is not right.", "bad_login")
            clear_failures(db, key)
            token = create_session(db, "user", user["id"])
        return {"token": token, "profile": _profile(user)}

    @r.route("POST", "/api/auth/logout")
    def logout(req):
        with DB() as db:
            db.execute("DELETE FROM sessions WHERE token=?", (req.bearer() or "",))
        return {"ok": True}

    @r.route("GET", "/api/me")
    def me(req):
        with DB() as db:
            return {"profile": _profile(_user(db, req))}

    @r.route("POST", "/api/settings")
    def settings(req):
        b = req.json
        with DB() as db:
            user = _user(db, req)
            language = b.get("language", user["language"])
            area = b.get("area", user["area"])
            contact = b.get("trusted_contact", user["trusted_contact"])
            if language not in config.LANGUAGES:
                raise HTTPError(400, "Unknown language")
            if area not in config.AREAS:
                raise HTTPError(400, "Unknown area")
            contact = normalise_phone(contact) if contact else None
            db.execute("UPDATE users SET language=?, area=?, trusted_contact=? WHERE id=?",
                       (language, area, contact, user["id"]))
            user = db.one("SELECT * FROM users WHERE id=?", (user["id"],))
        return {"profile": _profile(user)}

    @r.route("POST", "/api/pin")
    def change_pin(req):
        b = req.json
        from .security import hash_pin
        with DB() as db:
            user = _user(db, req)
            if not verify_pin(str(b.get("old_pin") or ""), user["pin_hash"], user["pin_salt"]):
                raise HTTPError(401, "Current PIN is not right.", "bad_pin")
            new = str(b.get("new_pin") or "")
            if not valid_pin_format(new):
                raise HTTPError(400, "PIN must be exactly 5 numbers.", "pin")
            h, s = hash_pin(new)
            db.execute("UPDATE users SET pin_hash=?, pin_salt=? WHERE id=?", (h, s, user["id"]))
            files.add_event(db, user["file_no"], "PIN_CHANGED", "PIN changed", {}, "survivor")
        return {"ok": True}

    # ------------------------------------------------------------ mini-apps
    @r.route("POST", "/api/emergency")
    def emergency(req):
        b = req.json

        def num(v):
            try:
                return float(v) if v is not None else None
            except (TypeError, ValueError):
                return None
        with DB() as db:
            user = _user(db, req)
            eid = files.raise_emergency(db, user["file_no"], user["phone"], user["area"],
                                        "app-offline-queue" if b.get("queued") else "app",
                                        num(b.get("lat")), num(b.get("lng")), num(b.get("accuracy")),
                                        user["trusted_contact"])
        return {"emergency_id": eid}

    @r.route("POST", "/api/requests")
    def new_request(req):
        b = req.json
        with DB() as db:
            user = _user(db, req)
            rid = matching.create_request(db, user, b.get("mode"), b.get("dependents"), b.get("leave_date"),
                                          "app")
        return {"request_id": rid}

    @r.route("POST", "/api/requests/confirm")
    def confirm(req):
        with DB() as db:
            user = _user(db, req)
            matching.confirm_going(db, user["file_no"])
        return {"ok": True}

    @r.route("GET", "/api/file")
    def my_file(req):
        with DB() as db:
            user = _user(db, req)
            return files.survivor_file_view(db, user)

    @r.route("POST", "/api/file/action")
    def file_action(req):
        b = req.json
        with DB() as db:
            user = _user(db, req)
            files.survivor_action(db, user["file_no"], b.get("action"), b.get("value"), "app")
        return {"ok": True}

    @r.route("POST", "/api/share-codes")
    def share_code(req):
        with DB() as db:
            user = _user(db, req)
            code = files.create_share_code(db, user["file_no"], req.json.get("label"))
        return {"code": code}

    @r.route("POST", "/api/share-codes/<code>/revoke")
    def revoke(req, code):
        with DB() as db:
            user = _user(db, req)
            files.revoke_share_code(db, user["file_no"], code)
        return {"ok": True}

    @r.route("POST", "/api/access-requests/<rid>")
    def decide(req, rid):
        with DB() as db:
            user = _user(db, req)
            files.decide_access(db, user["file_no"], int(rid), bool(req.json.get("allow")), "app")
        return {"ok": True}

    @r.route("POST", "/demo/start")
    def demo_start(req):
        """Presentation helper: Thandi, mid-journey, ready to show. Safe to call repeatedly."""
        from .security import hash_pin
        phone, pin = "+27820000001", "12345"
        with DB() as db:
            user = db.one("SELECT * FROM users WHERE phone=?", (phone,))
            if not user or not user["pin_hash"]:
                if user:
                    h_, s_ = hash_pin(pin)
                    db.execute("UPDATE users SET pin_hash=?, pin_salt=? WHERE id=?", (h_, s_, user["id"]))
                else:
                    files.create_user(db, phone, pin, "en", "Soweto", "+27827770000", "app")
                user = db.one("SELECT * FROM users WHERE phone=?", (phone,))
            fno = user["file_no"]
            if not db.one("SELECT 1 FROM requests WHERE file_no=?", (fno,)):
                files.raise_emergency(db, fno, phone, "Soweto", "ussd", trusted_contact=user["trusted_contact"])
                matching.create_request(db, user, "express", 2, channel="ussd")
                r = db.one("SELECT * FROM requests WHERE file_no=? ORDER BY id DESC", (fno,))
                ngo_id = r["ngo_id"] or 1
                staff = db.one("SELECT * FROM staff WHERE role='shelter' AND ngo_id=?", (ngo_id,)) or db.one("SELECT * FROM staff WHERE username='ikhaya'")
                if r["status"] == "pending_ngo":
                    matching.accept(db, staff, r["id"], 3)
                    matching.confirm_going(db, fno)
                    code = db.one("SELECT arrival_code FROM requests WHERE id=?", (r["id"],))["arrival_code"]
                    matching.check_in(db, staff, code)
                f = db.one("SELECT * FROM files WHERE file_no=?", (fno,))
                cw = db.one("SELECT * FROM staff WHERE role='caseworker' AND ngo_id=?", (f["lead_ngo_id"],)) or db.one("SELECT * FROM staff WHERE username='caseworker'")
                import hashlib
                text = "I left home with my two children after years of abuse. This statement was recorded once at intake."
                db.insert("INSERT INTO statements(file_no, version, text, language, recorded_by, sha256, created_at) VALUES (?,?,?,?,?,?,?)",
                          (fno, 1, text, "en", cw["id"], hashlib.sha256(text.encode()).hexdigest(), now().isoformat()))
                files.add_event(db, fno, "STATEMENT_RECORDED", "Statement recorded (version 1)", {}, f"staff:{cw['username']}")
                db.insert("INSERT INTO state_contacts(file_no, type, place, recorded_by, created_at) VALUES (?,?,?,?,?)",
                          (fno, "turned_away", "Moroka SAPS", cw["name"], now().isoformat()))
                files.add_event(db, fno, "STATE_TURNED_AWAY", "Turned away by police at Moroka SAPS", {}, f"staff:{cw['username']}")
                db.execute("UPDATE files SET next_step=? WHERE file_no=?", ("Protection order, Protea Court, Tuesday 10:00", fno))
            token = create_session(db, "user", user["id"])
        return {"token": token, "pin": pin, "profile": _profile(user)}

    @r.route("GET", "/api/id/qr")
    def id_qr(req):
        from . import qr
        with DB() as db:
            user = _user(db, req)
        host = req.headers.get("X-Forwarded-Host") or req.headers.get("Host") or f"localhost:{config.PORT}"
        scheme = req.headers.get("X-Forwarded-Proto") or ("https" if "ngrok" in host else "http")
        url = f"{scheme}://{host}/dashboard/?verify={user['file_no']}"
        return Response(qr.svg(url), content_type="image/svg+xml; charset=utf-8", headers={"Cache-Control": "no-store"})

    # ------------------------------------------------------------ Witness (Ufakazi)
    @r.route("GET", "/api/vault/public-key")
    def vault_key(req):
        with DB() as db:
            jwk = get_setting(db, "vault_public_jwk")
        if not jwk:
            raise HTTPError(503, "Evidence vault not set up")
        return {"jwk": json.loads(jwk)}

    @r.route("POST", "/api/witness/start")
    def w_start(req):
        b = req.json
        with DB() as db:
            user = _user(db, req)
            eid = b.get("emergency_id")
            sid = witness.start(db, user, b.get("kind", "audio"), b.get("mime"), b.get("wrapped_key"),
                                int(eid) if eid else None)
        return {"session_id": sid}

    @r.route("POST", "/api/witness/<sid>/chunk")
    def w_chunk(req, sid):
        b = req.json
        with DB() as db:
            user = _user(db, req)
            digest = witness.add_chunk(db, user, sid, b.get("idx"), b.get("iv"), b.get("data"), b.get("sha256"))
        return {"sha256": digest}

    @r.route("POST", "/api/witness/<sid>/stop")
    def w_stop(req, sid):
        with DB() as db:
            user = _user(db, req)
            seal_hash = witness.stop(db, user, sid)
        return {"seal_hash": seal_hash}
