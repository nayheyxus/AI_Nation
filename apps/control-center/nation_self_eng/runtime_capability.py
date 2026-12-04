"""Doctor-only llama.cpp runtime capability attestation.

A binary is CUDA-capable only when `--list-devices` lists the configured
device *and* the probe exits 0. File name, build directory, compile success,
nvidia-smi, GPU inventory, and an open RPC port are never PASS.

Observation only. Never starts or stops workers. Never changes READY.

Lab contract reference: AI-NATION-ECOSYSTEM-LAB rpc_reliability/attestation.py
at 6cdadfa. This module is a standalone AI Nation port (no lab import).
"""
from __future__ import annotations

import hashlib
import os
import re
import subprocess
import sys
from datetime import datetime, timezone

PASS = "PASS"
FAIL = "FAIL"
UNKNOWN = "UNKNOWN"

REASON_PASS = "EXPECTED_DEVICE_PRESENT"
REASON_BINARY_MISSING = "BINARY_MISSING"
REASON_DEVICE_ABSENT = "EXPECTED_DEVICE_ABSENT"
REASON_MALFORMED = "MALFORMED_LIST_DEVICES"
REASON_TIMEOUT = "LIST_DEVICES_TIMEOUT"
REASON_PROBE_ERROR = "PROBE_ERROR"
REASON_NO_EVIDENCE = "NO_LIST_DEVICES_EVIDENCE"
REASON_NONZERO = "LIST_DEVICES_NONZERO_EXIT"
REASON_NOT_CONFIGURED = "LIST_DEVICES_BINARY_NOT_CONFIGURED"
REASON_NOT_LOCAL = "BINARY_NOT_LOCAL"
REASON_UNSAFE_PROBE = "UNSAFE_LIST_DEVICES_BINARY"
REASON_UNSUPPORTED = "LIST_DEVICES_UNSUPPORTED"
REASON_EXPECTED_NOT_CONFIGURED = "EXPECTED_DEVICE_NOT_CONFIGURED"

_DEVICE_LINE = re.compile(r"^\s*([A-Za-z]+)(\d+)\s*(?:\[[^\]]+\])?\s*:\s*(.+)$")
_MAX_OUTPUT = 65536
_TIMEOUT_S = 8.0
_UNSAFE_IMAGES = frozenset({
    "ggml-rpc-server.exe",
    "ggml-rpc-server",
    "rpc-server.exe",
    "rpc-server",
})
CREATE_NO_WINDOW = 0x08000000 if sys.platform == "win32" else 0


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _summary(text, limit=240):
    if not text:
        return ""
    compact = " ".join(str(text).split())
    return compact if len(compact) <= limit else compact[: limit - 3] + "..."


def parse_list_devices(text):
    """Parse llama.cpp --list-devices lines. Empty on garbage; never invents CUDA."""
    devices = []
    seen = set()
    for line in (text or "").splitlines():
        match = _DEVICE_LINE.match(line.rstrip())
        if not match:
            continue
        backend, idx, desc = match.group(1), int(match.group(2)), match.group(3).strip()
        device_id = "%s%s" % (backend, idx)
        if device_id in seen:
            continue
        seen.add(device_id)
        devices.append({"backend": backend, "index": idx, "id": device_id, "description": desc})
    return devices


def report(*, binary_path, binary_hash, invoked_at, expected_backend, expected_device_ids,
           discovered_backends, discovered_device_ids, raw_evidence_summary, result, reason_code,
           observed_at=None, age_s=None):
    return {
        "binary_path": binary_path,
        "binary_hash": binary_hash,
        "invoked_at": invoked_at,
        "expected_backend": expected_backend,
        "expected_device_ids": list(expected_device_ids),
        "discovered_backends": list(discovered_backends),
        "discovered_device_ids": list(discovered_device_ids),
        "raw_evidence_summary": raw_evidence_summary,
        "result": result,
        "reason_code": reason_code,
        "observed_at": observed_at or invoked_at,
        "age_s": age_s,
        "ok": result == PASS,
        "fail_closed": result != PASS,
    }


