#!/usr/bin/env python3
"""End-to-end flow test. Starts a fresh server on a temp DB and walks every main flow.

Run:  python3 tests/test_flows.py
"""
import base64
import hashlib
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


PORT = free_port()
BASE = f"http://127.0.0.1:{PORT}"
PASSED = []


def call(method, path, body=None, token=None, form=False):
    headers = {}
    data = None
    if body is not None:
        if form:
            data = urllib.parse.urlencode(body).encode()
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        else:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read().decode()
            return r.status, (json.loads(raw) if r.headers.get("Content-Type", "").startswith("application/json") else raw)
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw


class USSD:
    def __init__(self, phone):
        self.phone = phone
        self.n = 0

    def dial(self, *inputs):
        self.n += 1
        sid = f"S{self.phone}{self.n}{time.time()}"
        text = ""
        reply = None
        for i in range(len(inputs) + 1):
            text = "*".join(inputs[:i])
            _, reply = call("POST", "/ussd", {"sessionId": sid, "serviceCode": "*135#",
                                              "phoneNumber": self.phone, "text": text}, form=True)
        return reply


def check(name, cond, detail=""):
    if not cond:
        print(f"FAIL  {name}  {detail}")
        raise SystemExit(1)
    PASSED.append(name)
    print(f"ok    {name}")


def staff_login(username, pin):
    _, r = call("POST", "/staff/login", {"username": username, "pin": pin})
    return r["token"]


