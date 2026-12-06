"""Dashboard API (/staff/*) for responders, shelters, caseworkers and partners.

Every read of a File is written to access_log, which the survivor can see.
Shelters only ever see anonymous request references and head-counts.
"""
import hashlib
import html
import json

from . import config, files, matching, witness
from .db import DB, SAST, get_setting, local_hhmm, now, now_iso, parse_iso, rows, set_setting
from .http import HTTPError, Response
from .security import create_session, is_locked, normalise_phone, record_failure, clear_failures, session_subject, \
    verify_pin

ROLES = ("responder", "shelter", "caseworker", "partner", "verifier")


def _staff(db, req, *roles):
    sid = session_subject(db, req.bearer(), "staff")
    if not sid:
        raise HTTPError(401, "Please sign in", "auth")
    s = db.one("SELECT * FROM staff WHERE id=?", (sid,))
    if not s:
        raise HTTPError(401, "Please sign in", "auth")
    if roles and s["role"] not in roles:
        raise HTTPError(403, "Your role cannot do this")
    return s


def _who(s):
    return f"{s['name']} — {s['org_name']}"


def _file_access(db, s, file_no):
    """Returns ('full'|'scoped', scopes) or raises."""
    f = files.get_file(db, file_no)
    if s["role"] == "caseworker" and f["lead_ngo_id"] and f["lead_ngo_id"] == s["ngo_id"]:
        return f, "full", set(files.SCOPES)
    scopes = files.granted_scopes(db, file_no, s["id"])
    if scopes:
        return f, "scoped", scopes
    raise HTTPError(403, "You don't have access to this File")


def _anon_request(r):
    return {"id": r["id"], "ref": r["ref"], "mode": r["mode"], "people": r["people"], "dependents": r["dependents"],
            "status": r["status"], "hold_until": r["hold_until"], "hold_until_local": local_hhmm(r["hold_until"]),
            "leave_date": r["leave_date"], "created_at": r["created_at"], "updated_at": r["updated_at"],
            "channel": r["channel"]}


