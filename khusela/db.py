"""SQLite schema, connection helpers and demo seed data."""
import json
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import config

SAST = timezone(timedelta(hours=2), "SAST")
_lock = threading.Lock()


def now():
    return datetime.now(timezone.utc)


def now_iso():
    return now().isoformat()


def parse_iso(value):
    if not value:
        return None
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def local_hhmm(value):
    dt = parse_iso(value)
    return dt.astimezone(SAST).strftime("%H:%M") if dt else ""


def local_date(value):
    dt = parse_iso(value)
    return dt.astimezone(SAST).strftime("%d/%m") if dt else ""


class DB:
    """Thin wrapper: one connection per unit of work, committed on exit."""

    def __init__(self):
        self.conn = sqlite3.connect(config.DB_PATH, timeout=10, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys=ON")
        self.conn.execute("PRAGMA busy_timeout=10000")

    def __enter__(self):
        self.conn.execute("BEGIN IMMEDIATE")
        return self

    def __exit__(self, exc_type, *_):
        if exc_type:
            self.conn.execute("ROLLBACK")
        else:
            self.conn.execute("COMMIT")
        self.conn.close()

    def execute(self, sql, params=()):
        return self.conn.execute(sql, params)

    def one(self, sql, params=()):
        return self.conn.execute(sql, params).fetchone()

    def all(self, sql, params=()):
        return self.conn.execute(sql, params).fetchall()

    def insert(self, sql, params=()):
        return self.conn.execute(sql, params).lastrowid


def rows(rs):
    return [dict(r) for r in rs]


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    phone TEXT UNIQUE NOT NULL,
    pin_hash TEXT, pin_salt TEXT,
    language TEXT NOT NULL DEFAULT 'en',
    area TEXT,
    trusted_contact TEXT,
    file_no TEXT,
    created_via TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
    file_no TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id),
    display_name TEXT,
    name_consent_at TEXT,
    lead_ngo_id INTEGER REFERENCES ngos(id),
    lead_caseworker_id INTEGER REFERENCES staff(id),
    dependents INTEGER DEFAULT 0,
    next_step TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY,
    file_no TEXT NOT NULL REFERENCES files(file_no),
    type TEXT NOT NULL,
    summary TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}',
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_file ON events(file_no, id);
CREATE TABLE IF NOT EXISTS ngos (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    area TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'shelter',
    beds_free INTEGER NOT NULL DEFAULT 0,
    beds_total INTEGER NOT NULL DEFAULT 0,
    accepts_children INTEGER NOT NULL DEFAULT 1,
    phone TEXT,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS staff (
    id INTEGER PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL,             -- responder | shelter | caseworker | partner
    org_name TEXT NOT NULL,
    ngo_id INTEGER REFERENCES ngos(id),
    pin_hash TEXT NOT NULL, pin_salt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS requests (
    id INTEGER PRIMARY KEY,
    ref TEXT UNIQUE NOT NULL,
    file_no TEXT NOT NULL REFERENCES files(file_no),
    mode TEXT NOT NULL,             -- express | standard
    dependents INTEGER NOT NULL,
    people INTEGER NOT NULL,
    area TEXT,
    leave_date TEXT,
    status TEXT NOT NULL,           -- booked|searching|pending_ngo|approved|confirmed|arrived|needs_placement|cancelled
    ngo_id INTEGER REFERENCES ngos(id),
    declined_ngo_ids TEXT NOT NULL DEFAULT '[]',
    hold_until TEXT,
    arrival_code TEXT,
    channel TEXT NOT NULL,
    search_started_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS emergencies (
    id INTEGER PRIMARY KEY,
    file_no TEXT REFERENCES files(file_no),
    phone TEXT,
    area TEXT,
    lat REAL, lng REAL, accuracy REAL,
    channel TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    witness_session TEXT,
    created_at TEXT NOT NULL,
    acknowledged_by TEXT
);
CREATE TABLE IF NOT EXISTS witness_sessions (
    id TEXT PRIMARY KEY,
    file_no TEXT NOT NULL REFERENCES files(file_no),
    emergency_id INTEGER,
    kind TEXT NOT NULL,
    mime TEXT,
    wrapped_key TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'recording',
    chunk_count INTEGER NOT NULL DEFAULT 0,
    seal_hash TEXT,
    started_at TEXT NOT NULL,
    last_chunk_at TEXT,
    sealed_at TEXT
);
CREATE TABLE IF NOT EXISTS evidence_chunks (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES witness_sessions(id),
    idx INTEGER NOT NULL,
    iv TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(session_id, idx)
);
CREATE TABLE IF NOT EXISTS share_codes (
    code TEXT PRIMARY KEY,
    file_no TEXT NOT NULL REFERENCES files(file_no),
    label TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS access_requests (
    id INTEGER PRIMARY KEY,
    share_code TEXT NOT NULL REFERENCES share_codes(code),
    file_no TEXT NOT NULL,
    staff_id INTEGER NOT NULL REFERENCES staff(id),
    org_name TEXT NOT NULL,
    scopes TEXT NOT NULL,           -- JSON list
    reason TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    decided_at TEXT
);
CREATE TABLE IF NOT EXISTS statements (
    id INTEGER PRIMARY KEY,
    file_no TEXT NOT NULL REFERENCES files(file_no),
    version INTEGER NOT NULL,
    text TEXT NOT NULL,
    language TEXT,
    recorded_by INTEGER REFERENCES staff(id),
    sha256 TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS state_contacts (
    id INTEGER PRIMARY KEY,
    file_no TEXT NOT NULL REFERENCES files(file_no),
    type TEXT NOT NULL,
    place TEXT, officer TEXT, reference TEXT,
    saps508 TEXT, notes TEXT,
    recorded_by TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS callbacks (
    id INTEGER PRIMARY KEY,
    file_no TEXT NOT NULL REFERENCES files(file_no),
    channel TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS access_log (
    id INTEGER PRIMARY KEY,
    file_no TEXT NOT NULL,
    who TEXT NOT NULL,
    action TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY,
    to_number TEXT NOT NULL,
    body TEXT NOT NULL,
    purpose TEXT NOT NULL,
    status TEXT NOT NULL,
    provider_response TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    subject_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
    key TEXT PRIMARY KEY,
    failures INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT
);
CREATE TABLE IF NOT EXISTS ussd_actions (
    session_id TEXT NOT NULL,
    action TEXT NOT NULL,
    result TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (session_id, action)
);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resources (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,             -- line | counselling | legal | medical | child
    area TEXT NOT NULL,
    phone TEXT,
    sms TEXT,
    hours TEXT,
    note TEXT
);
"""


def init():
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    config.EVIDENCE_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(config.DB_PATH)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()
    with DB() as db:
        if not db.one("SELECT 1 FROM ngos LIMIT 1"):
            seed(db)


def seed(db):
    from .security import hash_pin  # local import avoids a cycle
    ts = now_iso()
    old = (now() - timedelta(hours=30)).isoformat()
    ngos = [
        # name, area, beds_free, beds_total, accepts_children, phone, updated_at
        ("Ikhaya Safe House", "Soweto", 6, 12, 1, "+27110000001", ts),
        ("Siyakhana Shelter", "Alexandra", 3, 8, 1, "+27110000002", ts),
        ("Thokozani House", "Tembisa", 2, 6, 0, "+27110000003", ts),
        ("Lerato Family Centre", "Soweto", 0, 10, 1, "+27110000004", old),
        ("Masakhane Haven", "Tembisa", 8, 14, 1, "+27110000005", ts),
    ]
    for n in ngos:
        db.execute("INSERT INTO ngos(name, area, beds_free, beds_total, accepts_children, phone, updated_at) "
                   "VALUES (?,?,?,?,?,?,?)", n)

    staff = [
        # username, name, role, org, ngo_id, pin
        ("desk", "Responder Desk", "responder", "Khusela Response Desk", None, "11111"),
        ("ikhaya", "Nomsa (Ikhaya intake)", "shelter", "Ikhaya Safe House", 1, "22222"),
        ("siyakhana", "Thabo (Siyakhana intake)", "shelter", "Siyakhana Shelter", 2, "33333"),
        ("masakhane", "Precious (Masakhane intake)", "shelter", "Masakhane Haven", 5, "33334"),
        ("caseworker", "Zanele Dlamini (Caseworker)", "caseworker", "Ikhaya Safe House", 1, "44444"),
        ("caseworker2", "Pieter Botha (Caseworker)", "caseworker", "Masakhane Haven", 5, "44445"),
        ("lawyer", "Adv. Lindiwe Khumalo", "partner", "Legal Aid (demo)", None, "55555"),
        ("police", "Sgt. N. Mokoena", "verifier", "SAPS Moroka (demo)", None, "66666"),
    ]
    for username, name, role, org, ngo_id, pin in staff:
        h, s = hash_pin(pin)
        db.execute("INSERT INTO staff(username, name, role, org_name, ngo_id, pin_hash, pin_salt) "
                   "VALUES (?,?,?,?,?,?,?)", (username, name, role, org, ngo_id, h, s))

    resources = [
        ("GBV Command Centre", "line", "National", "0800428428", "31531", "24 hours",
         "Social workers, counselling, referrals to SAPS. SMS 'help' to 31531 (persons with disabilities)."),
        ("GBV Command Centre — Please Call Me", "line", "National", "*120*7867#", None, "24 hours",
         "Dial to request a call-back with no airtime."),
        ("Childline South Africa", "child", "National", "0800055555", None, "24 hours",
         "Free and confidential help for children."),
        ("Women Abuse Helpline", "line", "National", "0800150150", None, "24 hours", "Counselling and support."),
        ("SAPS Emergency", "line", "National", "10111", None, "24 hours", "Police emergency."),
        ("Ambulance (EMS)", "medical", "National", "10177", None, "24 hours", "Medical emergency."),
        ("Mobile emergency number", "line", "National", "112", None, "24 hours", "Works from any mobile phone."),
        ("Soweto Counselling Circle (demo)", "counselling", "Soweto", "+27110000011", None, "Mon–Fri 08:00–17:00",
         "Free trauma counselling. Demo listing."),
        ("Alex Women's Legal Desk (demo)", "legal", "Alexandra", "+27110000012", None, "Mon–Fri 09:00–16:00",
         "Protection orders, maintenance, custody. Demo listing."),
        ("Tembisa Care Clinic (demo)", "medical", "Tembisa", "+27110000013", None, "24 hours",
         "Medical care after assault, forensic exam. Demo listing."),
        ("Legal Aid South Africa Advice Line", "legal", "National", "0800110110", None, "Mon–Fri",
         "Free legal advice."),
    ]
    for r in resources:
        db.execute("INSERT INTO resources(name, kind, area, phone, sms, hours, note) VALUES (?,?,?,?,?,?,?)", r)

    pub = (Path(__file__).parent / "demo_keys" / "vault_public.jwk").read_text()
    db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('vault_public_jwk', ?)", (pub,))
    db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES ('vault_is_demo', '1')")


def get_setting(db, key, default=None):
    row = db.one("SELECT value FROM settings WHERE key=?", (key,))
    return row["value"] if row else default


def set_setting(db, key, value):
    db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES (?,?)",
               (key, value if isinstance(value, str) else json.dumps(value)))
