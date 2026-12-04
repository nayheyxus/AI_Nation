"""AI NATION MCP protocol provider - real MCP over STDIO, plugged into the
Tool Runtime.

Layering (unchanged from the foundation; this module is the second provider):

    AI NATION Tool Runtime  (adapters/tool_runtime.py: authorization + evidence)
      +-- internal provider  (filesystem.*, reins.status.read)
      +-- MCP provider       (THIS MODULE)
            +-- MCP server process(es), one owned STDIO child per operation

The Tool Runtime remains the ONLY authorization/audit boundary. This module
never decides whether a call is allowed; it only knows how to launch an owned
server process, speak the real protocol through the official `mcp` SDK
(ClientSession: initialize / tools/list / tools/call / shutdown), bound the
result, and report exactly what happened.

Protocol / SDK
    Official Python SDK `mcp` (2.x; pinned in requirements-mcp.txt). The
    ClientSession does the JSON-RPC / MCP protocol. This module owns ONLY the
    STDIO transport around a subprocess it spawned itself, so the process is
    ours to time out, terminate and reap - the SDK's own stdio_client hides
    the process handle, and PID ownership is a hard requirement here.

Process ownership model
    - explicit executable + typed argv, shell=False, controlled environment
    - one owned child per operation (discovery or a single tools/call):
      spawn -> initialize -> [tools/list] -> [tools/call] -> close stdin ->
      wait -> terminate -> kill; no long-lived server, no reconnect logic,
      therefore no orphan on Control Center restart
    - every wait is bounded: startup/handshake timeout, per-call timeout,
      termination grace; termination signals ONLY the process object (and,
      on POSIX, the fresh session/process-group) this module created
    - stderr goes to a bounded temporary file; only a redacted tail is
      reported, only on failure, never the environment

Configuration (providers map inside mcp-config.json; every field explicit):
    "providers": {
      "local-reference": {
        "type": "mcp", "transport": "stdio", "enabled": false,
        "server": {"kind": "ai-nation-reference", "root": "<local-path>\\...\\research"},
        "allowed_tools": {"research.read": {"scope": "mcp.research.read"}},
        "timeouts": {"startup_s": 15, "handshake_s": 15, "call_s": 30}
      }
    }
    server.kind "ai-nation-reference": argv is computed by CODE (this
        interpreter, -m adapters.mcp_reference_server, --root <root>);
        only the root is operator-configurable.
    server.kind "executable": {"executable": <absolute existing file>,
        "argv": [str, ...], "cwd": <dir>}; the executable must ALSO appear in
        the top-level "allowed_executables" list - mcp-config.json is not an
        arbitrary command engine.
    A provider with any validation error is kept visible with `config_error`
    set and is never launchable (fail closed).
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import cc_config

PROVIDER_TYPE_MCP = "mcp"
TRANSPORT_STDIO = "stdio"
SERVER_KIND_REFERENCE = "ai-nation-reference"
SERVER_KIND_EXECUTABLE = "executable"
SERVER_KINDS = (SERVER_KIND_REFERENCE, SERVER_KIND_EXECUTABLE)
REFERENCE_MODULE = "adapters.mcp_reference_server"
REFERENCE_TEST_FLAGS = ("--fail-startup", "--hang-handshake", "--crash-on-call")

PROVIDER_ID_RE = re.compile(r"^[a-z][a-z0-9-]{0,31}$")
REMOTE_TOOL_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,63}$")
# MCP scope grammar: mcp.<name>.<verb>, verb in {read, write}.
#
# Phase 5A widened this from `read` only. The verb answers ONE question - "may
# this deployment observe, or also mutate, through this capability?" - and it is
# deliberately coarse. The FINE-GRAINED authority is, and remains, the
# per-provider `allowed_tools` map: granting mcp.<name>.write enables nothing by
# itself, because a remote tool is routable only if it is ALSO allowlisted on an
# ALSO-enabled provider. So "list the objects" never implies "delete them" -
# the destructive tool is simply not in allowed_tools and has no route.
#
# No `execute`, no `destroy`, no `app.*` namespace: a second verb taxonomy layered
# on the allowlist would be a second permission system disagreeing with the first.
# A tool whose destructiveness depends on its ARGUMENTS rather than its identity
# is a bridge design error, to be fixed at the edge, not a reason for a new verb.
MCP_SCOPE_VERBS = ("read", "write")
MCP_SCOPE_RE = re.compile(
    r"^mcp\.[a-z0-9][a-z0-9_.-]{0,47}\.(?:" + "|".join(MCP_SCOPE_VERBS) + r")$")
ENV_KEY_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")

DEFAULT_TIMEOUTS = {"startup_s": 15.0, "handshake_s": 15.0, "call_s": 30.0}
TIMEOUT_MAX_S = 300.0
TERMINATE_GRACE_S = 2.0
KILL_GRACE_S = 2.0
STDERR_TAIL_BYTES = 2048
RESULT_MAX_BYTES = 64 * 1024
ARGV_MAX = 32

SDK_REQUIREMENT = "mcp>=2.1,<3"

_SECRET_VALUE_RE = re.compile(
    r"((?:token|secret|password|passwd|api[_-]?key|apikey|authorization|bearer|"
    r"credential|cookie)\s*[=:]\s*)(\S+)", re.I)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def sdk_available() -> tuple[bool, str | None]:
    try:
        import mcp  # noqa: F401
        from mcp.client.session import ClientSession  # noqa: F401
        return True, None
    except Exception as exc:  # pragma: no cover - environment dependent
        return False, f"mcp sdk not importable ({type(exc).__name__}: {exc}); " \
                      f"install {SDK_REQUIREMENT}"


def sdk_version() -> str | None:
    try:
        from importlib.metadata import version
        return version("mcp")
    except Exception:  # pragma: no cover
        return None


# ---------------------------------------------------------------------------
# Provider spec + validation (fail closed on any doubt)
# ---------------------------------------------------------------------------

@dataclass
class ProviderSpec:
    id: str
    type: str = PROVIDER_TYPE_MCP
    transport: str = TRANSPORT_STDIO
    enabled: bool = False
    server_kind: str | None = None
    root: str | None = None
    executable: str | None = None
    argv: list[str] = field(default_factory=list)
    cwd: str | None = None
    env: dict[str, str] = field(default_factory=dict)
    test_flags: list[str] = field(default_factory=list)
    allowed_tools: dict[str, str] = field(default_factory=dict)   # remote -> scope
    timeouts: dict[str, float] = field(default_factory=lambda: dict(DEFAULT_TIMEOUTS))
    config_error: str | None = None

    @property
    def launchable(self) -> bool:
        return self.config_error is None and self.enabled

    def public(self) -> dict[str, Any]:
        """Secret-free description for the API/UI. env VALUES are never shown."""
        return {
            "id": self.id, "type": self.type, "transport": self.transport,
            "enabled": self.enabled, "server_kind": self.server_kind,
            "root": self.root, "executable": self.executable,
            "argv": list(self.argv), "cwd": self.cwd,
            "env_keys": sorted(self.env.keys()),
            "test_flags": list(self.test_flags),
            "allowed_tools": dict(self.allowed_tools),
            "timeouts": dict(self.timeouts),
            "config_error": self.config_error,
        }


def parse_providers(raw: dict[str, Any]) -> dict[str, ProviderSpec]:
    """Parse the `providers` block of mcp-config.json. Invalid entries are
    retained with `config_error` (visible, never launchable)."""
    out: dict[str, ProviderSpec] = {}
    provs = raw.get("providers")
    if not isinstance(provs, dict):
        return out
    allowed_exes = [str(x) for x in (raw.get("allowed_executables") or [])
                    if isinstance(x, str)]
    for pid, body in provs.items():
        if not isinstance(pid, str):
            continue
        spec = ProviderSpec(id=str(pid))
        try:
            _fill_spec(spec, body, allowed_exes)
        except _ConfigError as exc:
            spec.config_error = str(exc)
            spec.enabled = False
            # keep the (independently validated) allowlist so the provider's
            # tools stay VISIBLE as dormant-with-reason; never launchable
            try:
                spec.allowed_tools = _parse_allowed_tools(body)
            except _ConfigError:
                spec.allowed_tools = {}
        out[spec.id] = spec
    return out


def _parse_allowed_tools(body: Any) -> dict[str, str]:
    tools = (body or {}).get("allowed_tools") or {} if isinstance(body, dict) else {}
    if not isinstance(tools, dict):
        raise _ConfigError("allowed_tools must be an object {remote_tool: {scope}}")
    out: dict[str, str] = {}
    for name, entry in tools.items():
        if not isinstance(name, str) or not REMOTE_TOOL_RE.match(name):
            raise _ConfigError(f"allowed tool name {name!r} is not routable")
        scope = (entry or {}).get("scope") if isinstance(entry, dict) else None
        if not isinstance(scope, str) or not MCP_SCOPE_RE.match(scope):
            raise _ConfigError(f"allowed tool {name!r} needs a scope matching "
                               "mcp.<name>.read or mcp.<name>.write")
        out[name] = scope
    return out


class _ConfigError(Exception):
    pass


def _fill_spec(spec: ProviderSpec, body: Any, allowed_exes: list[str]) -> None:
    if not PROVIDER_ID_RE.match(spec.id):
        raise _ConfigError("provider id must match ^[a-z][a-z0-9-]{0,31}$")
    if not isinstance(body, dict):
        raise _ConfigError("provider entry must be an object")
    spec.type = str(body.get("type") or "")
    if spec.type != PROVIDER_TYPE_MCP:
        raise _ConfigError(f"unsupported provider type {spec.type!r} (only 'mcp')")
    spec.transport = str(body.get("transport") or "")
    if spec.transport != TRANSPORT_STDIO:
        raise _ConfigError(f"unsupported transport {spec.transport!r} (only 'stdio')")
    spec.enabled = body.get("enabled") is True

    server = body.get("server")
    if not isinstance(server, dict):
        raise _ConfigError("server block is required")
    spec.server_kind = str(server.get("kind") or "")
    if spec.server_kind not in SERVER_KINDS:
        raise _ConfigError(f"unknown server kind {spec.server_kind!r}")
    if spec.server_kind == SERVER_KIND_REFERENCE:
        root = server.get("root")
        if not isinstance(root, str) or not root:
            raise _ConfigError("reference server requires a string root")
        spec.root = root
        if not Path(root).is_dir():
            raise _ConfigError(f"reference root is not an existing directory: {root}")
        flags = server.get("test_flags") or []
        if not isinstance(flags, list) or any(f not in REFERENCE_TEST_FLAGS
                                              and not _is_slow_flag(f) for f in flags):
            raise _ConfigError("test_flags may only contain the documented "
                               "reference test flags")
        spec.test_flags = [str(f) for f in flags]
        for k in ("executable", "argv", "cwd"):
            if k in server:
                raise _ConfigError(f"reference server does not accept {k!r}")
    else:
        exe = server.get("executable")
        if not isinstance(exe, str) or not exe:
            raise _ConfigError("executable server requires a string executable")
        p = Path(exe)
        if not p.is_absolute():
            raise _ConfigError("executable must be an absolute path")
        if not p.is_file():
            raise _ConfigError("executable does not exist as a file")
        if exe not in allowed_exes:
            raise _ConfigError("executable is not listed in allowed_executables")
        spec.executable = exe
        argv = server.get("argv") or []
        if not isinstance(argv, list) or not all(isinstance(a, str) for a in argv):
            raise _ConfigError("argv must be a list of strings")
        if len(argv) > ARGV_MAX:
            raise _ConfigError(f"argv exceeds {ARGV_MAX} items")
        if any("\x00" in a or "\n" in a for a in argv):
            raise _ConfigError("argv items may not contain NUL or newline")
        spec.argv = list(argv)
        cwd = server.get("cwd")
        if cwd is not None:
            if not isinstance(cwd, str) or not Path(cwd).is_dir():
                raise _ConfigError("cwd must be an existing directory")
            spec.cwd = cwd

    env = body.get("env") or {}
    if not isinstance(env, dict):
        raise _ConfigError("env must be an object")
    for k, v in env.items():
        if not isinstance(k, str) or not ENV_KEY_RE.match(k) or not isinstance(v, str):
            raise _ConfigError("env keys must match ^[A-Z][A-Z0-9_]*$ with string values")
        if k in ("PATH", "PYTHONPATH", "LD_PRELOAD", "PYTHONSTARTUP", "COMSPEC"):
            raise _ConfigError(f"env key {k} may not be overridden")
    spec.env = {str(k): str(v) for k, v in env.items()}

    spec.allowed_tools = _parse_allowed_tools(body)

    timeouts = dict(DEFAULT_TIMEOUTS)
    for k, v in (body.get("timeouts") or {}).items():
        if k not in DEFAULT_TIMEOUTS:
            raise _ConfigError(f"unknown timeout {k!r}")
        try:
            fv = float(v)
        except (TypeError, ValueError):
            raise _ConfigError(f"timeout {k} must be a number")
        if not (0 < fv <= TIMEOUT_MAX_S):
            raise _ConfigError(f"timeout {k} must be in (0, {TIMEOUT_MAX_S}]")
        timeouts[k] = fv
    spec.timeouts = timeouts


def _is_slow_flag(f: Any) -> bool:
    return isinstance(f, str) and re.fullmatch(r"--slow-call-s=\d+(\.\d+)?", f) is not None


# ---------------------------------------------------------------------------
# Launch plan (executable + typed argv + controlled env; shell NEVER used)
# ---------------------------------------------------------------------------

def launch_plan(spec: ProviderSpec) -> dict[str, Any]:
    if spec.config_error:
        raise RuntimeError(f"provider {spec.id} has a config error")
    if spec.server_kind == SERVER_KIND_REFERENCE:
        argv = ["-m", REFERENCE_MODULE, "--root", str(spec.root)]
        for f in spec.test_flags:
            if f.startswith("--slow-call-s="):
                argv += ["--slow-call-s", f.split("=", 1)[1]]
            else:
                argv.append(f)
        exe = sys.executable
        cwd = str(cc_config.CONTROL_CENTER_DIR)
    else:
        exe = str(spec.executable)
        argv = list(spec.argv)
        cwd = spec.cwd
    return {"executable": exe, "argv": argv, "cwd": cwd, "env": _controlled_env(spec)}


def _controlled_env(spec: ProviderSpec) -> dict[str, str]:
    """A minimal inherited environment (SDK safe-list) plus the provider's
    validated extras. The Control Center's full environment is NOT passed."""
    try:
        from mcp.client.stdio import get_default_environment
        env = dict(get_default_environment())
    except Exception:  # pragma: no cover
        env = {k: v for k, v in os.environ.items() if k in ("PATH", "SYSTEMROOT", "HOME")}
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUTF8"] = "1"
    env["PYTHONUNBUFFERED"] = "1"
    env.update(spec.env)
    return env


