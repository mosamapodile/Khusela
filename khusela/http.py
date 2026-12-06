"""A very small HTTP framework on top of the standard library.

Handlers receive a Request and return a Response (or a dict, which becomes JSON).
Raise HTTPError to send an error with a message.
"""
import json
import mimetypes
import re
import traceback
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

from . import config

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("image/svg+xml", ".svg")

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(self), microphone=(self), geolocation=(self)",
    "Content-Security-Policy": (
        "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; "
        "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; "
        "frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    ),
}


class HTTPError(Exception):
    def __init__(self, status, message, code=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.code = code or "error"


class Request:
    def __init__(self, handler, method, path, query, body_bytes, params):
        self.handler = handler
        self.method = method
        self.path = path
        self.query = query
        self.params = params
        self.headers = handler.headers
        self._body = body_bytes
        self._json = None
        self.user = None
        self.staff = None

    @property
    def json(self):
        if self._json is None:
            if not self._body:
                self._json = {}
            else:
                try:
                    self._json = json.loads(self._body.decode("utf-8"))
                except (ValueError, UnicodeDecodeError):
                    raise HTTPError(400, "Invalid JSON body")
                if not isinstance(self._json, dict):
                    raise HTTPError(400, "JSON body must be an object")
        return self._json

    @property
    def form(self):
        parsed = parse_qs(self._body.decode("utf-8", "replace"), keep_blank_values=True)
        return {k: v[0] for k, v in parsed.items()}

    def q(self, name, default=None):
        return self.query.get(name, [default])[0]

    def bearer(self):
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            return auth[7:].strip()
        return None


class Response:
    def __init__(self, body=b"", status=200, content_type="application/json", headers=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, default=str).encode("utf-8")
            content_type = "application/json; charset=utf-8"
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.body = body
        self.status = status
        self.content_type = content_type
        self.headers = headers or {}


class Router:
    def __init__(self):
        self.routes = []

    def add(self, method, pattern, func):
        regex = "^" + re.sub(r"<(\w+)>", r"(?P<\1>[^/]+)", pattern) + "$"
        self.routes.append((method, re.compile(regex), func))

    def route(self, method, pattern):
        def deco(func):
            self.add(method, pattern, func)
            return func
        return deco

    def match(self, method, path):
        allowed = False
        for m, regex, func in self.routes:
            found = regex.match(path)
            if found:
                if m == method:
                    return func, found.groupdict()
                allowed = True
        return (None, "method" if allowed else None)


def make_handler(router, static_routes):
    """static_routes: list of (url_prefix, directory, spa_index or None)."""

    class Handler(BaseHTTPRequestHandler):
        server_version = "Khusela/0.1"
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            # Never log USSD bodies or query strings (they can contain PINs).
            path = urlparse(self.path).path
            print(f"[http] {self.command} {path} -> {args[1] if len(args) > 1 else ''}")

        def _send(self, resp: Response):
            self.send_response(resp.status)
            self.send_header("Content-Type", resp.content_type)
            self.send_header("Content-Length", str(len(resp.body)))
            for k, v in SECURITY_HEADERS.items():
                self.send_header(k, v)
            for k, v in resp.headers.items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(resp.body)

        def _dispatch(self, method):
            parsed = urlparse(self.path)
            path = parsed.path
            length = int(self.headers.get("Content-Length") or 0)
            if length > 8 * 1024 * 1024:
                return self._send(Response({"error": "Payload too large"}, 413))
            body = self.rfile.read(length) if length else b""
            func, params = router.match(method, path)
            if func is None and params == "method":
                return self._send(Response({"error": "Method not allowed"}, 405))
            if func is None:
                if method in ("GET", "HEAD"):
                    return self._send(serve_static(path, static_routes))
                return self._send(Response({"error": "Not found"}, 404))
            req = Request(self, method, path, parse_qs(parsed.query), body, params)
            try:
                result = func(req, **params)
                if not isinstance(result, Response):
                    result = Response(result)
                if result.content_type.startswith("application/json"):
                    result.headers.setdefault("Cache-Control", "no-store")
                self._send(result)
            except HTTPError as e:
                self._send(Response({"error": e.message, "code": e.code}, e.status))
            except Exception:  # pragma: no cover - safety net
                traceback.print_exc()
                self._send(Response({"error": "Internal server error"}, 500))

        def do_GET(self):
            self._dispatch("GET")

        def do_HEAD(self):
            self._dispatch("GET")

        def do_POST(self):
            self._dispatch("POST")

        def do_DELETE(self):
            self._dispatch("DELETE")

    return Handler


def serve_static(path, static_routes):
    for prefix, directory, spa_index in static_routes:
        if path == prefix.rstrip("/") and prefix != "/":
            return Response(b"", 301, "text/plain", {"Location": prefix})
        if path.startswith(prefix):
            rel = path[len(prefix):] or "index.html"
            target = (directory / rel).resolve()
            if not str(target).startswith(str(directory.resolve())):
                return Response({"error": "Not found"}, 404)
            if target.is_dir():
                target = target / "index.html"
            if not target.exists():
                if spa_index:
                    target = directory / spa_index
                else:
                    continue
            ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json",
                                                       "application/manifest+json", "image/svg+xml"):
                ctype += "; charset=utf-8"
            headers = {"Cache-Control": "no-cache, must-revalidate"}
            if target.name == "sw.js":
                headers["Service-Worker-Allowed"] = prefix
            return Response(target.read_bytes(), 200, ctype, headers)
    return Response({"error": "Not found"}, 404)
