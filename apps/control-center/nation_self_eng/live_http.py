"""Bounded HTTP helper for Doctor R0.2 live collectors. GET-first; optional tiny POST."""
from __future__ import annotations

import json
import socket
import urllib.error
import urllib.request

MAX_BODY = 65536
DEFAULT_TIMEOUT = 5.0
READ_CHUNK = 4096


class LiveHttpError(Exception):
    def __init__(self, code, detail=""):
        super().__init__(code if not detail else f"{code}: {detail}")
        self.code = code
        self.detail = detail


def _read_bounded(response, max_body=MAX_BODY):
    chunks, total = [], 0
    while True:
        chunk = response.read(READ_CHUNK)
        if not chunk:
            break
        total += len(chunk)
        if total > max_body:
            raise LiveHttpError("BODY_TOO_LARGE", str(total))
        chunks.append(chunk)
    return b"".join(chunks)


class HttpTransport:
    """Default transport. Tests inject a fake with the same get/post_json surface."""

    def get(self, url, *, timeout=DEFAULT_TIMEOUT, headers=None, max_body=MAX_BODY):
        return _exchange("GET", url, timeout=timeout, headers=headers, max_body=max_body)

    def post_json(self, url, payload, *, timeout=DEFAULT_TIMEOUT, headers=None, max_body=MAX_BODY):
        return _exchange("POST", url, timeout=timeout, headers=headers, max_body=max_body, payload=payload)


def _exchange(method, url, *, timeout, headers, max_body, payload=None):
    if method not in {"GET", "POST"}:
        raise LiveHttpError("METHOD_DENIED", method)
    hdrs = {"Accept": "application/json"}
    if headers:
        hdrs.update({k: v for k, v in headers.items() if k.lower() != "authorization" or v})
    data = None
    if payload is not None:
        if method != "POST":
            raise LiveHttpError("POST_REQUIRED_FOR_BODY")
        hdrs["Content-Type"] = "application/json"
        data = json.dumps(payload, ensure_ascii=True).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(request, timeout=float(timeout)) as response:
            status = getattr(response, "status", None) or response.getcode()
            raw = _read_bounded(response, max_body=max_body)
    except urllib.error.HTTPError as exc:
        try:
            raw = _read_bounded(exc, max_body=max_body)
        except Exception:
            raw = b""
        return {"status": int(exc.code), "body": _decode(raw), "error": f"HTTP_{exc.code}"}
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"status": 0, "body": None, "error": f"{type(exc).__name__}"}
    return {"status": int(status), "body": _decode(raw), "error": None}


def _decode(raw):
    if not raw:
        return None
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
        return {"_raw": raw.decode("utf-8", errors="replace")[:400]}


def tcp_open(host, port, timeout=2.0):
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True
    except OSError:
        return False


def local_lan_ipv4():
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("127.0.0.1", 80))
        return sock.getsockname()[0]
    except OSError:
        return None
    finally:
        sock.close()