# ---------------------------------------------------------------------------
# Owned STDIO session (spawn -> protocol via SDK -> bounded teardown)
# ---------------------------------------------------------------------------

@dataclass
class Outcome:
    ok: bool
    code: str | None = None
    detail: str | None = None
    server: dict[str, Any] | None = None       # name/version/protocol_version/instructions
    pid: int | None = None
    exit_code: int | None = None
    latency_ms: int | None = None
    stderr_tail: str | None = None
    tools: list[dict[str, Any]] | None = None  # discovery
    call: dict[str, Any] | None = None         # bounded tools/call result

    def as_dict(self) -> dict[str, Any]:
        d = {"ok": self.ok, "code": self.code, "detail": self.detail,
             "server": self.server, "pid": self.pid, "exit_code": self.exit_code,
             "latency_ms": self.latency_ms}
        if self.stderr_tail is not None:
            d["stderr_tail"] = self.stderr_tail
        if self.tools is not None:
            d["tools"] = self.tools
        if self.call is not None:
            d["call"] = self.call
        return d


class _SessionFailure(Exception):
    def __init__(self, code: str, detail: str):
        super().__init__(detail)
        self.code = code
        self.detail = detail


def _redact(text: str) -> str:
    return _SECRET_VALUE_RE.sub(r"\1***redacted***", text)


