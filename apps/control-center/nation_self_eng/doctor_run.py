"""Operator-triggered read-only Doctor checkup job.

One run at a time. No retries, no schedule, no repair.
Invokes the fleet collectors and classifier through an injectable runner.
"""
from __future__ import annotations

import re
import secrets
import threading
import traceback
from datetime import datetime, timezone

IDLE = "IDLE"
QUEUED = "QUEUED"
RUNNING = "RUNNING"
COMPLETE = "COMPLETE"
ERROR = "ERROR"
ACTIVE = (QUEUED, RUNNING)

ERROR_RUN_FAILED = "DOCTOR_RUN_FAILED"
ERROR_THREAD_START = "THREAD_START_FAILED"


class DoctorAlreadyRunning(RuntimeError):
    def __init__(self, run_id, state):
        super().__init__("DOCTOR_ALREADY_RUNNING")
        self.run_id = run_id
        self.state = state
        self.code = "DOCTOR_ALREADY_RUNNING"


def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


MAX_ERROR_MESSAGE = 160

# Order matters: URLs before paths, bearer before key/value, credentials
# before the generic long-token rules. Every rule runs on the single line that
# is kept; truncation happens only after redaction.
_SENSITIVE_KEY = (
    r"(?:[A-Za-z0-9_.-]*?(?:password|passwd|pwd|token|api[_-]?key|apikey|secret"
    r"|credentials?|authorization)[A-Za-z0-9_.-]*|auth)"
)
_QUOTED_PATH_BODY = r"(?:[A-Za-z]:[\\/]|\\\\|/)"
_REDACTIONS = (
    (re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://[^\s'\"<>]+"), "<url>"),
    # Quoted absolute paths may contain spaces: replace the whole quoted path.
    (re.compile(r"(?P<q>[\"'])" + _QUOTED_PATH_BODY + r"[^\"']*(?P=q)"), "<path>"),
    (re.compile(r"\\\\[^\s'\"<>]+"), "<path>"),
    (re.compile(r"\b[A-Za-z]:[\\/][^\s'\"<>]*"), "<path>"),
    (re.compile(r"(?<![\w.:/\\<>-])/[^\s/'\"<>]+(?:/[^\s/'\"<>]*)*"), "<path>"),
    (re.compile(r"(?i)\b(bearer|basic)\s+[^\s'\",;]+"), r"\1 <redacted>"),
    # key=value, key="value", key='value', "key":"value", 'key':'value', key: value
    (re.compile(r"(?i)(?P<kq>[\"']?)\b(?P<key>" + _SENSITIVE_KEY + r")\b(?P=kq)"
                r"(?P<sep>\s*[:=]\s*)(?!(?:bearer|basic)\s+<redacted>)"
                r"(?:\"(?:[^\"\\]|\\.)*\"?|'(?:[^'\\]|\\.)*'?|[^\s,;}\])]+)"),
     r"\g<kq>\g<key>\g<kq>\g<sep><redacted>"),
    (re.compile(r"\bsk-[A-Za-z0-9_-]{6,}"), "<redacted>"),
    (re.compile(r"\b[0-9a-fA-F]{16,}\b"), "<hex>"),
    (re.compile(r"\b[A-Za-z0-9_\-+/=]{40,}\b"), "<redacted>"),
)


def sanitize_error_message(exc):
    """One line, <=160 chars, no paths/URLs/tokens/credentials/long hex. Never a traceback."""
    try:
        text = str(exc)
    except Exception:  # noqa: BLE001 - a broken __str__ must not hide the failure
        text = ""
    text = (text.splitlines() or [""])[0] if text else ""
    for pattern, repl in _REDACTIONS:
        text = pattern.sub(repl, text)
    text = " ".join(text.split())
    if len(text) > MAX_ERROR_MESSAGE:
        text = text[: MAX_ERROR_MESSAGE - 1] + "\u2026"
    return text


def error_location(exc):
    """basename:function:line of the innermost frame that raised. Basename only."""
    frames = traceback.extract_tb(exc.__traceback__) if exc.__traceback__ is not None else []
    if not frames:
        return None
    last = frames[-1]
    base = re.split(r"[\\/]", last.filename or "?")[-1] or "?"  # Windows or POSIX, never a directory
    return "%s:%s:%s" % (base, last.name or "?", last.lineno or 0)


def default_runner():
    from nation_self_eng.doctor_remediation import get_service
    return get_service().checkup()


class DoctorRunController:
    def __init__(self, runner=None, clock=_now, thread_factory=None):
        self._runner = runner or default_runner
        self._clock = clock
        self._thread_factory = thread_factory or threading.Thread
        self._lock = threading.Lock()
        self._thread = None
        self.state = IDLE
        self.run_id = None
        self.started_at = None
        self.completed_at = None
        self.error_code = None
        self.error_type = None
        self.error_location = None
        self.error_message = None
        self._last_report = None
        self._last_report_run_id = None
        self._last_report_completed_at = None

    def snapshot(self, *, include_report=False):
        with self._lock:
            return self._unlocked_snapshot(include_report=include_report)

    def latest_report(self):
        with self._lock:
            return self._last_report

    def record_remediation_checkup(self, report):
        """Publish the completed fresh checkup from an explicit Doctor action."""
        with self._lock:
            self._last_report = report
            self._last_report_run_id = report["remediation_run_id"]
            self._last_report_completed_at = self._clock()
            if self.state not in ACTIVE:
                self.state = COMPLETE
                self.run_id = self._last_report_run_id
                self.completed_at = self._last_report_completed_at
                self.error_code = self.error_type = None
                self.error_location = self.error_message = None

    def start(self):
        with self._lock:
            if self.state in ACTIVE:
                raise DoctorAlreadyRunning(self.run_id, self.state)
            self.state = QUEUED
            self.run_id = "docr-" + secrets.token_hex(8)
            self.started_at = self._clock()
            self.completed_at = None
            self.error_code = None
            self.error_type = None
            self.error_location = None
            self.error_message = None
            thread = self._thread_factory(target=self._worker, name="doctor-checkup", daemon=True)
            self._thread = thread
            snap = self._unlocked_snapshot()
        try:
            thread.start()
        except Exception as exc:
            with self._lock:
                self.state = ERROR
                self.completed_at = self._clock()
                self.error_code = ERROR_THREAD_START
                self.error_type = type(exc).__name__
                self.error_location = error_location(exc)
                self.error_message = sanitize_error_message(exc)
                self._thread = None
                snap = self._unlocked_snapshot()
        return snap

    def _unlocked_snapshot(self, include_report=False):
        observed = None
        if isinstance(self._last_report, dict):
            observed = self._last_report.get("observed_at")
        data = {
            "state": self.state,
            "run_id": self.run_id,
            "started_at": self.started_at,
            "completed_at": self.completed_at,
            "error_code": self.error_code,
            "error_type": self.error_type,
            "error_location": self.error_location,
            "error_message": self.error_message,
            "latest_report_present": self._last_report is not None,
            "latest_report_observed_at": observed,
            "latest_report_run_id": self._last_report_run_id,
            "latest_report_completed_at": self._last_report_completed_at,
            "read_only": True,
            "repairs": False,
        }
        if include_report:
            data["latest_report"] = self._last_report
        return data

    def _worker(self):
        with self._lock:
            if self.state == QUEUED:
                self.state = RUNNING
        try:
            report = self._runner()
            if not isinstance(report, dict) or report.get("read_only") is not True:
                raise ValueError("doctor runner did not return a read-only report")
            with self._lock:
                finished = self._clock()
                self._last_report = report
                self._last_report_run_id = self.run_id
                self._last_report_completed_at = finished
                self.state = COMPLETE
                self.completed_at = finished
                self.error_code = None
                self.error_type = None
                self.error_location = None
                self.error_message = None
        except Exception as exc:
            location, message = error_location(exc), sanitize_error_message(exc)
            with self._lock:
                self.state = ERROR
                self.completed_at = self._clock()
                self.error_code = ERROR_RUN_FAILED
                self.error_type = type(exc).__name__
                self.error_location = location
                self.error_message = message

    def reset_for_tests(self):
        thread = None
        with self._lock:
            thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=5)
        with self._lock:
            self.state = IDLE
            self.run_id = None
            self.started_at = None
            self.completed_at = None
            self.error_code = None
            self.error_type = None
            self.error_location = None
            self.error_message = None
            self._last_report = None
            self._last_report_run_id = None
            self._last_report_completed_at = None
            self._thread = None


_controller = None
_controller_lock = threading.Lock()


def get_controller():
    global _controller
    with _controller_lock:
        if _controller is None:
            _controller = DoctorRunController()
        return _controller


def reset_controller_for_tests(runner=None, clock=_now, thread_factory=None):
    global _controller
    with _controller_lock:
        if _controller is not None:
            _controller.reset_for_tests()
        _controller = DoctorRunController(
            runner=runner, clock=clock, thread_factory=thread_factory
        )
        return _controller