def register_routes(r):

    @r.route("POST", "/staff/login")
    def login(req):
        b = req.json
        username = (b.get("username") or "").strip().lower()
        key = "staff:" + username
        with DB() as db:
            if is_locked(db, key):
                raise HTTPError(429, "Too many tries. Wait 15 minutes.")
            s = db.one("SELECT * FROM staff WHERE username=?", (username,))
            if not s or not verify_pin(str(b.get("pin") or ""), s["pin_hash"], s["pin_salt"]):
                record_failure(db, key)
                raise HTTPError(401, "Username or PIN is not right.")
            clear_failures(db, key)
            token = create_session(db, "staff", s["id"])
        return {"token": token, "staff": {"name": s["name"], "role": s["role"], "org": s["org_name"],
                                          "ngo_id": s["ngo_id"], "username": s["username"]}}

    @r.route("GET", "/staff/me")
    def me(req):
        with DB() as db:
            s = _staff(db, req)
            return {"staff": {"name": s["name"], "role": s["role"], "org": s["org_name"], "ngo_id": s["ngo_id"],
                              "username": s["username"]},
                    "vault_is_demo": get_setting(db, "vault_is_demo") == "1"}

    @r.route("GET", "/staff/ngos")
    def ngos(req):
        with DB() as db:
            _staff(db, req)
            return {"ngos": rows(db.all("SELECT id, name, area, beds_free, beds_total, accepts_children, updated_at "
                                        "FROM ngos ORDER BY area, name"))}

    # ------------------------------------------------------------ overview per role
    @r.route("GET", "/staff/overview")
    def overview(req):
        with DB() as db:
            s = _staff(db, req)
            role = s["role"]
            out = {"role": role, "server_time": now_iso()}
            if role == "responder":
                out["emergencies"] = rows(db.all(
                    "SELECT e.*, (SELECT chunk_count FROM witness_sessions w WHERE w.id=e.witness_session) AS witness_parts "
                    "FROM emergencies e ORDER BY (status='open') DESC, id DESC LIMIT 50"))
                out["ngos"] = rows(db.all("SELECT * FROM ngos ORDER BY area, name"))
                out["requests"] = []
                for x in db.all("SELECT r.*, n.name AS ngo_name FROM requests r LEFT JOIN ngos n ON n.id=r.ngo_id "
                                "ORDER BY r.id DESC LIMIT 50"):
                    item = _anon_request(x)
                    item["ngo_name"] = x["ngo_name"]
                    out["requests"].append(item)
                out["outbox"] = rows(db.all("SELECT * FROM outbox ORDER BY id DESC LIMIT 40"))
                out["counts"] = {row["status"]: row["n"] for row in db.all(
                    "SELECT status, COUNT(*) n FROM requests GROUP BY status")}
            elif role == "shelter":
                out["ngo"] = dict(db.one("SELECT * FROM ngos WHERE id=?", (s["ngo_id"],)))
                out["incoming"] = [_anon_request(x) for x in db.all(
                    "SELECT * FROM requests WHERE ngo_id=? AND status='pending_ngo' ORDER BY id", (s["ngo_id"],))]
                out["held"] = [_anon_request(x) for x in db.all(
                    "SELECT * FROM requests WHERE ngo_id=? AND status IN ('approved','confirmed') ORDER BY hold_until",
                    (s["ngo_id"],))]
                out["arrived"] = [_anon_request(x) for x in db.all(
                    "SELECT * FROM requests WHERE ngo_id=? AND status='arrived' ORDER BY updated_at DESC LIMIT 10",
                    (s["ngo_id"],))]
            elif role == "caseworker":
                fl = []
                for f in db.all("SELECT * FROM files WHERE lead_ngo_id=? ORDER BY created_at DESC", (s["ngo_id"],)):
                    last = db.one("SELECT created_at, summary FROM events WHERE file_no=? ORDER BY id DESC LIMIT 1",
                                  (f["file_no"],))
                    fl.append({"file_no": f["file_no"], "display_name": f["display_name"], "dependents": f["dependents"],
                               "next_step": f["next_step"], "flags": files.flags(db, f["file_no"]),
                               "last_event": dict(last) if last else None})
                out["files"] = fl
                out["needs_placement"] = [_anon_request(x) for x in db.all(
                    "SELECT * FROM requests WHERE status='needs_placement' ORDER BY id")]
                out["ngos"] = rows(db.all("SELECT id, name, area, beds_free, accepts_children FROM ngos ORDER BY area"))
            out["my_requests"] = []
            for ar in db.all("SELECT * FROM access_requests WHERE staff_id=? ORDER BY id DESC", (s["id"],)):
                d = dict(ar)
                d["scopes"] = json.loads(d["scopes"])
                d.pop("share_code", None)
                if d["status"] != "approved":
                    d.pop("file_no", None)  # a File number is only revealed once she says yes
                out["my_requests"].append(d)
            return out

    # ------------------------------------------------------------ responder
    @r.route("POST", "/staff/emergencies/<eid>/ack")
    def ack(req, eid):
        with DB() as db:
            s = _staff(db, req, "responder")
            e = db.one("SELECT * FROM emergencies WHERE id=?", (int(eid),))
            if not e:
                raise HTTPError(404, "Not found")
            status = req.json.get("status", "acknowledged")
            if status not in ("acknowledged", "closed"):
                raise HTTPError(400, "Bad status")
            db.execute("UPDATE emergencies SET status=?, acknowledged_by=? WHERE id=?", (status, _who(s), e["id"]))
            if e["file_no"]:
                files.add_event(db, e["file_no"], "EMERGENCY_" + status.upper(),
                                f"Responder desk {status} the emergency alert", {"emergency_id": e["id"]},
                                f"staff:{s['username']}")
        return {"ok": True}

    @r.route("POST", "/staff/fast-forward")
    def fast_forward(req):
        with DB() as db:
            _staff(db, req, "responder", "caseworker")
            n = matching.fast_forward_standard(db)
        return {"moved": n}

    @r.route("POST", "/staff/register-assisted")
    def assisted(req):
        b = req.json
        phone = normalise_phone(b.get("phone"))
        area = b.get("area") if b.get("area") in config.AREAS else "Other"
        if not phone:
            raise HTTPError(400, "Enter a valid phone number")
        with DB() as db:
            s = _staff(db, req, "responder", "caseworker")
            file_no = files.preregister(db, phone, area, f"staff:{s['username']}")
        return {"ok": True, "file_no": file_no, "activation_code": config.ACTIVATION_CODE}

    @r.route("POST", "/staff/vault")
    def set_vault(req):
        jwk = req.json.get("jwk")
        if not isinstance(jwk, dict) or jwk.get("kty") != "RSA" or "d" in jwk:
            raise HTTPError(400, "Send the PUBLIC RSA key only")
        with DB() as db:
            _staff(db, req, "responder")
            set_setting(db, "vault_public_jwk", json.dumps(jwk))
            set_setting(db, "vault_is_demo", "0")
        return {"ok": True}

    @r.route("GET", "/staff/vault/demo-private")
    def demo_private(req):
        with DB() as db:
            _staff(db, req, "caseworker", "partner", "responder")
            if get_setting(db, "vault_is_demo") != "1":
                raise HTTPError(403, "The demo key is disabled because a real vault key is installed.")
        path = config.ROOT / "khusela" / "demo_keys" / "vault_private_DEMO_ONLY.jwk"
        return {"jwk": json.loads(path.read_text()), "warning": "DEMO KEY — never use for real evidence"}

    # ------------------------------------------------------------ shelter
    @r.route("POST", "/staff/beds")
    def beds(req):
        b = req.json
        with DB() as db:
            s = _staff(db, req, "shelter")
            ngo = db.one("SELECT * FROM ngos WHERE id=?", (s["ngo_id"],))
            beds_free = int(b.get("beds_free", ngo["beds_free"]))
            beds_free = max(0, min(beds_free, 999))
            accepts = int(bool(b.get("accepts_children", ngo["accepts_children"])))
            db.execute("UPDATE ngos SET beds_free=?, accepts_children=?, updated_at=? WHERE id=?",
                       (beds_free, accepts, now_iso(), ngo["id"]))
            matching.run_matching(db)
        return {"ok": True}

    @r.route("POST", "/staff/requests/<rid>/accept")
    def accept(req, rid):
        with DB() as db:
            s = _staff(db, req, "shelter")
            matching.accept(db, s, int(rid), req.json.get("hours"))
        return {"ok": True}

    @r.route("POST", "/staff/requests/<rid>/decline")
    def decline(req, rid):
        with DB() as db:
            s = _staff(db, req, "shelter")
            matching.decline(db, s, int(rid))
        return {"ok": True}

    @r.route("POST", "/staff/checkin")
    def checkin(req):
        with DB() as db:
            s = _staff(db, req, "shelter")
            return matching.check_in(db, s, req.json.get("code"))

    @r.route("POST", "/staff/requests/<rid>/place")
    def place(req, rid):
        """Caseworker manually offers a 'needs placement' request to a chosen shelter."""
        with DB() as db:
            s = _staff(db, req, "caseworker", "responder")
            rq = db.one("SELECT * FROM requests WHERE id=? AND status='needs_placement'", (int(rid),))
            if not rq:
                raise HTTPError(404, "Request not available")
            ngo = db.one("SELECT * FROM ngos WHERE id=?", (int(req.json.get("ngo_id") or 0),))
            if not ngo:
                raise HTTPError(400, "Choose a shelter")
            db.execute("UPDATE requests SET status='pending_ngo', ngo_id=?, updated_at=? WHERE id=?",
                       (ngo["id"], now_iso(), rq["id"]))
            files.add_event(db, rq["file_no"], "MATCH_FOUND", "A caseworker found a place; waiting for the shelter",
                            {"ref": rq["ref"]}, f"staff:{s['username']}")
        return {"ok": True}

    # ------------------------------------------------------------ files (caseworker / partner)
    @r.route("GET", "/staff/files/<file_no>")
    def file_detail(req, file_no):
        with DB() as db:
            s = _staff(db, req, "caseworker", "partner")
            f, level, scopes = _file_access(db, s, file_no)
            files.log_access(db, file_no, _who(s), "viewed File" + ("" if level == "full" else f" ({', '.join(sorted(scopes))})"))
            out = {"file_no": file_no, "access": level, "scopes": sorted(scopes),
                   "display_name": f["display_name"] if level == "full" or "statement" in scopes else None,
                   "dependents": f["dependents"], "next_step": f["next_step"], "status": f["status"],
                   "created_at": f["created_at"]}
            if level == "full":
                out["events"] = rows(db.all("SELECT * FROM events WHERE file_no=? ORDER BY id DESC", (file_no,)))
                out["flags"] = files.flags(db, file_no)
                out["callbacks"] = rows(db.all("SELECT * FROM callbacks WHERE file_no=? ORDER BY id DESC", (file_no,)))
                out["chain"] = files.verify_chain(db, file_no)
                out["access_log"] = rows(db.all("SELECT * FROM access_log WHERE file_no=? ORDER BY id DESC LIMIT 50",
                                                (file_no,)))
                out["ngos"] = rows(db.all("SELECT id, name, area FROM ngos ORDER BY name"))
                out["name_consent_at"] = f["name_consent_at"]
            if "placement" in scopes:
                cr = files.current_request(db, file_no)
                out["placement"] = {"status": cr["status"], "mode": cr["mode"], "people": cr["people"],
                                    "area": cr["ngo_area"] if cr["status"] in ("approved", "confirmed", "arrived") else None
                                    } if cr else None
            if "statement" in scopes:
                out["statements"] = rows(db.all("SELECT s.*, st.name AS recorded_by_name FROM statements s "
                                                "LEFT JOIN staff st ON st.id=s.recorded_by WHERE file_no=? "
                                                "ORDER BY version DESC", (file_no,)))
            if "legal" in scopes:
                out["state_contacts"] = rows(db.all("SELECT * FROM state_contacts WHERE file_no=? ORDER BY id DESC",
                                                    (file_no,)))
                out["flags"] = out.get("flags") or files.flags(db, file_no)
            if "evidence" in scopes:
                out["witness"] = witness.sessions_for_file(db, file_no)
            return out

    def _full(db, req, file_no):
        s = _staff(db, req, "caseworker")
        f, level, _ = _file_access(db, s, file_no)
        if level != "full":
            raise HTTPError(403, "Only the lead caseworker can change this File")
        return s, f

    @r.route("POST", "/staff/files/<file_no>/intake")
    def intake(req, file_no):
        b = req.json
        with DB() as db:
            s, f = _full(db, req, file_no)
            if not b.get("consent"):
                raise HTTPError(400, "Record the survivor's consent before adding a name")
            name = (b.get("display_name") or "").strip()[:80]
            if not name:
                raise HTTPError(400, "Name is required")
            db.execute("UPDATE files SET display_name=?, name_consent_at=? WHERE file_no=?", (name, now_iso(), file_no))
            files.add_event(db, file_no, "NAME_ADDED", "Name added to File with survivor's consent", {},
                            f"staff:{s['username']}")
        return {"ok": True}

    @r.route("POST", "/staff/files/<file_no>/statement")
    def statement(req, file_no):
        b = req.json
        text = (b.get("text") or "").strip()
        if len(text) < 10:
            raise HTTPError(400, "Statement is too short")
        with DB() as db:
            s, f = _full(db, req, file_no)
            last = db.one("SELECT MAX(version) v FROM statements WHERE file_no=?", (file_no,))
            version = (last["v"] or 0) + 1
            digest = hashlib.sha256(text.encode()).hexdigest()
            db.insert("INSERT INTO statements(file_no, version, text, language, recorded_by, sha256, created_at) "
                      "VALUES (?,?,?,?,?,?,?)", (file_no, version, text[:20000], b.get("language"), s["id"],
                                                  digest, now_iso()))
            files.add_event(db, file_no, "STATEMENT_RECORDED",
                            f"Statement recorded (version {version}). Fingerprint {digest[:12]}…",
                            {"version": version, "sha256": digest}, f"staff:{s['username']}")
        return {"ok": True, "version": version}

    @r.route("POST", "/staff/files/<file_no>/state-contact")
    def state_contact(req, file_no):
        b = req.json
        kind = b.get("type")
        if kind not in files.STATE_CONTACT_TYPES:
            raise HTTPError(400, "Unknown type")
        with DB() as db:
            s, f = _full(db, req, file_no)
            vals = {k: (str(b.get(k) or "").strip()[:200] or None) for k in ("place", "officer", "reference", "saps508", "notes")}
            db.insert("INSERT INTO state_contacts(file_no, type, place, officer, reference, saps508, notes, recorded_by, "
                      "created_at) VALUES (?,?,?,?,?,?,?,?,?)",
                      (file_no, kind, vals["place"], vals["officer"], vals["reference"], vals["saps508"], vals["notes"],
                       _who(s), now_iso()))
            label = files.STATE_CONTACT_TYPES[kind]
            summary = label + (f" — {vals['place']}" if vals["place"] else "") + (f" (ref {vals['reference']})" if vals["reference"] else "")
            files.add_event(db, file_no, "STATE_" + kind.upper(), summary, vals, f"staff:{s['username']}")
        return {"ok": True}

    @r.route("POST", "/staff/files/<file_no>/next-step")
    def next_step(req, file_no):
        text = (req.json.get("text") or "").strip()[:120]
        with DB() as db:
            s, f = _full(db, req, file_no)
            db.execute("UPDATE files SET next_step=? WHERE file_no=?", (text or None, file_no))
            files.add_event(db, file_no, "NEXT_STEP", f"Next step: {text}" if text else "Next step cleared", {},
                            f"staff:{s['username']}")
        return {"ok": True}

    @r.route("POST", "/staff/files/<file_no>/callbacks/close")
    def close_callbacks(req, file_no):
        with DB() as db:
            s, f = _full(db, req, file_no)
            db.execute("UPDATE callbacks SET status='done' WHERE file_no=? AND status='open'", (file_no,))
            files.add_event(db, file_no, "CALLBACK_DONE", "Caseworker called the survivor back", {},
                            f"staff:{s['username']}")
        return {"ok": True}

    @r.route("POST", "/staff/files/<file_no>/transfer")
    def transfer(req, file_no):
        b = req.json
        with DB() as db:
            s, f = _full(db, req, file_no)
            if not b.get("consent"):
                raise HTTPError(400, "The survivor must agree to the transfer")
            ngo = db.one("SELECT * FROM ngos WHERE id=?", (int(b.get("ngo_id") or 0),))
            if not ngo or ngo["id"] == s["ngo_id"]:
                raise HTTPError(400, "Choose another organisation")
            cw = db.one("SELECT id FROM staff WHERE role='caseworker' AND ngo_id=? ORDER BY id LIMIT 1", (ngo["id"],))
            db.execute("UPDATE files SET lead_ngo_id=?, lead_caseworker_id=? WHERE file_no=?",
                       (ngo["id"], cw["id"] if cw else None, file_no))
            files.add_event(db, file_no, "FILE_TRANSFERRED", f"File transferred to {ngo['name']} with survivor's consent",
                            {"to": ngo["id"]}, f"staff:{s['username']}")
        return {"ok": True}

    @r.route("GET", "/staff/files/<file_no>/verify")
    def verify(req, file_no):
        with DB() as db:
            s = _staff(db, req, "caseworker", "partner")
            _file_access(db, s, file_no)
            return files.verify_chain(db, file_no)

    @r.route("GET", "/staff/files/<file_no>/escalation")
    def escalation(req, file_no):
        with DB() as db:
            s = _staff(db, req, "caseworker", "partner")
            f, level, scopes = _file_access(db, s, file_no)
            if level != "full" and "legal" not in scopes:
                raise HTTPError(403, "Needs the police & court record")
            files.log_access(db, file_no, _who(s), "generated escalation pack")
            page = escalation_html(db, f, s)
        return Response(page, content_type="text/html; charset=utf-8")

    @r.route("GET", "/staff/evidence/<sid>")
    def evidence(req, sid):
        with DB() as db:
            s = _staff(db, req, "caseworker", "partner")
            w = db.one("SELECT file_no FROM witness_sessions WHERE id=?", (sid,))
            if not w:
                raise HTTPError(404, "Not found")
            f, level, scopes = _file_access(db, s, w["file_no"])
            if "evidence" not in scopes:
                raise HTTPError(403, "No access to recordings")
            files.log_access(db, w["file_no"], _who(s), f"downloaded encrypted recording {sid}")
            return witness.export_for_staff(db, sid)

    # ------------------------------------------------------------ Universal Survivor ID
    @r.route("POST", "/staff/verify")
    def verify_id(req):
        with DB() as db:
            s = _staff(db, req)
            return files.verify_id(db, s, req.json.get("id"))

    @r.route("POST", "/staff/move-id")
    def move_id(req):
        b = req.json
        with DB() as db:
            s = _staff(db, req, "caseworker", "responder")
            return files.move_id(db, s, b.get("id"), normalise_phone(b.get("phone")), bool(b.get("confirmed")), b.get("reason"))

    # ------------------------------------------------------------ partners: share codes
    @r.route("POST", "/staff/access-requests")
    def access_request(req):
        b = req.json
        with DB() as db:
            s = _staff(db, req, "partner", "caseworker")
            rid = files.request_access(db, s, b.get("code"), b.get("scopes"), b.get("reason"))
        return {"ok": True, "request_id": rid}