async def _spawn(plan: dict[str, Any], errfile):
    import anyio
    kwargs: dict[str, Any] = {}
    if sys.platform == "win32":  # pragma: no cover - windows only
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    else:
        kwargs["start_new_session"] = True  # our own group => we can signal it safely
    return await anyio.open_process(
        [plan["executable"], *plan["argv"]],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errfile,
        cwd=plan["cwd"], env=plan["env"], **kwargs)


async def _wait_exit(proc, timeout: float) -> bool:
    import anyio
    deadline = anyio.current_time() + timeout
    while proc.returncode is None:
        if anyio.current_time() >= deadline:
            return False
        await anyio.sleep(0.01)
    return True


async def _teardown(proc) -> None:
    """Close stdin, give the server a bounded chance to exit on its own, then
    terminate and (last resort) kill - ONLY the process we spawned."""
    import anyio
    try:
        if proc.stdin is not None:
            await proc.stdin.aclose()
    except Exception:
        pass
    if await _wait_exit(proc, TERMINATE_GRACE_S):
        return
    try:
        if sys.platform != "win32":
            try:
                import signal
                os.killpg(proc.pid, signal.SIGTERM)  # the session WE created
            except (ProcessLookupError, PermissionError, OSError):
                proc.terminate()
        else:  # pragma: no cover
            proc.terminate()
    except ProcessLookupError:
        return
    if await _wait_exit(proc, KILL_GRACE_S):
        return
    try:
        if sys.platform != "win32":
            try:
                import signal
                os.killpg(proc.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError, OSError):
                proc.kill()
        else:  # pragma: no cover
            proc.kill()
    except ProcessLookupError:
        return
    await _wait_exit(proc, KILL_GRACE_S)