def main():
    tmp = tempfile.mkdtemp(prefix="khusela-test-")
    env = dict(os.environ, KHUSELA_PORT=str(PORT), KHUSELA_DATA_DIR=tmp, KHUSELA_HOST="127.0.0.1",
               KHUSELA_WORKER_INTERVAL="1", KHUSELA_SMS_PROVIDER="console")
    proc = subprocess.Popen([sys.executable, str(ROOT / "server.py")], env=env, cwd=ROOT,
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        for _ in range(50):
            try:
                if call("GET", "/healthz")[0] == 200:
                    break
            except Exception:
                time.sleep(0.2)
        run()
    finally:
        proc.terminate()
        proc.wait(5)
    print(f"\nAll {len(PASSED)} checks passed.")


def run():
    # ---------------- USSD disguise
    u = USSD("0821110001")
    check("network menu looks like an operator", "Recharge with voucher" in u.dial())
    check("random voucher -> invalid", u.dial("3", "12345").startswith("END Invalid voucher"))
    check("balance decoy", "balance" in u.dial("1").lower())

    # ---------------- USSD sign-up (isiZulu, 3 dependents later)
    r = u.dial("3", "80080")
    check("activation code opens sign-up", "Register" in r)
    r = u.dial("3", "80080", "2", "2", "24680", "24680", "1", "0827770000")
    check("registration completes with disguised receipt", r.startswith("END Voucher loaded") and "KH-" in r, r)
    file_no = r.split("Ref: ")[1].strip()
    check("same activation code now looks invalid", u.dial("3", "80080").startswith("END Invalid voucher"))
    r = u.dial("3", "24680")
    check("PIN opens Khusela menu in isiZulu", "Khusela" in r and "Usizo manje" in r, r)

    # ---------------- Express via USSD -> shelter accepts -> survivor sees code
    r = u.dial("3", "24680", "2", "3")
    check("express request accepted", r.startswith("END"), r)
    desk = staff_login("desk", "11111")
    ikhaya = staff_login("ikhaya", "22222")
    _, ov = call("GET", "/staff/overview", token=ikhaya)
    check("shelter sees anonymous request", len(ov["incoming"]) == 1 and ov["incoming"][0]["people"] == 4)
    inc = ov["incoming"][0]
    check("shelter view has no name/phone/file", not any(k in inc for k in ("file_no", "phone", "display_name")))
    _, _ = call("POST", f"/staff/requests/{inc['id']}/accept", {"hours": 3}, token=ikhaya)
    r = u.dial("3", "24680", "4")
    check("USSD My File shows approval + code", "Ikhaya" in r and "Ikhodi" in r, r)
    code = r.split("Ikhodi: ")[1].split("\n")[0].strip()
    r = u.dial("3", "24680", "4", "1")
    check("survivor confirms she's going", r.startswith("END") and code in r, r)
    s, res = call("POST", "/staff/checkin", {"code": code}, token=ikhaya)
    check("shelter checks her in with arrival code", s == 200 and res["people"] == 4, res)

    # ---------------- caseworker takes over the File
    cw = staff_login("caseworker", "44444")
    _, ov = call("GET", "/staff/overview", token=cw)
    check("caseworker now leads the File", any(f["file_no"] == file_no for f in ov["files"]))
    call("POST", f"/staff/files/{file_no}/statement", {"text": "Statement recorded once at intake. " * 3}, token=cw)
    call("POST", f"/staff/files/{file_no}/state-contact",
         {"type": "turned_away", "place": "Moroka SAPS", "officer": "Unknown", "saps508": "no"}, token=cw)
    _, fd = call("GET", f"/staff/files/{file_no}", token=cw)
    check("turned-away flag raised", any(f["code"] == "turned_away" for f in fd["flags"]))
    check("hash chain verifies", fd["chain"]["valid"] and fd["chain"]["events"] >= 8, fd["chain"])
    s, page = call("GET", f"/staff/files/{file_no}/escalation", token=cw)
    check("escalation pack renders", s == 200 and "Moroka SAPS" in page and "Domestic Violence Act" in page)

    # ---------------- app: login with same phone & PIN, emergency, witness
    s, a = call("POST", "/api/auth/login", {"phone": "0821110001", "pin": "24680"})
    check("same account works in the app", s == 200 and a["profile"]["file_no"] == file_no)
    tok = a["token"]
    _, jv = call("GET", "/api/file", token=tok)
    stages = {x["key"]: x["status"] for x in jv["journey"]["stages"]}
    check("journey: help, place and story done; police needs attention",
          stages["help"] == "done" and stages["place"] == "done" and stages["story"] == "done"
          and stages["police"] == "attention" and jv["journey"]["current"] == "police", stages)
    check("journey shows USSD channel", "ussd" in jv["journey"]["stages"][0]["data"]["channels"])
    _, e = call("POST", "/api/emergency", {"lat": -26.2485, "lng": 27.8540, "accuracy": 20}, token=tok)
    _, ov = call("GET", "/staff/overview", token=desk)
    check("responder desk sees emergency", ov["emergencies"][0]["id"] == e["emergency_id"])
    check("SMS to desk and trusted contact (never to survivor)",
          {m["to_number"] for m in ov["outbox"] if m["purpose"].startswith("emergency")} >= {"+27820000000", "+27827770000"}
          and all(m["to_number"] != "+27821110001" for m in ov["outbox"]))
    _, w = call("POST", "/api/witness/start", {"kind": "audio", "mime": "audio/webm", "wrapped_key": "AAAA",
                                               "emergency_id": e["emergency_id"]}, token=tok)
    blob = os.urandom(3000)
    s, _ = call("POST", f"/api/witness/{w['session_id']}/chunk",
                {"idx": 0, "iv": "aXY=", "data": base64.b64encode(blob).decode(),
                 "sha256": hashlib.sha256(blob).hexdigest()}, token=tok)
    check("encrypted chunk stored", s == 200)
    s, _ = call("POST", f"/api/witness/{w['session_id']}/chunk",
                {"idx": 1, "iv": "aXY=", "data": base64.b64encode(blob).decode(), "sha256": "0" * 64}, token=tok)
    check("tampered chunk rejected", s == 400)
    _, sealed = call("POST", f"/api/witness/{w['session_id']}/stop", token=tok)
    check("recording sealed with fingerprint", len(sealed["seal_hash"]) == 64)

    # ---------------- share code -> lawyer -> survivor approves via USSD
    _, sc = call("POST", "/api/share-codes", {"label": "For my lawyer"}, token=tok)
    lawyer = staff_login("lawyer", "55555")
    s, _ = call("POST", "/staff/access-requests", {"code": "KHS-XXXX-XXXX", "scopes": ["statement"]}, token=lawyer)
    check("unknown share code reveals nothing", s == 404)
    call("POST", "/staff/access-requests", {"code": sc["code"], "scopes": ["statement", "evidence"],
                                             "reason": "Protection order application"}, token=lawyer)
    s, _ = call("GET", f"/staff/files/{file_no}", token=lawyer)
    check("lawyer blocked before consent", s == 403)
    r = u.dial("3", "24680", "4")
    r = u.dial("3", "24680", "4", "4")
    check("USSD shows access request", "Legal Aid" in r, r)
    u.dial("3", "24680", "4", "4", "1")
    s, fd = call("GET", f"/staff/files/{file_no}", token=lawyer)
    check("lawyer sees only granted scopes", s == 200 and "statements" in fd and "witness" in fd
          and "events" not in fd and "state_contacts" not in fd, list(fd))
    _, ev = call("GET", f"/staff/evidence/{w['session_id']}", token=lawyer)
    check("lawyer gets ciphertext + integrity check", ev["chunks"][0]["verified"])
    _, view = call("GET", "/api/file", token=tok)
    check("survivor sees who viewed her File", any("Khumalo" in x["who"] for x in view["access_log"]))
    call("POST", f"/api/share-codes/{sc['code']}/revoke", {}, token=tok)
    s, _ = call("GET", f"/staff/files/{file_no}", token=lawyer)
    check("revoking the code removes access", s == 403)

    # ---------------- Standard via app, fast-forward, needs children
    s2, b = call("POST", "/api/auth/register", {"phone": "0723334444", "pin": "13579", "language": "af",
                                                "area": "Tembisa"})
    check("app registration", s2 == 200)
    t2 = b["token"]
    from datetime import date, timedelta
    leave = (date.today() + timedelta(days=6)).isoformat()
    s, _ = call("POST", "/api/requests", {"mode": "standard", "dependents": 2, "leave_date": leave}, token=t2)
    _, v = call("GET", "/api/file", token=t2)
    check("standard request is booked, not searching yet", v["request"]["status"] == "booked")
    call("POST", "/staff/fast-forward", {}, token=desk)
    _, v = call("GET", "/api/file", token=t2)
    check("fast-forward starts search and matches family shelter", v["request"]["status"] == "pending_ngo")
    masakhane = staff_login("masakhane", "33334")
    _, ov = call("GET", "/staff/overview", token=masakhane)
    check("routed to Tembisa shelter that accepts children", len(ov["incoming"]) == 1)

    # ---------------- brute force protection on USSD (no oracle)
    u3 = USSD("0821110001")
    for _ in range(5):
        u3.dial("3", "99999")
    r = u3.dial("3", "24680")
    check("locked after 5 wrong PINs, still looks like invalid voucher", r.startswith("END Invalid voucher"), r)

    # ---------------- Universal Survivor ID
    import re
    check("ID has the KH-NNNN-C format", re.fullmatch(r"KH-\d{4,8}-\d", file_no) is not None, file_no)
    body, chk = file_no.split("-")[1], file_no.split("-")[2]
    typo = f"KH-{body[:-1]}{(int(body[-1]) + 1) % 10}-{chk}"
    police = staff_login("police", "66666")
    _, v = call("POST", "/staff/verify", {"id": typo}, token=police)
    check("one wrong digit is caught by the check digit", v["valid"] is False and v["reason"] == "typo", v)
    _, v = call("POST", "/staff/verify", {"id": file_no.replace("-", " ").lower()}, token=police)
    check("police verify shows only who to call", v["valid"] and v["managed_by"] == "Ikhaya Safe House"
          and "statement" not in json.dumps(v).lower().replace("ask her", ""), v)
    s, _ = call("GET", f"/staff/files/{file_no}", token=police)
    check("verifier cannot open the File itself", s == 403)
    _, view = call("GET", "/api/file", token=tok)
    check("survivor sees that police checked her ID", any("Mokoena" in c["who"] for c in view["id_checks"]))
    s, q = call("GET", "/api/id/qr", token=tok)
    check("ID QR code is served as SVG", s == 200 and str(q).startswith("<svg"))
    # lost phone: caseworker moves her ID to a new number
    s, mv = call("POST", "/staff/move-id", {"id": file_no, "phone": "0845556666", "confirmed": True, "reason": "Phone taken"}, token=cw)
    check("caseworker moves ID to a new number", s == 200 and mv["id"] == file_no, mv)
    s, _ = call("GET", "/api/file", token=tok)
    check("old phone is signed out", s == 401)
    s, reg = call("POST", "/api/auth/register", {"phone": "0845556666", "pin": "11223", "language": "zu", "area": "Soweto"})
    check("new phone sets a PIN and gets the SAME ID and journey", s == 200 and reg["profile"]["file_no"] == file_no, reg)
    _, jv2 = call("GET", "/api/file", token=reg["token"])
    check("journey survives the move", jv2["journey"]["done"] >= 3 and any(e["type"] == "ID_MOVED" for e in jv2["events"]))
    r = USSD("0821110001").dial("3", "24680")
    check("old number no longer opens Khusela on USSD", r.startswith("END Invalid voucher"), r)

    # ---------------- unregistered help-now
    r = USSD("0839990000").dial("3", "80080", "1")
    check("unregistered phone can still raise Help now", r.startswith("END Request received"))

    # ---------------- public availability is anonymous
    _, av = call("GET", "/api/availability")
    check("availability has no shelter names", "Ikhaya" not in json.dumps(av))


if __name__ == "__main__":
    main()