def escalation_html(db, f, s):
    esc = html.escape
    file_no = f["file_no"]
    contacts = db.all("SELECT * FROM state_contacts WHERE file_no=? ORDER BY id", (file_no,))
    flags = files.flags(db, file_no)
    chain = files.verify_chain(db, file_no)
    generated = now().astimezone(SAST).strftime("%d %B %Y, %H:%M")
    name = esc(f["display_name"]) if f["display_name"] else "Name withheld (available on request with consent)"
    rows_html = "".join(
        f"<tr><td>{esc(parse_iso(c['created_at']).astimezone(SAST).strftime('%d %b %Y %H:%M'))}</td>"
        f"<td>{esc(files.STATE_CONTACT_TYPES.get(c['type'], c['type']))}</td><td>{esc(c['place'] or '—')}</td>"
        f"<td>{esc(c['officer'] or '—')}</td><td>{esc(c['reference'] or '—')}</td>"
        f"<td>{esc(c['saps508'] or '—')}</td><td>{esc(c['notes'] or '')}</td></tr>" for c in contacts
    ) or "<tr><td colspan='7'>No police or court contact recorded yet.</td></tr>"
    flags_html = "".join(f"<li class='{esc(fl['level'])}'>{esc(fl['text'])}</li>" for fl in flags) or "<li>No open concerns.</li>"
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Escalation pack {esc(file_no)}</title>
<style>
body{{font:14px/1.5 system-ui,Segoe UI,Roboto,sans-serif;color:#1d1a24;max-width:900px;margin:32px auto;padding:0 24px}}
h1{{font-size:22px;margin:0}} .muted{{color:#5b5566}} table{{width:100%;border-collapse:collapse;margin:12px 0}}
th,td{{border:1px solid #cfc8d8;padding:6px 8px;text-align:left;vertical-align:top;font-size:13px}} th{{background:#f3eff7}}
.box{{border:1px solid #cfc8d8;border-radius:8px;padding:12px 16px;margin:16px 0}} li.red{{color:#9b1c31;font-weight:600}}
li.amber{{color:#7a4b00}} code{{font-size:11px;word-break:break-all}} .sig{{margin-top:40px;display:flex;gap:48px}}
.sig div{{border-top:1px solid #1d1a24;padding-top:4px;min-width:220px}} @media print{{button{{display:none}}}}
</style></head><body>
<p class="muted">Khusela — Survivor case escalation pack</p>
<h1>Request for accountability: {esc(file_no)}</h1>
<p class="muted">Generated {esc(generated)} by {esc(s['name'])}, {esc(s['org_name'])}</p>
<div class="box"><strong>To:</strong> The Station Commander, and the Civilian Secretariat for Police Service<br>
<strong>Re:</strong> Compliance with the Domestic Violence Act, 1998 (Act 116 of 1998) and SAPS National Instruction 7 of 1999<br>
<strong>Universal Survivor ID:</strong> {esc(file_no)}<br><strong>Complainant:</strong> {name}<br><strong>Dependents:</strong> {f['dependents'] or 0}</div>
<h2>Concerns requiring action</h2><ul>{flags_html}</ul>
<h2>Record of contact with police and courts</h2>
<table><tr><th>Date</th><th>Event</th><th>Station / court</th><th>Officer</th><th>Reference</th><th>SAPS 508 completed</th><th>Notes</th></tr>{rows_html}</table>
<h2>Request</h2>
<p>We ask that the matters above be investigated, that a case be opened and assigned where none exists, and that we
receive a written response within 14 days. Failure by members of SAPS to comply with their obligations under the
Domestic Violence Act constitutes misconduct.</p>
<div class="box muted">Integrity: this record is drawn from a tamper-evident log of {chain['events']} entries.
Chain {'verified' if chain['valid'] else 'NOT verified'}. Head fingerprint: <code>{esc(chain.get('head', ''))}</code></div>
<div class="sig"><div>{esc(s['name'])}<br>{esc(s['org_name'])}</div><div>Date</div></div>
</body></html>"""