def _stderr_tail(errfile) -> str | None:
    try:
        errfile.flush()
        size = errfile.tell()
        errfile.seek(max(0, size - STDERR_TAIL_BYTES))
        data = errfile.read()
        text = data.decode("utf-8", "replace").strip() if isinstance(data, bytes) else str(data)
        return _redact(text) if text else None
    except Exception:
        return None


async def _run_session(plan: dict[str, Any], timeouts: dict[str, float],
                       body: Callable[[Any, Outcome], Any]) -> Outcome:
    """Spawn the owned server, drive the SDK ClientSession through initialize,
    run `body(session, outcome)`, then tear down. Every phase is bounded."""
    import anyio
    from anyio.streams.text import TextReceiveStream
    from mcp.client.session import ClientSession
    from mcp.shared.message import SessionMessage
    import mcp_types as types

    out = Outcome(ok=False)
    t0 = time.monotonic()
    errfile = tempfile.TemporaryFile(mode="w+b")
    proc = None
    try:
        try:
            proc = await _spawn(plan, errfile)
        except (OSError, ValueError) as exc:
            out.code, out.detail = "SERVER_START_FAILED", f"spawn failed: {exc}"
            return out
        out.pid = proc.pid

        read_send, read_recv = anyio.create_memory_object_stream[Any](0)
        write_send, write_recv = anyio.create_memory_object_stream[Any](0)

        async def stdout_reader():
            buf = ""
            try:
                async with read_send:
                    async for chunk in TextReceiveStream(proc.stdout, errors="replace"):
                        lines = (buf + chunk).split("\n")
                        buf = lines.pop()
                        for line in lines:
                            if not line.strip():
                                continue
                            try:
                                msg = SessionMessage(
                                    types.jsonrpc_message_adapter.validate_json(line, by_name=False))
                            except ValueError as exc:
                                msg = exc
                            try:
                                await read_send.send(msg)
                            except (anyio.ClosedResourceError, anyio.BrokenResourceError):
                                return
            except (anyio.ClosedResourceError, anyio.BrokenResourceError, OSError):
                pass

        async def stdin_writer():
            try:
                async with write_recv:
                    async for sm in write_recv:
                        data = (sm.message.model_dump_json(by_alias=True, exclude_unset=True)
                                + "\n").encode("utf-8")
                        await proc.stdin.send(data)
            except (anyio.ClosedResourceError, anyio.BrokenResourceError, OSError):
                try:
                    await read_send.aclose()
                except Exception:
                    pass

        async with anyio.create_task_group() as tg:
            tg.start_soon(stdout_reader)
            tg.start_soon(stdin_writer)
            try:
                async with ClientSession(read_recv, write_send) as session:
                    try:
                        with anyio.fail_after(timeouts["handshake_s"]):
                            init = await session.initialize()
                    except TimeoutError:
                        raise _SessionFailure(
                            "SERVER_START_FAILED" if proc.returncode is not None
                            else "HANDSHAKE_TIMEOUT",
                            f"initialize did not complete within {timeouts['handshake_s']}s")
                    except _SessionFailure:
                        raise
                    except Exception as exc:
                        await _wait_exit(proc, 0.3)  # observe an early exit as one
                        raise _SessionFailure(
                            "SERVER_START_FAILED" if proc.returncode is not None
                            else "HANDSHAKE_FAILED",
                            f"initialize failed: {type(exc).__name__}: {exc}")
                    info = init.server_info
                    out.server = {
                        "name": getattr(info, "name", None),
                        "version": getattr(info, "version", None),
                        "protocol_version": session.protocol_version,
                        "instructions": (init.instructions or "")[:240] or None,
                        "capabilities": _caps(session.server_capabilities),
                    }
                    await body(session, out)
                    out.ok = out.code is None
            except BaseException as raw_exc:  # noqa: BLE001 - classified below
                exc = _unwrap(raw_exc)
                out.ok = False
                if isinstance(exc, _SessionFailure):
                    out.code, out.detail = exc.code, exc.detail
                elif isinstance(exc, TimeoutError):
                    out.code = "HANDSHAKE_TIMEOUT"
                    out.detail = "the server did not answer within the handshake window"
                elif isinstance(exc, (KeyboardInterrupt, SystemExit)):
                    raise
                else:  # protocol-level surprise: contained, reported, never raised
                    await _wait_exit(proc, 0.2)  # let a crash be observed as one
                    out.code = "SERVER_CRASHED" if proc.returncode is not None else "PROTOCOL_ERROR"
                    out.detail = f"{type(exc).__name__}: {exc}"[:400]
            finally:
                with anyio.CancelScope(shield=True):
                    await _teardown(proc)
                tg.cancel_scope.cancel()
        out.exit_code = proc.returncode
        return out
    finally:
        out.latency_ms = int((time.monotonic() - t0) * 1000)
        if proc is not None and proc.returncode is None:  # pragma: no cover - belt and braces
            try:
                proc.kill()
            except Exception:
                pass
        if not out.ok:
            out.stderr_tail = _stderr_tail(errfile)
        try:
            errfile.close()
        except Exception:
            pass


