"""USSD channel — Africa's Talking callback contract.

POST /ussd  (form-encoded) sessionId, serviceCode, phoneNumber, text
Reply text/plain beginning with "CON " (continue) or "END " (close).

Stateless: the full menu path is rebuilt from `text` (e.g. "3*12345*2*3") on every hop.
Side effects are idempotent per (sessionId, action).

The first screens imitate an operator menu. Khusela only opens when the survivor's PIN
is typed into "Recharge with voucher". Every wrong input there gets exactly the same
"Invalid voucher" reply, including locked accounts — nothing reveals Khusela exists.
"""
import json

from . import config, files, matching
from .db import DB, local_date, now_iso
from .http import HTTPError, Response
from .i18n import LANG_BY_OPTION, LANG_MENU, scope_names, t
from .security import clear_failures, is_locked, normalise_phone, record_failure, valid_pin_format, verify_pin

NETWORK_MENU = "Network Services\n1. Balance\n2. Buy data\n3. Recharge with voucher\n4. Help"
INVALID_VOUCHER = "Invalid voucher number.\nPlease try again."
AREA_BY_OPTION = {"1": "Soweto", "2": "Alexandra", "3": "Tembisa", "4": "Other"}


def con(text):
    return "CON " + text


def end(text):
    return "END " + text


def once(db, session_id, action, fn):
    row = db.one("SELECT result FROM ussd_actions WHERE session_id=? AND action=?", (session_id, action))
    if row:
        return row["result"]
    result = fn()
    db.execute("INSERT INTO ussd_actions(session_id, action, result, created_at) VALUES (?,?,?,?)",
               (session_id, action, result or "", now_iso()))
    return result


def handle(req):
    form = req.form
    session_id = (form.get("sessionId") or "")[:100]
    phone = normalise_phone(form.get("phoneNumber"))
    text = form.get("text") or ""
    if not session_id or not phone:
        return Response(end("Service unavailable."), content_type="text/plain; charset=utf-8")
    parts = [p for p in text.split("*")] if text else []
    with DB() as db:
        reply = route(db, session_id, phone, parts)
    return Response(reply, content_type="text/plain; charset=utf-8")


# ----------------------------------------------------------------- operator decoy
def route(db, sid, phone, parts):
    if not parts:
        return con(NETWORK_MENU)
    first = parts[0]
    if first == "1":
        return end("Your balance is R0.00.\nData: 0MB.\nRecharge with *135#.")
    if first == "2":
        if len(parts) == 1:
            return con("Buy data\n1. 100MB R12\n2. 1GB R85\n3. 2GB R149")
        return end("Insufficient airtime.\nRecharge and try again.")
    if first == "4":
        return end("For help visit any store or call 135.")
    if first != "3":
        return end("Invalid option.")
    if len(parts) == 1:
        return con("Enter voucher number:")
    return voucher(db, sid, phone, parts[1], parts[2:])


def voucher(db, sid, phone, code, rest):
    user = db.one("SELECT * FROM users WHERE phone=?", (phone,))
    lock_key = "phone:" + phone
    registered = bool(user and user["pin_hash"])

    if registered:
        if is_locked(db, lock_key):
            return end(INVALID_VOUCHER)
        if verify_pin(code, user["pin_hash"], user["pin_salt"]):
            if not rest:
                clear_failures(db, lock_key)
            return khusela(db, sid, user, rest)
        if not rest:  # count each wrong PIN once, not on every later hop
            record_failure(db, lock_key)
        return end(INVALID_VOUCHER)

    if code == config.ACTIVATION_CODE:
        return activation(db, sid, phone, user, rest)
    return end(INVALID_VOUCHER)


# ----------------------------------------------------------------- sign-up
def activation(db, sid, phone, user, rest):
    if not rest:
        return con("1. Help now\n2. Register")
    if rest[0] == "1":
        def go():
            files.raise_emergency(db, user["file_no"] if user else None, phone,
                                  user["area"] if user else None, "ussd")
            return "ok"
        once(db, sid, "help_now", go)
        return end(t("en", "emergency_done"))
    if rest[0] != "2":
        return end(INVALID_VOUCHER)
    steps = rest[1:]
    if not steps:
        return con(LANG_MENU)
    lang = LANG_BY_OPTION.get(steps[0])
    if not lang:
        return con(LANG_MENU)
    if len(steps) == 1:
        return con(t(lang, "create_pin"))
    pin = steps[1]
    if not valid_pin_format(pin):
        return end("Voucher could not be loaded.\nPlease try again.")
    if len(steps) == 2:
        return con(t(lang, "pin_again"))
    if steps[2] != pin:
        return end("Voucher could not be loaded.\nPlease try again.")
    if len(steps) == 3:
        return con(t(lang, "area"))
    area = AREA_BY_OPTION.get(steps[3])
    if not area:
        return con(t(lang, "area"))
    if len(steps) == 4:
        return con(t(lang, "contact"))
    contact = None if steps[4].strip() in ("", "0") else normalise_phone(steps[4])

    def go():
        try:
            _, file_no = files.create_user(db, phone, pin, lang, area, contact, "ussd")
        except HTTPError:
            return ""
        return file_no
    file_no = once(db, sid, "register", go)
    if not file_no:
        return end("Voucher could not be loaded.\nPlease try again.")
    return end(f"Voucher loaded.\nRef: {file_no}")