def sha256_file(path):
    digest = hashlib.sha256()
    try:
        with open(path, "rb") as handle:
            while True:
                chunk = handle.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
    except OSError:
        return None
    return "sha256:" + digest.hexdigest()


def classify_list_devices(stdout, *, expected_device_ids, expected_backend="CUDA",
                          binary_path="", binary_hash=None, invoked_at=None, returncode=0):
    invoked_at = invoked_at or _now()
    expected = tuple(d.strip() for d in (expected_device_ids or ()) if d and str(d).strip())
    devices = parse_list_devices(stdout)
    found_ids = tuple(d["id"] for d in devices)
    found_backends = tuple(sorted({d["backend"].upper() for d in devices}))
    summary = _summary(stdout)
    if not expected:
        return report(
            binary_path=binary_path, binary_hash=binary_hash, invoked_at=invoked_at,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=found_backends, discovered_device_ids=found_ids,
            raw_evidence_summary=summary, result=UNKNOWN,
            reason_code=REASON_EXPECTED_NOT_CONFIGURED,
        )
    if returncode not in (0, None):
        lower = (stdout or "").lower()
        if "unknown argument" in lower or "unrecognised" in lower or "unrecognized" in lower:
            reason = REASON_UNSUPPORTED
        else:
            reason = REASON_NONZERO
        return report(
            binary_path=binary_path, binary_hash=binary_hash, invoked_at=invoked_at,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=found_backends, discovered_device_ids=found_ids,
            raw_evidence_summary=summary, result=UNKNOWN, reason_code=reason,
        )
    if not found_ids:
        return report(
            binary_path=binary_path, binary_hash=binary_hash, invoked_at=invoked_at,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=found_backends, discovered_device_ids=found_ids,
            raw_evidence_summary=summary, result=UNKNOWN, reason_code=REASON_MALFORMED,
        )
    missing = [d for d in expected if d.upper() not in {i.upper() for i in found_ids}]
    if missing:
        return report(
            binary_path=binary_path, binary_hash=binary_hash, invoked_at=invoked_at,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=found_backends, discovered_device_ids=found_ids,
            raw_evidence_summary=summary, result=FAIL, reason_code=REASON_DEVICE_ABSENT,
        )
    return report(
        binary_path=binary_path, binary_hash=binary_hash, invoked_at=invoked_at,
        expected_backend=expected_backend, expected_device_ids=expected,
        discovered_backends=found_backends, discovered_device_ids=found_ids,
        raw_evidence_summary=summary, result=PASS, reason_code=REASON_PASS,
    )


