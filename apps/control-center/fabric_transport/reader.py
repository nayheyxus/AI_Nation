"""Bounded response reading and the test-owned fake OpenAI-compatible server.

read_response() is the ONLY place bytes move from a socket into accounting:
it honours accumulator.read_hint() before every read (a hint of 0 stops all
further reads, including drain-on-abort), never buffers a whole body, and
closes the response on every exit path. BoundedStreamServer exists solely for
tests in this slice: loopback-only, OS-assigned port, disabled redirects,
cancellation-aware per-connection sockets. It is NOT an application listener,
daemon or plugin system and is torn down by its context manager.
"""
from __future__ import annotations

import json
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable

from fabric.bounded import BodyAccumulator, StreamAccumulator

# ---- bounded reading ---------------------------------------------------------


READ_POLL_SECONDS = 2.0


def narrow_socket_timeout(response: Any, seconds: float) -> None:
    """Best-effort shrink of the blocked-read timeout to the poll interval.

    Without this, a peer that stalls mid-body hides cancellation (and the
    between-reads deadline check) until the full remaining attempt deadline
    expires, because the socket read is blocked with the original timeout.
    No-op when the urllib wrapper chain is unavailable (e.g. test doubles).
    """
    fp = getattr(response, "fp", None)
    raw = getattr(fp, "raw", None) if fp is not None else None
    sock = getattr(raw, "_sock", None) if raw is not None else None
    if sock is None:
        return
    try:
        current = sock.gettimeout()
        if current is None or current > seconds:
            sock.settimeout(seconds)
    except (OSError, ValueError):
        pass


def read_response(response: Any, accumulator: BodyAccumulator | StreamAccumulator,
                  *, cancelled: Callable[[], bool],
                  on_timeout: Callable[[], None], on_cancel: Callable[[], None],
                  deadline_exceeded: Callable[[], bool] | None = None,
                  poll_seconds: float | None = None,
                  deadline_ts: float | None = None) -> dict:
    """Read the HTTP body into the accumulator; never exceed its caps.

    read_size = accumulator.read_hint() before every read; 0 stops reading.
    deadline_exceeded (when given) enforces the caller's TOTAL deadline between
    reads, so a slow drip cannot extend the attempt indefinitely even when no
    single read blocks long enough to hit the socket timeout. Deadline expiry
    and in-flight cancellation are translated into the accumulator's
    transport-side interrupt states; the response is closed here.

    When poll_seconds is supplied (with deadline_exceeded), a read timeout that
    is shorter than the total deadline is treated as a poll point: the loop
    re-checks cancellation and the deadline at the top instead of ending the
    attempt, so in-flight cancellation remains effective while the peer stalls
    with substantial deadline time remaining. Only the total deadline or the
    cancellation signal terminates the attempt.

    The caller's total deadline also bounds each blocking read: poll mode
    narrows the socket timeout to min(poll_seconds, time remaining to the
    total deadline) before every read, so a read issued just before expiry
    wakes at the deadline instead of a full poll later, and the attempt ends
    within the caller's deadline allowance (timeout_s + 1 s at the node
    boundary). This tightens the previous poll-only bound; nothing else
    changes at a poll point.

    Each read uses read1(size) when the response offers it (every urllib
    HTTPResponse does): at most one call into the buffered stream, and any
    bytes already buffered are returned before that call. A read that times
    out therefore consumes nothing and strands nothing, and after the poll
    point the SAME response continues exactly where the peer paused. The raw
    socket layer latches _timeout_occurred after a timed-out read and refuses
    further reads; _recover_poll_timeout() clears that latch ONLY at poll
    points (poll mode active, latch present, timeout re-narrowed first), so
    ordinary transport errors keep ending the attempt as TRANSPORT_FAILED.
    """
    poll_s = poll_seconds if (poll_seconds is not None
                              and deadline_exceeded is not None) else None
    try:
        while True:
            if deadline_exceeded is not None and deadline_exceeded():
                on_timeout()
                if not accumulator.aborted:
                    accumulator.interrupt("TIMEOUT")
                break
            size = accumulator.read_hint()
            if size == 0:
                if not accumulator.aborted:
                    accumulator.interrupt("INTERRUPTED")
                break
            if poll_s is not None:
                # Bound this blocking read by BOTH the poll interval and the
                # time remaining to the total deadline: a read issued just
                # before expiry wakes at the deadline, not a full poll later.
                if deadline_ts is None:
                    remaining = poll_s
                else:
                    remaining = min(poll_s, deadline_ts - time.monotonic())
                    if remaining <= 0.0:
                        on_timeout()
                        if not accumulator.aborted:
                            accumulator.interrupt("TIMEOUT")
                        break
                narrow_socket_timeout(response, remaining)
            try:
                read_once = getattr(response, "read1", None)
                chunk = read_once(size) if read_once is not None else response.read(size)
            except TimeoutError:
                if poll_s is not None:
                    if deadline_exceeded():
                        on_timeout()
                        if not accumulator.aborted:
                            accumulator.interrupt("TIMEOUT")
                        break
                    if cancelled():
                        on_cancel()
                        if not accumulator.aborted:
                            accumulator.interrupt("CANCELLED")
                        break
                    _recover_poll_timeout(response, poll_s)
                    continue          # poll point: peer still stalled; re-check at loop top
                on_timeout()
                if not accumulator.aborted:
                    accumulator.interrupt("TIMEOUT")
                break
            except OSError as exc:
                if poll_s is not None and _refused_timed_out_read(response, exc):
                    # The buffered raw layer is still refusing reads after the
                    # previous poll timeout; that is a recoverable poll point,
                    # not a broken connection.
                    if deadline_exceeded():
                        on_timeout()
                        if not accumulator.aborted:
                            accumulator.interrupt("TIMEOUT")
                        break
                    if cancelled():
                        on_cancel()
                        if not accumulator.aborted:
                            accumulator.interrupt("CANCELLED")
                        break
                    _recover_poll_timeout(response, poll_s)
                    continue
                on_timeout()
                if not accumulator.aborted:
                    accumulator.interrupt("TRANSPORT_FAILED")
                break
            if not chunk:
                break
            accumulator.feed(chunk)
            if accumulator.aborted:
                break
            if cancelled():
                on_cancel()
                if not accumulator.aborted:
                    accumulator.interrupt("CANCELLED")
                break
        return accumulator.eof()   # both accumulator classes report honestly when aborted
    finally:
        close_quietly(response)


