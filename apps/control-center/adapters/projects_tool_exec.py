"""PROJECTS Phase 4 — the external-tool execution boundary.

External analysis tools (binwalk, …) run ONLY through this helper, never
through shell strings from the API/UI. The boundary guarantees, all tested:

- **Fixed executable identity.** A tool is named by an allowlist id here; its
  executable is resolved from a FIXED basename via `shutil.which` (PATH
  lookup only) or a fixed absolute candidate list. The caller never supplies
  an executable path.
- **Typed argv only.** The adapter hands this helper an argv LIST it built
  from bounded params; the helper prepends the resolved executable. There is
  no shell (`shell=False` always), no string concatenation, no `..`/path
  cleverness — bytes go in on stdin, not as a filename the tool could treat
  as an option.
- **No network, no env mutation.** The child runs with a MINIMAL, fixed
  environment (PATH + a couple of locale vars), never the parent's; nothing
  here opens a socket.
- **Bounded and observed.** Wall-clock timeout, stdout/stderr size caps, exit
  code captured. Exact argv, resolved exe path, and probed version are
  recorded as evidence.
- **Honest absence.** A tool not found probes as unavailable; the adapter
  turns that into `ADAPTER_UNAVAILABLE`.

Test seams: `_which`, `_run_argv` are module-level and monkeypatched by the
deterministic suite — no real tool is executed in tests.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
from typing import Any

STDOUT_CAP_BYTES = 4 * 1024 * 1024
STDERR_CAP_BYTES = 64 * 1024
DEFAULT_TIMEOUT_S = 60

# Allowlisted external tools. Each entry fixes the executable BASENAME (never
# a caller-supplied path) and the argv used to probe its version.
TOOL_ALLOWLIST: dict[str, dict[str, Any]] = {
    "binwalk": {"exe": "binwalk", "version_args": ["--help"]},
}


def _minimal_env() -> dict[str, str]:
    """A fixed, minimal environment — never the parent's. No tool-controlling
    vars, no proxies, no injected config."""
    env = {"PATH": os.environ.get("PATH", ""),
           "LC_ALL": "C", "LANG": "C"}
    return env


def _which(exe: str) -> str | None:
    """Resolve a FIXED basename on PATH. Never accepts a path from a caller."""
    return shutil.which(exe)


def _run_argv(argv: list[str], *, stdin_bytes: bytes,
              timeout_s: int) -> dict[str, Any]:
    """Execute a resolved argv with no shell and a minimal env. Returns
    {exit_code, stdout, stderr, timed_out}. Never raises for tool failure —
    only structural bugs would raise."""
    try:
        proc = subprocess.run(  # noqa: S603 — argv is a fixed exe + typed args, shell=False
            argv, input=stdin_bytes,
            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            timeout=timeout_s, shell=False, env=_minimal_env())
        return {"exit_code": proc.returncode,
                "stdout": proc.stdout or b"", "stderr": proc.stderr or b"",
                "timed_out": False}
    except subprocess.TimeoutExpired as exc:
        return {"exit_code": None,
                "stdout": exc.stdout or b"", "stderr": exc.stderr or b"",
                "timed_out": True}


# ---------------------------------------------------------------------------
# Availability / version probing
# ---------------------------------------------------------------------------

def probe(tool_id: str) -> dict[str, Any]:
    """Is an allowlisted tool present, and what version? Never asserts —
    absent is absent."""
    spec = TOOL_ALLOWLIST.get(tool_id)
    if spec is None:
        return {"available": False, "reason": f"{tool_id} is not allowlisted"}
    exe_path = _which(spec["exe"])
    if not exe_path:
        return {"available": False,
                "reason": f"the {spec['exe']} executable is not on PATH — "
                          "install it for this adapter (nothing is faked)"}
    result = _run_argv([exe_path, *spec["version_args"]], stdin_bytes=b"",
                       timeout_s=15)
    text = ((result.get("stdout") or b"") + b"\n" +
            (result.get("stderr") or b"")).decode("utf-8", "replace")
    version = _extract_version(text)
    exe_hash = _hash_executable(exe_path)
    return {"available": True, "reason": None,
            "exe": spec["exe"], "exe_path": exe_path,
            "version": version, "exe_sha256": exe_hash}


def _extract_version(text: str) -> str | None:
    import re
    match = re.search(r"[vV]?(\d+\.\d+(?:\.\d+)?)", text)
    return match.group(1) if match else None


def _hash_executable(path: str) -> str | None:
    """SHA-256 of the executable where practical. Best-effort — a large or
    unreadable binary records None, never blocks."""
    try:
        if os.path.getsize(path) > 256 * 1024 * 1024:
            return None
        digest = hashlib.sha256()
        with open(path, "rb") as handle:
            for chunk in iter(lambda: handle.read(1 << 20), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


# ---------------------------------------------------------------------------
# Bounded execution with full evidence
# ---------------------------------------------------------------------------

def _cap(data: bytes, limit: int) -> tuple[bytes, bool]:
    return (data, False) if len(data) <= limit else (data[:limit], True)


INPUT_TOKEN = "{INPUT}"  # adapters place this where the tool wants a filename


def execute(tool_id: str, *, args: list[str], stdin_bytes: bytes = b"",
            input_file_bytes: bytes | None = None,
            timeout_s: int = DEFAULT_TIMEOUT_S) -> dict[str, Any]:
    """Run an allowlisted tool with a TYPED argv (the adapter's `args`,
    which must be plain strings — never a shell string, never a path the
    caller chose).

    Some tools (binwalk) read a file, not stdin. For those the adapter passes
    `input_file_bytes` and places the sentinel `{INPUT}` in `args`; the
    executor materializes the bytes into a CONTROLLED temp file it names
    itself, substitutes the real path, runs, and deletes it. The caller never
    supplies or sees a path.

    Returns the full evidence bundle: exact argv, resolved exe, version, exit
    code, timeout flag, and capped stdout/stderr as text."""
    spec = TOOL_ALLOWLIST.get(tool_id)
    if spec is None:
        return {"ok": False, "code": "TOOL_NOT_ALLOWLISTED",
                "detail": f"{tool_id} is not allowlisted"}
    if not all(isinstance(a, str) for a in args):
        return {"ok": False, "code": "BAD_ARGV",
                "detail": "tool arguments must be plain strings"}
    availability = probe(tool_id)
    if not availability.get("available"):
        return {"ok": False, "code": "ADAPTER_UNAVAILABLE",
                "detail": availability.get("reason")}
    exe_path = availability["exe_path"]

    import tempfile
    temp_path = None
    argv_args = list(args)
    try:
        if input_file_bytes is not None:
            handle = tempfile.NamedTemporaryFile(
                prefix="proj-analysis-", suffix=".bin", delete=False)
            try:
                handle.write(input_file_bytes)
            finally:
                handle.close()
            temp_path = handle.name
            argv_args = [temp_path if a == INPUT_TOKEN else a for a in args]
        argv = [exe_path, *argv_args]
        result = _run_argv(argv, stdin_bytes=stdin_bytes, timeout_s=timeout_s)
    finally:
        if temp_path:
            try:
                os.unlink(temp_path)
            except OSError:
                pass

    stdout, out_capped = _cap(result.get("stdout") or b"", STDOUT_CAP_BYTES)
    stderr, err_capped = _cap(result.get("stderr") or b"", STDERR_CAP_BYTES)
    evidence = {
        "tool_id": tool_id,
        "exe": availability.get("exe"), "exe_path": exe_path,
        "exe_sha256": availability.get("exe_sha256"),
        "version": availability.get("version"),
        "argv": argv,                       # exact argv that ran (evidence)
        "argv_template": [exe_path, *args],  # sentinel form, reproducible
        "timeout_s": timeout_s,
        "timed_out": bool(result.get("timed_out")),
        "exit_code": result.get("exit_code"),
        "stdout_capped": out_capped, "stderr_capped": err_capped,
    }
    if result.get("timed_out"):
        return {"ok": False, "code": "TOOL_TIMEOUT",
                "detail": f"{spec['exe']} did not finish within {timeout_s}s",
                "evidence": evidence,
                "stderr": stderr.decode("utf-8", "replace")}
    if result.get("exit_code") not in (0,):
        return {"ok": False, "code": "TOOL_FAILED",
                "detail": f"{spec['exe']} exited {result.get('exit_code')}",
                "evidence": evidence,
                "stderr": stderr.decode("utf-8", "replace")}
    return {"ok": True, "evidence": evidence,
            "stdout": stdout.decode("utf-8", "replace"),
            "stderr": stderr.decode("utf-8", "replace"),
            "stdout_capped": out_capped, "stderr_capped": err_capped}