# ----------------------------------------------------------------- Khusela
def khusela(db, sid, user, rest):
    lang = user["language"] or "en"
    if not rest:
        return con(t(lang, "menu"))
    choice, args = rest[0], rest[1:]
    if choice == "1":
        once(db, sid, "emergency", lambda: str(files.raise_emergency(
            db, user["file_no"], user["phone"], user["area"], "ussd", trusted_contact=user["trusted_contact"])))
        return end(t(lang, "emergency_done"))
    if choice in ("2", "3"):
        return shelter_request(db, sid, user, lang, "express" if choice == "2" else "standard", args)
    if choice == "4":
        return my_file(db, sid, user, lang, args)
    return con(t(lang, "menu"))


def shelter_request(db, sid, user, lang, mode, args):
    if matching.active_request(db, user["file_no"]) and not db.one(
            "SELECT 1 FROM ussd_actions WHERE session_id=? AND action=?", (sid, "request")):
        return end(t(lang, "active_exists"))
    if not args:
        return con(t(lang, "ask_deps"))
    deps = args[0].strip()
    if not (deps.isdigit() and 0 <= int(deps) <= 9):
        return con(t(lang, "bad_number") + "\n" + t(lang, "ask_deps"))
    if mode == "express":
        once(db, sid, "request", lambda: str(matching.create_request(db, user, "express", int(deps), channel="ussd")))
        return end(t(lang, "express_done"))
    if len(args) == 1:
        return con(t(lang, "ask_date"))
    date = matching.parse_leave_date(args[1])
    if not date:
        return con(t(lang, "bad_date") + "\n" + t(lang, "ask_date"))
    once(db, sid, "request", lambda: str(matching.create_request(
        db, user, "standard", int(deps), args[1], channel="ussd")))
    return end(t(lang, "standard_done", date=date.strftime("%d/%m")))


def _status_text(db, user, lang):
    status, data = files.status_line(db, user["file_no"])
    key = "st_" + status
    try:
        return status, t(lang, key, **data)
    except KeyError:
        return status, t(lang, "st_none")


def my_file(db, sid, user, lang, args):
    status, text = _status_text(db, user, lang)
    pending = db.all("SELECT * FROM access_requests WHERE file_no=? AND status='pending' ORDER BY id",
                     (user["file_no"],))
    header = f"{user['file_no']}\n{text}"
    if status in ("approved", "confirmed"):
        if not args:
            going = f"1.{t(lang, 'going')}\n" if status == "approved" else ""
            return con(f"{header}\n{going}2.{t(lang, 'more')}")
        if args[0] == "1" and status == "approved":
            once(db, sid, "going", lambda: (matching.confirm_going(db, user["file_no"]), "ok")[1])
            code = files.current_request(db, user["file_no"])["arrival_code"]
            return end(t(lang, "going_done", code=code))
        if args[0] != "2":
            return con(f"{header}\n2.{t(lang, 'more')}")
        args = args[1:]
        if not args:
            return con(t(lang, "opts", n=len(pending)))
        return file_options(db, sid, user, lang, args, pending)
    if not args:
        return con(f"{header}\n{t(lang, 'opts', n=len(pending))}")
    return file_options(db, sid, user, lang, args, pending)


def file_options(db, sid, user, lang, args, pending):
    opt = args[0]
    if opt == "1":
        once(db, sid, "turned_away", lambda: (files.survivor_action(db, user["file_no"], "turned_away",
                                                                     channel="ussd"), "ok")[1])
        return end(t(lang, "noted"))
    if opt == "2":
        if len(args) == 1:
            return con(t(lang, "ask_case"))
        value = args[1]
        once(db, sid, "case_number", lambda: (files.survivor_action(db, user["file_no"], "case_number", value,
                                                                     channel="ussd"), "ok")[1])
        return end(t(lang, "saved"))
    if opt == "3":
        once(db, sid, "callback", lambda: (files.survivor_action(db, user["file_no"], "callback",
                                                                  channel="ussd"), "ok")[1])
        return end(t(lang, "callback_done"))
    if opt == "4":
        if not pending:
            return end(t(lang, "no_access"))
        ar = pending[0]
        if len(args) == 1:
            return con(t(lang, "access_prompt", org=ar["org_name"],
                         scopes=scope_names(lang, json.loads(ar["scopes"]))))
        allow = args[1] == "1"
        once(db, sid, "access_decision", lambda: (files.decide_access(db, user["file_no"], ar["id"], allow,
                                                                          "ussd"), "ok")[1])
        return end(t(lang, "allowed" if allow else "refused"))
    return con(t(lang, "opts", n=len(pending)))