def _refused_timed_out_read(response: Any, exc: OSError) -> bool:
    """True when an OSError is the buffered layer refusing a read because the
    previous poll-timeout read latched the raw socket (never a genuine
    connection error, which carries a different message and no latch)."""
    if "timed out object" not in str(exc):
        return False
    fp = getattr(response, "fp", None)
    raw = getattr(fp, "raw", None) if fp is not None else None
    return bool(getattr(raw, "_timeout_occurred", False))


def _recover_poll_timeout(response: Any, poll_seconds: float) -> None:
    """Clear the raw socket layer's refused-read latch at a poll point.

    Not a blind reset: reached only in poll mode after a read that timed out
    or was refused following a timeout, and only when the latch is present.
    The socket timeout is re-narrowed BEFORE the latch clears, so the next
    read is again a bounded poll rather than a block to the full deadline.
    Byte safety comes from the read primitive above: read1() surfaces a poll
    timeout only when its single raw call consumed nothing (and raises before
    touching already-buffered bytes), so resuming here neither loses nor
    duplicates anything the peer already sent.
    """
    fp = getattr(response, "fp", None)
    raw = getattr(fp, "raw", None) if fp is not None else None
    if raw is None or not getattr(raw, "_timeout_occurred", False):
        return
    sock = getattr(raw, "_sock", None)
    if sock is not None:
        try:
            current = sock.gettimeout()
            if current is None or current > poll_seconds:
                sock.settimeout(poll_seconds)
        except (OSError, ValueError):
            pass
    try:
        raw._timeout_occurred = False
    except Exception:            # exotic wrappers may expose a read-only attr
        pass


def close_quietly(response: Any) -> None:
    try:
        response.close()
    except Exception:
        pass


def _peer_gone(connection: Any) -> bool:
    """True if the test client closed its socket (EOF peek); used only to stop
    scripted stalls early so teardown stays fast. Test-server helper only."""
    try:
        import select
        readable, _, _ = select.select([connection], [], [], 0)
        if not readable:
            return False
        return connection.recv(1, socket.MSG_PEEK) == b""
    except (OSError, ValueError):
        return True


# ---- test-only fake server ---------------------------------------------------

_CONTENT_TYPE_JSON = "application/json"
_SSE_TYPE = "text/event-stream"


class _Script:
    def __init__(self, status=200, headers=None, chunks=(), stall_after=None,
                 stall_seconds=30.0, stall_every=0.0, hold_seconds=0.0):
        self.status = status
        self.headers = headers or {}
        self.chunks = list(chunks)
        self.stall_after = stall_after
        self.stall_seconds = stall_seconds
        self.stall_every = stall_every
        self.hold_seconds = hold_seconds
        self.requests: list[dict] = []
        self.dropped: list[str] = []
        self.lock = threading.Lock()

    def record(self, body: bytes, headers) -> None:
        with self.lock:
            self.requests.append({"body": body, "headers": dict(headers)})