def _unwrap(exc: BaseException) -> BaseException:
    """anyio task groups wrap failures in ExceptionGroups; find the most
    meaningful leaf: a _SessionFailure first, then a TimeoutError, else the
    first leaf."""
    leaves: list[BaseException] = []

    def walk(e: BaseException) -> None:
        subs = getattr(e, "exceptions", None)
        if subs:
            for s in subs:
                walk(s)
        else:
            leaves.append(e)
    walk(exc)
    for want in (_SessionFailure, TimeoutError):
        for leaf in leaves:
            if isinstance(leaf, want):
                return leaf
    return leaves[0] if leaves else exc


def _caps(caps: Any) -> dict[str, bool]:
    if caps is None:
        return {}
    return {k: getattr(caps, k, None) is not None
            for k in ("tools", "resources", "prompts", "logging")}


def _run_sync(coro_factory: Callable[[], Any], hard_timeout_s: float) -> Outcome:
    """Run the async session on a private event loop in a worker thread so the
    synchronous Tool Runtime (and FastAPI's sync handlers) never block an
    existing loop. The hard timeout is a last-resort backstop; the in-session
    timeouts are what normally bound the work."""
    import anyio
    box: dict[str, Any] = {}

    def target():
        try:
            box["out"] = anyio.run(coro_factory)
        except BaseException as exc:  # noqa: BLE001 - reported, never raised
            box["exc"] = exc

    th = threading.Thread(target=target, name="ai-nation-mcp-session", daemon=True)
    th.start()
    th.join(hard_timeout_s)
    if th.is_alive():
        return Outcome(ok=False, code="PROVIDER_HUNG",
                       detail=f"session exceeded the hard limit of {hard_timeout_s:.0f}s")
    if "exc" in box:
        exc = box["exc"]
        return Outcome(ok=False, code="PROVIDER_ERROR",
                       detail=f"{type(exc).__name__}: {exc}"[:400])
    return box["out"]


