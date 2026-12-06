"""Runtime configuration. Reads environment variables, optionally from a .env file."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load_dotenv():
    env = ROOT / ".env"
    if not env.exists():
        return
    for line in env.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv()


def _int(name, default):
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


HOST = os.environ.get("KHUSELA_HOST", "0.0.0.0")
PORT = _int("KHUSELA_PORT", 8090)
DATA_DIR = Path(os.environ.get("KHUSELA_DATA_DIR", ROOT / "data"))
DB_PATH = DATA_DIR / "khusela.db"
EVIDENCE_DIR = DATA_DIR / "evidence"
WEB_DIR = ROOT / "web"

# USSD
ACTIVATION_CODE = os.environ.get("KHUSELA_ACTIVATION_CODE", "80080")
USSD_SERVICE_LABEL = os.environ.get("KHUSELA_USSD_LABEL", "*135#")

# People who receive alerts
RESPONDER_DESK_NUMBER = os.environ.get("KHUSELA_RESPONDER_NUMBER", "+27820000000")

# SMS provider: "console" (demo outbox only) or "africastalking"
SMS_PROVIDER = os.environ.get("KHUSELA_SMS_PROVIDER", "console")
AT_USERNAME = os.environ.get("AT_USERNAME", "sandbox")
AT_API_KEY = os.environ.get("AT_API_KEY", "")
AT_SENDER_ID = os.environ.get("AT_SENDER_ID", "")

# Matching (minutes / hours) — short defaults suit a live demo
WORKER_INTERVAL_SECONDS = _int("KHUSELA_WORKER_INTERVAL", 10)
NEEDS_PLACEMENT_MINUTES = _int("KHUSELA_NEEDS_PLACEMENT_MINUTES", 10)
DEFAULT_HOLD_HOURS = _int("KHUSELA_DEFAULT_HOLD_HOURS", 3)
STANDARD_SEARCH_WINDOW_HOURS = _int("KHUSELA_STANDARD_WINDOW_HOURS", 48)
WITNESS_SEAL_AFTER_SECONDS = _int("KHUSELA_WITNESS_SEAL_AFTER", 90)

# Security
SESSION_HOURS = _int("KHUSELA_SESSION_HOURS", 12)
MAX_PIN_ATTEMPTS = 5
LOCKOUT_MINUTES = 15

BUILD = "6"

AREAS = ["Soweto", "Alexandra", "Tembisa", "Other"]
LANGUAGES = ["en", "zu", "xh", "st", "af"]
