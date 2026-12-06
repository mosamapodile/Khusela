"""Outbound SMS. Every message is written to the outbox first (audit + demo view).

Providers:
  console        – store in outbox and print (default, no network needed)
  africastalking – also send via the Africa's Talking SMS API

Khusela NEVER messages the survivor's own phone (principle P2). Callers must only
pass responder / trusted-contact / NGO numbers.
"""
import json
import threading
import urllib.parse
import urllib.request

from . import config
from .db import DB, now_iso

AT_LIVE_URL = "https://api.africastalking.com/version1/messaging"
AT_SANDBOX_URL = "https://api.sandbox.africastalking.com/version1/messaging"


def queue_sms(db, to_number, body, purpose):
    if not to_number:
        return None
    status = "sent" if config.SMS_PROVIDER == "console" else "queued"
    oid = db.insert("INSERT INTO outbox(to_number, body, purpose, status, created_at) VALUES (?,?,?,?,?)",
                    (to_number, body, purpose, status, now_iso()))
    print(f"[sms:{config.SMS_PROVIDER}] to {to_number} ({purpose}): {body}")
    if config.SMS_PROVIDER == "africastalking":
        # Send after the current transaction commits, off the request thread.
        threading.Timer(0.2, _send_africastalking, args=(oid,)).start()
    return oid


def _send_africastalking(outbox_id):
    with DB() as db:
        msg = db.one("SELECT * FROM outbox WHERE id=?", (outbox_id,))
    if not msg:
        return
    payload = {"username": config.AT_USERNAME, "to": msg["to_number"], "message": msg["body"]}
    if config.AT_SENDER_ID:
        payload["from"] = config.AT_SENDER_ID
    url = AT_SANDBOX_URL if config.AT_USERNAME == "sandbox" else AT_LIVE_URL
    req = urllib.request.Request(url, data=urllib.parse.urlencode(payload).encode(), method="POST",
                                 headers={"apiKey": config.AT_API_KEY, "Accept": "application/json",
                                          "Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            body = resp.read().decode()
        status = "sent"
    except Exception as exc:  # network errors must never break the core flow
        body = json.dumps({"error": str(exc)})
        status = "failed"
    with DB() as db:
        db.execute("UPDATE outbox SET status=?, provider_response=? WHERE id=?", (status, body[:2000], outbox_id))
