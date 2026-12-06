"""PIN hashing, tokens, throttling and random codes."""
import hashlib
import hmac
import secrets
from datetime import timedelta

from . import config
from .db import now, now_iso, parse_iso

PBKDF2_ITERATIONS = 200_000
# No 0/O, 1/I/L to avoid confusion when read aloud or typed on a keypad.
CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"


def hash_pin(pin, salt=None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", pin.encode(), bytes.fromhex(salt), PBKDF2_ITERATIONS)
    return digest.hex(), salt


def verify_pin(pin, pin_hash, salt):
    if not pin or not pin_hash or not salt:
        return False
    candidate, _ = hash_pin(pin, salt)
    return hmac.compare_digest(candidate, pin_hash)


def valid_pin_format(pin):
    return isinstance(pin, str) and len(pin) == 5 and pin.isdigit() and pin != config.ACTIVATION_CODE


def random_code(length):
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(length))


def new_token():
    return secrets.token_urlsafe(32)


def create_session(db, kind, subject_id):
    token = new_token()
    expires = (now() + timedelta(hours=config.SESSION_HOURS)).isoformat()
    db.execute("INSERT INTO sessions(token, kind, subject_id, created_at, expires_at) VALUES (?,?,?,?,?)",
               (token, kind, subject_id, now_iso(), expires))
    return token


def session_subject(db, token, kind):
    if not token:
        return None
    row = db.execute("SELECT * FROM sessions WHERE token=? AND kind=?", (token, kind)).fetchone()
    if not row or parse_iso(row["expires_at"]) < now():
        return None
    return row["subject_id"]


def is_locked(db, key):
    row = db.execute("SELECT * FROM login_attempts WHERE key=?", (key,)).fetchone()
    if not row or not row["locked_until"]:
        return False
    return parse_iso(row["locked_until"]) > now()


def record_failure(db, key):
    row = db.execute("SELECT * FROM login_attempts WHERE key=?", (key,)).fetchone()
    count = (row["failures"] if row else 0) + 1
    locked_until = None
    if count >= config.MAX_PIN_ATTEMPTS:
        locked_until = (now() + timedelta(minutes=config.LOCKOUT_MINUTES)).isoformat()
        count = 0
    db.execute("INSERT INTO login_attempts(key, failures, locked_until) VALUES (?,?,?) "
               "ON CONFLICT(key) DO UPDATE SET failures=excluded.failures, locked_until=excluded.locked_until",
               (key, count, locked_until))


def clear_failures(db, key):
    db.execute("DELETE FROM login_attempts WHERE key=?", (key,))


def normalise_phone(phone):
    """Normalise South African numbers to +27XXXXXXXXX. Returns None if invalid."""
    if not phone:
        return None
    digits = "".join(ch for ch in str(phone) if ch.isdigit() or ch == "+")
    if digits.startswith("+"):
        digits = digits[1:]
    if digits.startswith("0") and len(digits) == 10:
        digits = "27" + digits[1:]
    if not digits.isdigit() or len(digits) < 9 or len(digits) > 15:
        return None
    return "+" + digits
