"""AI NATION reference MCP server - real MCP protocol over STDIO, read-only.

This is a deliberately TINY, deterministic, LOCAL MCP server used to prove
protocol interoperability of the AI NATION Tool Runtime's MCP provider. It
speaks the real Model Context Protocol via the official `mcp` Python SDK
(MCPServer + stdio transport). It is NOT a generic filesystem server.

Tools (all read-only):
    system.identity   server identity, pid, protocol/sdk versions, root
    research.list     list a directory inside the configured research root
    research.read     read one bounded text file inside the root (+ sha256)
    research.search   case-insensitive substring search inside the root

Containment (the server does NOT trust its caller, and the Tool Runtime does
NOT trust this server - both enforce their own boundary):
    - one explicit --root, canonically resolved at startup (must exist)
    - every path canonicalised; symlink leaves refused; must resolve INSIDE root
    - bounded read bytes / listing entries / search matches
    - no write, delete, shell, network, or lifecycle surface of any kind

Run:  python -m adapters.mcp_reference_server --root <dir>
The Tool Runtime launches this with shell=False and a typed argv; it is never
started merely because configuration exists.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import sys
from pathlib import Path
from typing import Any

SERVER_NAME = "ai-nation-reference-mcp"
SERVER_VERSION = "0.1.0"

READ_MAX_BYTES = 64 * 1024
LIST_MAX_ENTRIES = 500
SEARCH_MAX_MATCHES = 100
SEARCH_MAX_FILES = 2000
SEARCH_MAX_FILE_BYTES = 2 * 1024 * 1024
HASH_MAX_BYTES = 64 * 1024 * 1024

_ROOT: Path | None = None


try:  # ToolError => the SDK returns is_error=True WITH our message (anticipated)
    from mcp.server.mcpserver.exceptions import ToolError as _ToolError
except Exception:  # pragma: no cover - lets the pure functions import without the sdk
    _ToolError = Exception


class Refusal(_ToolError):
    """A contained refusal; surfaces to the client as an MCP tool error
    (`is_error=True`, message preserved) - never as a server crash."""


def _root() -> Path:
    if _ROOT is None:
        raise Refusal("server has no research root configured")
    return _ROOT


def _contain(path_str: str | None, *, want: str) -> Path:
    """Resolve `path_str` (relative to root, or absolute) and prove it is
    inside the root. Symlink leaves are refused, never followed."""
    root = _root()
    raw = root / (path_str or ".") if not (path_str and Path(path_str).is_absolute()) \
        else Path(path_str)
    if raw.is_symlink():
        raise Refusal("SYMLINK_REFUSED: symlink paths are never followed")
    try:
        resolved = raw.resolve(strict=True)
    except OSError:
        raise Refusal(f"NOT_FOUND: {path_str!r}")
    if not (resolved == root or resolved.is_relative_to(root)):
        raise Refusal("OUTSIDE_ROOT: path resolves outside the research root")
    if want == "dir" and not resolved.is_dir():
        raise Refusal(f"NOT_A_DIR: {path_str!r}")
    if want == "file" and not resolved.is_file():
        raise Refusal(f"NOT_A_FILE: {path_str!r}")
    return resolved


def _sha256(path: Path) -> str | None:
    try:
        if path.stat().st_size > HASH_MAX_BYTES:
            return None
        h = hashlib.sha256()
        with open(path, "rb") as fh:
            for chunk in iter(lambda: fh.read(1 << 20), b""):
                h.update(chunk)
        return h.hexdigest()
    except OSError:
        return None


# ---------------------------------------------------------------------------
# Tool implementations (pure functions; testable without the protocol)
# ---------------------------------------------------------------------------

def tool_identity() -> dict[str, Any]:
    try:
        import mcp_types
        proto = getattr(mcp_types, "LATEST_PROTOCOL_VERSION", None)
    except Exception:  # pragma: no cover - sdk shape drift
        proto = None
    try:
        from importlib.metadata import version as _v
        sdk = _v("mcp")
    except Exception:  # pragma: no cover
        sdk = None
    return {"server": SERVER_NAME, "version": SERVER_VERSION, "pid": os.getpid(),
            "python": sys.version.split()[0], "platform": sys.platform,
            "mcp_sdk": sdk, "latest_protocol_version": proto,
            "root": str(_ROOT) if _ROOT else None,
            "read_only": True,
            "tools": ["system.identity", "research.list", "research.read",
                      "research.search"]}


def tool_list(path: str | None = None) -> dict[str, Any]:
    d = _contain(path, want="dir")
    entries: list[dict[str, Any]] = []
    truncated = False
    for name in sorted(os.listdir(d)):
        if len(entries) >= LIST_MAX_ENTRIES:
            truncated = True
            break
        full = d / name
        if full.is_symlink():
            entries.append({"name": name, "kind": "symlink", "note": "not followed"})
            continue
        try:
            st = full.stat()
        except OSError:
            continue
        if full.is_dir():
            entries.append({"name": name, "kind": "dir"})
        else:
            entries.append({"name": name, "kind": "file", "bytes": st.st_size,
                            "mtime": st.st_mtime})
    return {"path": str(d), "entries": entries, "truncated": truncated,
            "provenance": {"resolved_path": str(d), "root": str(_root())}}


def tool_read(path: str, max_bytes: int = READ_MAX_BYTES) -> dict[str, Any]:
    f = _contain(path, want="file")
    limit = max(1, min(int(max_bytes), READ_MAX_BYTES))
    try:
        raw = f.read_bytes()
    except OSError as exc:
        raise Refusal(f"READ_FAILED: {exc}")
    kept = raw[:limit]
    return {"path": str(f), "text": kept.decode("utf-8", "replace"),
            "bytes_total": len(raw), "bytes_returned": len(kept),
            "output_truncated": len(raw) > limit,
            "provenance": {"resolved_path": str(f),
                           "sha256": hashlib.sha256(raw).hexdigest(),
                           "root": str(_root())}}


def tool_search(query: str, path: str | None = None) -> dict[str, Any]:
    if not query or not query.strip():
        raise Refusal("BAD_QUERY: a non-empty query is required")
    base = _contain(path, want="dir")
    needle = query.lower()
    matches: list[dict[str, Any]] = []
    scanned = 0
    truncated = False
    for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
        dirnames[:] = sorted(d for d in dirnames if not (Path(dirpath) / d).is_symlink())
        for fn in sorted(filenames):
            if scanned >= SEARCH_MAX_FILES or len(matches) >= SEARCH_MAX_MATCHES:
                truncated = True
                break
            full = Path(dirpath) / fn
            if full.is_symlink():
                continue
            try:
                if full.stat().st_size > SEARCH_MAX_FILE_BYTES:
                    continue
                text = full.read_bytes().decode("utf-8", "replace")
            except OSError:
                continue
            scanned += 1
            if needle not in text.lower():
                continue
            for lineno, line in enumerate(text.splitlines(), 1):
                if needle in line.lower():
                    matches.append({"path": str(full), "line": lineno,
                                    "text": line.strip()[:240]})
                    if len(matches) >= SEARCH_MAX_MATCHES:
                        truncated = True
                        break
        if truncated:
            break
    return {"query": query, "matches": matches, "files_scanned": scanned,
            "truncated": truncated,
            "provenance": {"root": str(_root()), "scanned_path": str(base)}}


# ---------------------------------------------------------------------------
# MCP wiring (official SDK)
# ---------------------------------------------------------------------------

def build_server():
    from mcp.server import MCPServer

    server = MCPServer(name=SERVER_NAME, version=SERVER_VERSION,
                       instructions="AI NATION reference MCP server: read-only "
                                    "research tools bounded to one root.")

    @server.tool(name="system.identity",
                 description="Identity of this reference MCP server (read-only).")
    def system_identity() -> dict[str, Any]:
        return tool_identity()

    @server.tool(name="research.list",
                 description="List a directory inside the research root (read-only).")
    def research_list(path: str | None = None) -> dict[str, Any]:
        return tool_list(path)

    @server.tool(name="research.read",
                 description="Read one bounded text file inside the research root "
                             "(read-only; returns sha256 provenance).")
    def research_read(path: str, max_bytes: int = READ_MAX_BYTES) -> dict[str, Any]:
        return tool_read(path, max_bytes)

    @server.tool(name="research.search",
                 description="Case-insensitive substring search inside the research "
                             "root (read-only, bounded).")
    def research_search(query: str, path: str | None = None) -> dict[str, Any]:
        return tool_search(query, path)

    return server


def main(argv: list[str] | None = None) -> int:
    global _ROOT
    ap = argparse.ArgumentParser(prog="mcp_reference_server")
    ap.add_argument("--root", required=True, help="research root (must exist)")
    ap.add_argument("--fail-startup", action="store_true",
                    help="TEST ONLY: exit non-zero before speaking MCP")
    ap.add_argument("--hang-handshake", action="store_true",
                    help="TEST ONLY: never answer initialize")
    ap.add_argument("--slow-call-s", type=float, default=0.0,
                    help="TEST ONLY: sleep this long inside every tool call")
    ap.add_argument("--crash-on-call", action="store_true",
                    help="TEST ONLY: hard-exit the process inside a tool call")
    ns = ap.parse_args(argv)

    if ns.fail_startup:
        print("reference server: simulated startup failure", file=sys.stderr)
        return 3
    try:
        _ROOT = Path(ns.root).resolve(strict=True)
        if not _ROOT.is_dir():
            raise OSError("not a directory")
    except OSError as exc:
        print(f"reference server: invalid root {ns.root!r}: {exc}", file=sys.stderr)
        return 2
    if ns.hang_handshake:
        import time
        while True:  # pragma: no cover - test behaviour
            time.sleep(3600)

    server = build_server()
    if ns.slow_call_s or ns.crash_on_call:
        _install_test_hooks(server, ns.slow_call_s, ns.crash_on_call)
    server.run("stdio")
    return 0


def _install_test_hooks(server, slow_s: float, crash: bool) -> None:
    """Wrap every registered tool with test-only behaviour (timeout/crash)."""
    import time
    mgr = server._tool_manager  # noqa: SLF001 - test-only hook
    for tool in list(mgr.list_tools()):
        original = tool.fn

        def wrapped(*a, _orig=original, **kw):
            if crash:
                os._exit(70)
            if slow_s:
                time.sleep(slow_s)
            return _orig(*a, **kw)
        tool.fn = wrapped


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