def _hard_limit(spec: ProviderSpec, *phases: str) -> float:
    return sum(spec.timeouts[p] for p in phases) + TERMINATE_GRACE_S + KILL_GRACE_S * 2 + 5


# ---------------------------------------------------------------------------
# Public operations: discover + call
# ---------------------------------------------------------------------------

def discover(spec: ProviderSpec) -> Outcome:
    """initialize -> tools/list -> shutdown. Never called merely because the
    provider exists; the Tool Runtime gates it (runtime + provider enabled)."""
    ok, why = sdk_available()
    if not ok:
        return Outcome(ok=False, code="SDK_UNAVAILABLE", detail=why)
    if spec.config_error:
        return Outcome(ok=False, code="PROVIDER_CONFIG_ERROR", detail=spec.config_error)
    plan = launch_plan(spec)

    async def body(session, out: Outcome):
        import anyio
        with anyio.fail_after(spec.timeouts["call_s"]):
            listing = await session.list_tools()
        tools = []
        for t in listing.tools:
            tools.append({
                "name": t.name,
                "title": getattr(t, "title", None),
                "description": (t.description or "")[:1000] or None,
                "input_schema": _bounded_json(getattr(t, "input_schema", None)),
                "has_output_schema": getattr(t, "output_schema", None) is not None,
                "routable": bool(REMOTE_TOOL_RE.match(t.name or "")),
            })
        out.tools = tools

    return _run_sync(lambda: _run_session(plan, spec.timeouts, body),
                     _hard_limit(spec, "handshake_s", "call_s"))