def attest(*, binary_path, expected_device_ids, expected_backend="CUDA", probe=None,
           local=True, clock=_now):
    invoked = clock()
    expected = tuple(d.strip() for d in (expected_device_ids or ()) if d and str(d).strip())
    if not expected:
        return report(
            binary_path=binary_path or "", binary_hash=None, invoked_at=invoked,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=(), discovered_device_ids=(),
            raw_evidence_summary="", result=UNKNOWN,
            reason_code=REASON_EXPECTED_NOT_CONFIGURED,
        )
    if not local:
        # Fail closed before any filesystem, hash, or probe. R0 has no remote
        # execution path; a future remote adapter must be explicit and separate.
        return report(
            binary_path=binary_path or "", binary_hash=None, invoked_at=invoked,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=(), discovered_device_ids=(),
            raw_evidence_summary="node is not local to this Doctor collector; no remote probe",
            result=UNKNOWN, reason_code=REASON_NOT_LOCAL,
        )
    if not binary_path:
        return report(
            binary_path="", binary_hash=None, invoked_at=invoked,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=(), discovered_device_ids=(),
            raw_evidence_summary="", result=UNKNOWN, reason_code=REASON_NOT_CONFIGURED,
        )
    image = os.path.basename(str(binary_path)).lower()
    if image in _UNSAFE_IMAGES:
        return report(
            binary_path=binary_path, binary_hash=None, invoked_at=invoked,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=(), discovered_device_ids=(),
            raw_evidence_summary="ggml-rpc-server is not a list-and-exit binary; invoking it would start a sidecar",
            result=UNKNOWN, reason_code=REASON_UNSAFE_PROBE,
        )
    exists = probe.exists(binary_path) if probe is not None else os.path.isfile(binary_path)
    if not exists:
        return report(
            binary_path=binary_path, binary_hash=None, invoked_at=invoked,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=(), discovered_device_ids=(),
            raw_evidence_summary="", result=FAIL, reason_code=REASON_BINARY_MISSING,
        )
    digest = probe.digest(binary_path) if probe is not None else sha256_file(binary_path)
    outcome = probe.list_devices(binary_path) if probe is not None else _subprocess_list_devices(binary_path)
    if outcome.get("timed_out"):
        return report(
            binary_path=binary_path, binary_hash=digest, invoked_at=invoked,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=(), discovered_device_ids=(),
            raw_evidence_summary=_summary(outcome.get("error") or "timeout"),
            result=UNKNOWN, reason_code=REASON_TIMEOUT,
        )
    if outcome.get("error") and outcome.get("stdout") is None:
        return report(
            binary_path=binary_path, binary_hash=digest, invoked_at=invoked,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=(), discovered_device_ids=(),
            raw_evidence_summary=_summary(outcome.get("error")),
            result=UNKNOWN, reason_code=REASON_PROBE_ERROR,
        )
    stdout = outcome.get("stdout")
    if stdout is None:
        return report(
            binary_path=binary_path, binary_hash=digest, invoked_at=invoked,
            expected_backend=expected_backend, expected_device_ids=expected,
            discovered_backends=(), discovered_device_ids=(),
            raw_evidence_summary="", result=UNKNOWN, reason_code=REASON_NO_EVIDENCE,
        )
    return classify_list_devices(
        stdout, expected_device_ids=expected, expected_backend=expected_backend,
        binary_path=binary_path, binary_hash=digest, invoked_at=invoked,
        returncode=outcome.get("returncode", 0),
    )


def _subprocess_list_devices(binary_path):
    argv = [binary_path, "--list-devices"]
    try:
        completed = subprocess.run(
            argv,
            capture_output=True,
            timeout=_TIMEOUT_S,
            check=False,
            shell=False,
            creationflags=CREATE_NO_WINDOW,
        )
    except subprocess.TimeoutExpired:
        return {"stdout": None, "timed_out": True, "error": "timeout", "returncode": None}
    except OSError as exc:
        return {"stdout": None, "timed_out": False, "error": str(exc), "returncode": None}
    stdout = (completed.stdout or b"")[:_MAX_OUTPUT]
    stderr = (completed.stderr or b"")[:_MAX_OUTPUT]
    try:
        text = stdout.decode("utf-8", errors="replace")
        err = stderr.decode("utf-8", errors="replace")
    except Exception as exc:
        return {"stdout": None, "timed_out": False, "error": str(exc), "returncode": completed.returncode}
    combined = text if text.strip() else err
    return {
        "stdout": combined,
        "timed_out": False,
        "error": err if completed.returncode else None,
        "returncode": completed.returncode,
    }


class FakeProbe:
    """Offline adapter. Never launches a process."""

    def __init__(self, present=True, digest="sha256:deadbeef", stdout="", timed_out=False,
                 error=None, returncode=0):
        self.present = present
        self.digest_value = digest
        self.stdout = stdout
        self.timed_out = timed_out
        self.error = error
        self.returncode = returncode

    def exists(self, binary_path):
        del binary_path
        return self.present

    def digest(self, binary_path):
        del binary_path
        return self.digest_value

    def list_devices(self, binary_path):
        del binary_path
        return {
            "stdout": self.stdout,
            "timed_out": self.timed_out,
            "error": self.error,
            "returncode": self.returncode,
        }
