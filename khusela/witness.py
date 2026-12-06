"""Witness (Ufakazi): encrypted evidence recording.

The phone encrypts every chunk with AES-256-GCM using a per-session key, and wraps
that key with the vault's RSA-OAEP public key. This server only ever stores
ciphertext and hashes — it cannot play the recordings. Authorised staff decrypt in
their own browser with the vault private key.
"""
import base64
import hashlib
import secrets

from . import config
from .db import now_iso, rows
from .files import add_event
from .http import HTTPError

MAX_CHUNK_BYTES = 6 * 1024 * 1024


def start(db, user, kind, mime, wrapped_key, emergency_id=None):
    if kind not in ("audio", "video"):
        raise HTTPError(400, "kind must be audio or video")
    if not wrapped_key or len(wrapped_key) > 4096:
        raise HTTPError(400, "wrapped_key required")
    sid = "W-" + secrets.token_hex(8)
    db.execute("INSERT INTO witness_sessions(id, file_no, emergency_id, kind, mime, wrapped_key, started_at) "
               "VALUES (?,?,?,?,?,?,?)", (sid, user["file_no"], emergency_id, kind, (mime or "")[:100],
                                          wrapped_key, now_iso()))
    if emergency_id:
        db.execute("UPDATE emergencies SET witness_session=? WHERE id=? AND file_no=?",
                   (sid, emergency_id, user["file_no"]))
    add_event(db, user["file_no"], "WITNESS_STARTED", f"Witness started recording ({kind})",
              {"session": sid}, "survivor")
    return sid


def add_chunk(db, user, session_id, idx, iv, data_b64, sha256):
    w = db.one("SELECT * FROM witness_sessions WHERE id=? AND file_no=?", (session_id, user["file_no"]))
    if not w:
        raise HTTPError(404, "Recording not found")
    try:
        data = base64.b64decode(data_b64, validate=True)
        idx = int(idx)
    except Exception:
        raise HTTPError(400, "Bad chunk")
    if len(data) > MAX_CHUNK_BYTES:
        raise HTTPError(413, "Chunk too large")
    digest = hashlib.sha256(data).hexdigest()
    if sha256 and sha256 != digest:
        raise HTTPError(400, "Chunk hash mismatch", "hash_mismatch")
    if db.one("SELECT 1 FROM evidence_chunks WHERE session_id=? AND idx=?", (session_id, idx)):
        return digest  # retried upload – already stored
    folder = config.EVIDENCE_DIR / session_id
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{idx:05d}.bin"
    path.write_bytes(data)
    db.execute("INSERT INTO evidence_chunks(session_id, idx, iv, sha256, size, path, created_at) VALUES (?,?,?,?,?,?,?)",
               (session_id, idx, iv, digest, len(data), str(path), now_iso()))
    db.execute("UPDATE witness_sessions SET chunk_count=chunk_count+1, last_chunk_at=?, "
               "status=CASE WHEN status='sealed' THEN 'recording' ELSE status END WHERE id=?",
               (now_iso(), session_id))
    return digest


def seal(db, session_id, reason="stopped"):
    w = db.one("SELECT * FROM witness_sessions WHERE id=?", (session_id,))
    if not w:
        raise HTTPError(404, "Recording not found")
    hashes = [c["sha256"] for c in db.all("SELECT sha256 FROM evidence_chunks WHERE session_id=? ORDER BY idx",
                                           (session_id,))]
    seal_hash = hashlib.sha256("".join(hashes).encode()).hexdigest()
    db.execute("UPDATE witness_sessions SET status='sealed', seal_hash=?, sealed_at=? WHERE id=?",
               (seal_hash, now_iso(), session_id))
    add_event(db, w["file_no"], "WITNESS_SEALED",
              f"Witness recording sealed ({len(hashes)} part(s), {reason}). Fingerprint {seal_hash[:12]}…",
              {"session": session_id, "parts": len(hashes), "seal_hash": seal_hash})
    return seal_hash


def stop(db, user, session_id):
    w = db.one("SELECT * FROM witness_sessions WHERE id=? AND file_no=?", (session_id, user["file_no"]))
    if not w:
        raise HTTPError(404, "Recording not found")
    return seal(db, session_id, "stopped by survivor")


def export_for_staff(db, session_id):
    w = db.one("SELECT * FROM witness_sessions WHERE id=?", (session_id,))
    if not w:
        raise HTTPError(404, "Recording not found")
    chunks = []
    for c in db.all("SELECT * FROM evidence_chunks WHERE session_id=? ORDER BY idx", (session_id,)):
        try:
            with open(c["path"], "rb") as fh:
                data = fh.read()
        except OSError:
            continue
        chunks.append({"idx": c["idx"], "iv": c["iv"], "sha256": c["sha256"],
                       "verified": hashlib.sha256(data).hexdigest() == c["sha256"],
                       "data": base64.b64encode(data).decode()})
    return {"session": dict(w), "chunks": chunks}


def sessions_for_file(db, file_no):
    return rows(db.all("SELECT id, kind, mime, status, chunk_count, seal_hash, started_at, sealed_at "
                       "FROM witness_sessions WHERE file_no=? ORDER BY started_at DESC", (file_no,)))