def call(spec: ProviderSpec, remote_tool: str, args: dict[str, Any]) -> Outcome:
    """initialize -> tools/list (presence + schema) -> tools/call -> shutdown.
    Authorization has ALREADY happened in the Tool Runtime before this runs."""
    ok, why = sdk_available()
    if not ok:
        return Outcome(ok=False, code="SDK_UNAVAILABLE", detail=why)
    if spec.config_error:
        return Outcome(ok=False, code="PROVIDER_CONFIG_ERROR", detail=spec.config_error)
    if remote_tool not in spec.allowed_tools:  # defence in depth; runtime gates first
        return Outcome(ok=False, code="TOOL_NOT_ALLOWED",
                       detail=f"{remote_tool} is not allowlisted for provider {spec.id}")
    plan = launch_plan(spec)

    async def body(session, out: Outcome):
        import anyio
        with anyio.fail_after(spec.timeouts["call_s"]):
            listing = await session.list_tools()
        names = {t.name for t in listing.tools}
        if remote_tool not in names:
            raise _SessionFailure("REMOTE_TOOL_MISSING",
                                  f"server does not expose {remote_tool!r}")
        try:
            with anyio.fail_after(spec.timeouts["call_s"]):
                result = await session.call_tool(remote_tool, dict(args or {}))
        except TimeoutError:
            raise _SessionFailure("CALL_TIMEOUT",
                                  f"tools/call exceeded {spec.timeouts['call_s']}s")
        out.call = _bound_call_result(remote_tool, result)

    return _run_sync(lambda: _run_session(plan, spec.timeouts, body),
                     _hard_limit(spec, "handshake_s", "call_s", "call_s"))


