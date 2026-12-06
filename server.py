#!/usr/bin/env python3
"""Khusela MVP server.  Run:  python3 server.py

  /            landing page (links to everything)
  /app/        Khusela survivor app (PWA)
  /sim/        redirects to the Fast Dial mini-app (USSD demo network)
  /dashboard/  responder / shelter / caseworker / partner dashboard
  /ussd        Africa's Talking USSD callback
  /api/*       survivor app API
  /staff/*     dashboard API
"""
import sys
from http.server import ThreadingHTTPServer

from khusela import api, config, db, matching, staff, ussd
from khusela.http import Router, make_handler


def build_router():
    router = Router()
    router.add("POST", "/ussd", ussd.handle)
    router.add("GET", "/healthz", lambda req: {"ok": True, "service": "khusela"})
    api.register_routes(router)
    staff.register_routes(router)
    return router


def main():
    db.init()
    matching.start_worker()
    static = [
        ("/app/", config.WEB_DIR / "app", "index.html"),
        ("/dashboard/", config.WEB_DIR / "dashboard", "index.html"),
        ("/sim/", config.WEB_DIR / "sim", None),
        ("/", config.WEB_DIR / "home", None),
    ]
    handler = make_handler(build_router(), static)
    server = ThreadingHTTPServer((config.HOST, config.PORT), handler)
    print(f"""
  Khusela is running (build {config.BUILD}).
    Survivor app      http://localhost:{config.PORT}/app/
    Fast Dial (USSD)  http://localhost:{config.PORT}/app/#/dial
    Dashboard         http://localhost:{config.PORT}/dashboard/
    USSD callback     POST http://localhost:{config.PORT}/ussd
  Seeing an old version? Open http://localhost:{config.PORT}/app/reset.html
  SMS provider: {config.SMS_PROVIDER}   (Ctrl+C to stop)
""")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Khusela.")
        server.server_close()
        sys.exit(0)


if __name__ == "__main__":
    main()