def make_script(obj: dict, *, stream: bool, status=200, usage=None) -> _Script:
    """Standard complete chat response, streaming or not."""
    if stream:
        first = {"model": obj.get("model", "fake"), "choices": [
            {"index": 0, "delta": {"content": "Hello"}, "finish_reason": None}]}
        last = {"model": obj.get("model", "fake"), "choices": [
            {"index": 0, "delta": {}, "finish_reason": "stop"}]}
        if usage is not None:
            last["usage"] = usage
        payload = (b"data: " + json.dumps(first).encode() + b"\n\n"
                   b"data: " + json.dumps(last).encode() + b"\n\n"
                   b"data: [DONE]\n\n")
        return _Script(status=status, headers={"Content-Type": _SSE_TYPE}, chunks=[payload])
    doc = dict(obj)
    if usage is not None:
        doc["usage"] = usage
    return _Script(status=status, headers={"Content-Type": _CONTENT_TYPE_JSON},
                   chunks=[json.dumps(doc).encode()])


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "BoundedStreamServer/0"

    def log_message(self, *args):  # tests stay quiet
        pass

    def do_POST(self):
        server: BoundedStreamServer = self.server  # type: ignore[assignment]
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        script = server.script
        script.record(body, self.headers)
        if script.hold_seconds > 0:
            # Delay before headers: exercises deadline expiry during connection
            # and header handling (drain loops below must still honour it).
            self.connection.settimeout(0.05)
            import time
            deadline = _now() + script.hold_seconds
            while (_now() < deadline and not server.cancel_event.is_set()
                   and not _peer_gone(self.connection)):
                time.sleep(0.01)
            if server.cancel_event.is_set():
                self.connection.close()
                script.dropped.append("held-connection-cancelled")
                return
        try:
            self.send_response(script.status)
            for key, value in script.headers.items():
                self.send_header(key, value)
            self.send_header("Content-Length", str(sum(len(c) for c in script.chunks)))
            self.end_headers()
            for i, chunk in enumerate(script.chunks):
                if server.cancel_event.is_set():
                    self.connection.close()
                    script.dropped.append("client-cancelled-mid-body")
                    return
                if script.stall_every > 0:
                    import time
                    deadline = _now() + script.stall_every
                    while (_now() < deadline and not server.cancel_event.is_set()
                           and not _peer_gone(self.connection)):
                        time.sleep(0.01)
                    if _peer_gone(self.connection) and "peer-gone-detected" not in script.dropped:
                        script.dropped.append("peer-gone-detected")
                if script.stall_after is not None and i == script.stall_after:
                    import time
                    deadline = _now() + script.stall_seconds
                    while (_now() < deadline and not server.cancel_event.is_set()
                           and not _peer_gone(self.connection)):
                        time.sleep(0.01)
                    if _peer_gone(self.connection) and "peer-gone-detected" not in script.dropped:
                        script.dropped.append("peer-gone-detected")
                try:
                    self.wfile.write(chunk)
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    script.dropped.append("write-failed")
                    return
        except OSError:
            script.dropped.append("write-failed")


def _now() -> float:
    import time
    return time.monotonic()


class BoundedStreamServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, script: _Script):
        super().__init__(("127.0.0.1", 0), _Handler)
        self.script = script
        self.cancel_event = threading.Event()
        self.connections_opened = 0
        self.connections_closed = 0
        self._conn_lock = threading.Lock()

    def get_request(self):
        conn, addr = super().get_request()
        with self._conn_lock:
            self.connections_opened += 1
        return conn, addr

    def close_request(self, request):
        with self._conn_lock:
            self.connections_closed += 1
        super().close_request(request)

    @property
    def url(self) -> str:
        host, port = self.server_address[:2]
        return f"http://{host}:{port}/chat/completions"


class FakeWorkerServer:
    """Owns server + script; context manager closes everything at teardown."""

    def __init__(self, script: _Script):
        self.script = script
        self._server = BoundedStreamServer(script)
        self._thread = threading.Thread(target=self._server.serve_forever,
                                        kwargs={"poll_interval": 0.02}, daemon=True)
        self._thread.start()

    @property
    def url(self) -> str:
        return self._server.url

    def cancel_signal(self):
        return self._server.cancel_event

    def close(self) -> None:
        self.cancel_signal().set()
        try:
            self._server.shutdown()
        finally:
            self._server.server_close()
            self._thread.join(timeout=5)

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()
        return False