def _bounded_json(obj: Any, limit: int = 16 * 1024) -> Any:
    if obj is None:
        return None
    try:
        s = json.dumps(obj, default=str)
    except (TypeError, ValueError):
        return None
    if len(s) > limit:
        return {"_truncated": True, "_bytes": len(s)}
    return json.loads(s)


def _bound_call_result(remote_tool: str, result: Any) -> dict[str, Any]:
    """Reduce a CallToolResult to a bounded, JSON-safe dict. Text content is
    capped at RESULT_MAX_BYTES; structured content is dropped (flagged) if it
    would exceed the cap. Non-text blocks are counted, never embedded."""
    texts: list[str] = []
    blocks = 0
    non_text = 0
    for block in (getattr(result, "content", None) or []):
        blocks += 1
        if getattr(block, "type", None) == "text":
            texts.append(str(getattr(block, "text", "")))
        else:
            non_text += 1
    joined = "\n".join(texts)
    raw = joined.encode("utf-8")
    kept = raw[:RESULT_MAX_BYTES]
    truncated = len(raw) > RESULT_MAX_BYTES
    structured = getattr(result, "structured_content", None)
    structured_dropped = False
    if structured is not None:
        try:
            s = json.dumps(structured, default=str)
            structured = json.loads(s) if len(s) <= RESULT_MAX_BYTES else None
            structured_dropped = structured is None
        except (TypeError, ValueError):
            structured, structured_dropped = None, True
    if structured_dropped:
        truncated = True
    return {
        "remote_tool": remote_tool,
        "is_error": bool(getattr(result, "is_error", False)),
        "content_blocks": blocks, "non_text_blocks": non_text,
        "text": kept.decode("utf-8", "replace"),
        "structured": structured,
        "structured_dropped": structured_dropped,
        "content_bytes_total": len(raw), "content_bytes_returned": len(kept),
        "output_truncated": truncated,
    }


# ---------------------------------------------------------------------------
# Discovery cache (secret-free provider metadata; latest record per provider)
# ---------------------------------------------------------------------------

def discovery_dir() -> Path:
    return cc_config.RUNS_DIR / "mcp" / "providers"


def _discovery_path(provider_id: str) -> Path:
    return discovery_dir() / f"{provider_id}.json"


def save_discovery(spec: ProviderSpec, out: Outcome) -> dict[str, Any]:
    rec = {
        "kind": "mcp-discovery", "schema_version": 1,
        "provider_id": spec.id, "provider_type": spec.type,
        "transport": spec.transport, "server_kind": spec.server_kind,
        "at": _now(), "ok": out.ok, "code": out.code, "detail": out.detail,
        "server": out.server, "pid": out.pid, "exit_code": out.exit_code,
        "latency_ms": out.latency_ms,
        "sdk_version": sdk_version(),
        "tools": [dict(t, allowed=t["name"] in spec.allowed_tools,
                       scope=spec.allowed_tools.get(t["name"]))
                  for t in (out.tools or [])],
    }
    if out.stderr_tail:
        rec["stderr_tail"] = out.stderr_tail
    try:
        d = discovery_dir()
        d.mkdir(parents=True, exist_ok=True)
        p = _discovery_path(spec.id)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(rec, indent=2, ensure_ascii=False, default=str),
                       encoding="utf-8")
        tmp.replace(p)
    except Exception:
        pass
    return rec


def load_discovery(provider_id: str) -> dict[str, Any] | None:
    try:
        rec = json.loads(_discovery_path(provider_id).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, ValueError):
        return None
    return rec if isinstance(rec, dict) and rec.get("kind") == "mcp-discovery" else None


def discovered_tool(provider_id: str, remote_tool: str) -> dict[str, Any] | None:
    rec = load_discovery(provider_id)
    if not rec or not rec.get("ok"):
        return None
    for t in rec.get("tools") or []:
        if t.get("name") == remote_tool:
            return t
    return None
