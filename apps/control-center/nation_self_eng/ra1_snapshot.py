"""Doctor RA-1 snapshot-only adapter. No acquire/release/lease capability.

Uses the existing RA-1 registry contract: actions=['snapshot'], kinds=[],
explicit nodes. Live secrets are never stored in this tree and are not minted
here. Operator provisioning is a separate reviewed step.
"""
from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path

from nation_self_eng.doctor_collect import ObservationOnlyViolation, SnapshotOnlyReservation

DOCTOR_KEY_ID = "doctor-x1"
DOCTOR_CLIENT_ID = "DOCTOR-X1"
DOCTOR_NODES = ("X1", "MSI", "DESKTOP", "MAC")
DOCTOR_ACTIONS = ("snapshot",)
DOCTOR_KINDS = ()
FORBIDDEN_KEY_IDS = frozenset({
    "reins-x1", "reins-msi", "reins-desktop", "reins-mac",
    "control-center-x1", "cc-x1", "control-center",
})
KEY_FILE_ENV = "AI_NATION_DOCTOR_RA1_KEY_FILE"
CC_KEY_FILE_ENV = "AI_NATION_RESERVATION_KEY_FILE"


def registry_entry_template():
    """Permission description only. No secret_hex."""
    return {
        "key_id": DOCTOR_KEY_ID,
        "client_id": DOCTOR_CLIENT_ID,
        "nodes": list(DOCTOR_NODES),
        "actions": list(DOCTOR_ACTIONS),
        "kinds": list(DOCTOR_KINDS),
    }


def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _refuse(name, *_a, **_k):
    raise ObservationOnlyViolation("Doctor RA-1 is snapshot-only; refused " + name)


class DoctorSnapshotAdapter:
    """Capability-minimized RA-1 view. Inner mutation client is not exposed."""

    __slots__ = ("_token",)

    def __init__(self, snapshot_fn, *, authority_id=None):
        if not callable(snapshot_fn):
            raise ObservationOnlyViolation("snapshot capability required")
        token = object()
        object.__setattr__(self, "_token", token)
        _SNAPSHOTS[token] = (snapshot_fn, authority_id)

    def snapshot(self, node):
        import node_reservation as nr
        node = nr.node_id(node)
        if node not in DOCTOR_NODES:
            raise ObservationOnlyViolation("node not in Doctor RA-1 scope")
        fn, _aid = _SNAPSHOTS.get(object.__getattribute__(self, "_token"), (None, None))
        if fn is None:
            raise ObservationOnlyViolation("snapshot capability unavailable")
        return fn(node)

    def read_reservation(self, node):
        node_id = node.get("node_id") if isinstance(node, dict) else node
        try:
            snap = self.snapshot(node_id)
        except ObservationOnlyViolation:
            raise
        except Exception as exc:
            return _fail_closed(exc)
        return _project(snap)

    def acquire(self, *a, **k):
        _refuse("acquire")

    def release(self, *a, **k):
        _refuse("release")

    def check(self, *a, **k):
        _refuse("check")

    def dispatch(self, *a, **k):
        _refuse("dispatch")

    def __getattr__(self, name):
        if name in {"_inner", "inner", "client", "__inner__"}:
            raise AttributeError(name)
        if name in {"acquire", "release", "check", "dispatch", "completed"}:
            return lambda *a, **k: _refuse(name)
        raise AttributeError(name)

    def __dir__(self):
        return ["snapshot", "read_reservation"]


_SNAPSHOTS = {}


def _fail_closed(exc):
    name = type(exc).__name__
    code = "AUTH_CONTEXT_MISSING" if name in (
        "ReservationBlocked", "ReservationUncertain", "FileNotFoundError",
        "ModuleNotFoundError", "ObservationOnlyViolation",
    ) else name
    return {
        "ra1_reachable": False,
        "authenticated_snapshot": False,
        "authority_id": None,
        "state": None,
        "reservation": None,
        "snapshot_at": None,
        "fail_closed": True,
        "uncertainty": code,
        "action": "snapshot_only",
        "code": "RA_UNAVAILABLE",
    }


def _project(snap):
    if not isinstance(snap, dict):
        return _fail_closed(ValueError("invalid snapshot"))
    record = snap.get("reservation")
    phase = record.get("phase") if isinstance(record, dict) else None
    return {
        "ra1_reachable": True,
        "authenticated_snapshot": True,
        "authority_id": snap.get("authority_id"),
        "state": phase if record is not None else None,
        "reservation": "held" if record is not None else None,
        "snapshot_at": _now(),
        "fail_closed": False,
        "uncertainty": None,
        "action": "snapshot_only",
        "code": None,
    }


def _load_credential_file(path):
    import reservation_remote as wire
    raw = wire.external_json(path)
    record = wire.credential_record(raw)
    if record["key_id"] in FORBIDDEN_KEY_IDS or record["key_id"] != DOCTOR_KEY_ID:
        raise ObservationOnlyViolation("Doctor must not load a non-doctor RA-1 identity")
    if record["client_id"] != DOCTOR_CLIENT_ID:
        raise ObservationOnlyViolation("Doctor RA-1 client_id mismatch")
    return raw


def load_adapter(*, snapshot_fn=None, key_file=None, url=None, authority_id=None):
    """Build a snapshot-only adapter. Does not mint or write credentials."""
    if snapshot_fn is not None:
        return DoctorSnapshotAdapter(snapshot_fn, authority_id=authority_id)
    key_file = key_file or os.environ.get(KEY_FILE_ENV)
    if not key_file:
        raise ObservationOnlyViolation("AI_NATION_DOCTOR_RA1_KEY_FILE missing")
    cc_file = os.environ.get(CC_KEY_FILE_ENV)
    if cc_file:
        try:
            if Path(key_file).resolve() == Path(cc_file).resolve():
                raise ObservationOnlyViolation("Doctor must not reuse Control Center RA-1 credential file")
        except OSError:
            pass
    raw = _load_credential_file(key_file)
    url = url or os.environ.get("AI_NATION_RESERVATION_URL")
    authority_id = authority_id or os.environ.get("AI_NATION_RESERVATION_AUTHORITY_ID")
    if not url or not authority_id:
        raise ObservationOnlyViolation("RA-1 URL/authority_id missing")
    import reservation_remote as wire
    allow_http = os.environ.get("AI_NATION_RESERVATION_TEST_HTTP") == "1"
    remote = wire.RemoteStore(url, raw, authority_id,
                              timeout=float(os.environ.get("AI_NATION_RESERVATION_TIMEOUT_S", "3")),
                              ca_file=os.environ.get("AI_NATION_RESERVATION_CA_FILE") or None,
                              allow_loopback_http=allow_http)
    wrapped = SnapshotOnlyReservation(remote)
    return DoctorSnapshotAdapter(wrapped.snapshot, authority_id=authority_id)


def doctor_reservation_read(node, *, adapter=None):
    try:
        adapter = adapter or load_adapter()
        return adapter.read_reservation(node)
    except ObservationOnlyViolation as exc:
        return _fail_closed(exc)
    except Exception as exc:
        return _fail_closed(exc)
