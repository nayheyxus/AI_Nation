"""PROJECTS Phase 3 — firmware/binary analysis adapters.

projects/ARCHITECTURE.md §11. An analysis adapter is an allowlisted,
deterministic, LOCAL tool that reads one binary asset's bytes and produces a
derived TEXT report. Binary bytes NEVER enter a prompt; the reviewed report
does, only through explicit selection, like any project asset.

Non-negotiable properties, enforced here:
- **Allowlisted only.** The API takes an adapter id from this registry, typed
  bounded params, and an asset id. No paths, no argv, no shell — ever.
- **Deterministic and local.** Same bytes + same params ⇒ identical report
  (and identical report sha256). No network: this module must import no
  network facility, and a structural test enforces that.
- **Bounded output.** Every adapter has a hard report cap; exceeding it
  truncates VISIBLY (a notice in the report + `truncated: true` in the run
  record). Nothing is ever silently cut.
- **Typed bounded params.** `coerce_params` clamps/validates against each
  adapter's schema and REFUSES out-of-type input — no free-form strings
  reach an adapter.

The registry mirrors training_backends: ids(), get(), availability_all().
`binwalk@1` / capstone are FUTURE external-tool entries behind this same
interface — not implemented here.
"""

from __future__ import annotations

import math
from typing import Any, Protocol

REPORT_CAP_CHARS = 200_000        # global hard ceiling for any report
_TRUNCATION_NOTICE = "\n\n[REPORT TRUNCATED — output cap reached; narrow the " \
                     "window (offset/length) or raise the relevant limit " \
                     "and re-run]\n"


# ---------------------------------------------------------------------------
# Protocol + result
# ---------------------------------------------------------------------------

class AnalysisAdapter(Protocol):
    id: str

    def availability(self) -> dict[str, Any]: ...
    def params_schema(self) -> dict[str, Any]: ...
    def run(self, data: bytes, params: dict[str, Any]) -> dict[str, Any]: ...


def _cap(text: str) -> tuple[str, bool]:
    if len(text) <= REPORT_CAP_CHARS:
        return text, False
    keep = REPORT_CAP_CHARS - len(_TRUNCATION_NOTICE)
    return text[:keep] + _TRUNCATION_NOTICE, True


# ---------------------------------------------------------------------------
# Typed bounded parameters
# ---------------------------------------------------------------------------

def coerce_params(schema: dict[str, Any],
                  params: dict[str, Any]) -> tuple[dict[str, Any] | None, str | None]:
    """Validate + clamp params against a schema. Every field is
    {type, default, min?, max?, choices?}. Unknown keys are refused; wrong
    types are refused; ints/floats are clamped to [min, max] rather than
    accepted out of range only when within a soft band — out of the hard band
    is a refusal, so the operator always knows what ran."""
    out: dict[str, Any] = {}
    provided = params or {}
    unknown = set(provided) - set(schema)
    if unknown:
        return None, f"unknown parameter(s): {', '.join(sorted(unknown))}"
    for name, spec in schema.items():
        kind = spec["type"]
        if name not in provided:
            out[name] = spec["default"]
            continue
        value = provided[name]
        if kind == "int":
            if isinstance(value, bool) or not isinstance(value, int):
                return None, f"{name} must be an integer"
            if "min" in spec and value < spec["min"]:
                return None, f"{name}={value} is below the minimum {spec['min']}"
            if "max" in spec and value > spec["max"]:
                return None, f"{name}={value} exceeds the maximum {spec['max']}"
            out[name] = value
        elif kind == "enum":
            if value not in spec["choices"]:
                return None, f"{name} must be one of {spec['choices']}"
            out[name] = value
        else:  # pragma: no cover — schemas only use int/enum in Phase 3
            return None, f"{name} has an unsupported parameter type"
    return out, None


# ---------------------------------------------------------------------------
# Shared byte helpers
# ---------------------------------------------------------------------------

_SIGNATURES = [
    (b"\x7fELF", "ELF executable/object"),
    (b"MZ", "DOS/PE executable"),
    (b"\x1f\x8b", "gzip stream"),
    (b"PK\x03\x04", "ZIP / JAR / APK archive"),
    (b"hsqs", "SquashFS filesystem (little-endian)"),
    (b"sqsh", "SquashFS filesystem (big-endian)"),
    (b"\x85\x19", "JFFS2 filesystem (little-endian)"),
    (b"\x19\x85", "JFFS2 filesystem (big-endian)"),
    (b"UBI#", "UBI volume"),
    (b"\xd0\x0d\xfe\xed", "Device Tree Blob (DTB)"),
    (b"\x27\x05\x19\x56", "U-Boot uImage"),
    (b"ANDROID!", "Android boot image"),
    (b"\xff\xd8\xff", "JPEG image"),
    (b"\x89PNG\r\n\x1a\n", "PNG image"),
    (b"BZh", "bzip2 stream"),
    (b"\xfd7zXZ\x00", "XZ stream"),
    (b"CD001", "ISO9660 (at offset 0; usually 0x8001)"),
]


def _identify(data: bytes) -> list[dict[str, Any]]:
    hits = []
    for magic, label in _SIGNATURES:
        if data.startswith(magic):
            hits.append({"offset": 0, "magic": magic.hex(), "label": label})
    # Intel HEX / Motorola SREC are ASCII record formats
    head = data[:16]
    if head[:1] == b":" and all(c in b"0123456789ABCDEFabcdef\r\n:" for c in head):
        hits.append({"offset": 0, "magic": "3a", "label": "Intel HEX (ASCII)"})
    if head[:2] in (b"S0", b"S1", b"S2", b"S3"):
        hits.append({"offset": 0, "magic": head[:2].hex(),
                     "label": "Motorola S-record (ASCII)"})
    return hits


def _shannon(counts: list[int], total: int) -> float:
    if total == 0:
        return 0.0
    entropy = 0.0
    for c in counts:
        if c:
            p = c / total
            entropy -= p * math.log2(p)
    return entropy


# ---------------------------------------------------------------------------
# overview@1
# ---------------------------------------------------------------------------

class OverviewAdapter:
    id = "overview@1"

    def availability(self) -> dict[str, Any]:
        return {"available": True, "reason": None}

    def params_schema(self) -> dict[str, Any]:
        return {"top_bytes": {"type": "int", "default": 16, "min": 1, "max": 256}}

    def run(self, data: bytes, params: dict[str, Any]) -> dict[str, Any]:
        counts = [0] * 256
        for b in data:
            counts[b] += 1
        total = len(data)
        printable = sum(counts[c] for c in range(0x20, 0x7f)) + \
            counts[0x09] + counts[0x0a] + counts[0x0d]
        ranked = sorted(range(256), key=lambda b: counts[b], reverse=True)
        top = [(b, counts[b]) for b in ranked[:params["top_bytes"]] if counts[b]]
        sigs = _identify(data)
        lines = [
            f"OVERVIEW of {total} bytes",
            f"whole-file Shannon entropy: {_shannon(counts, total):.4f} bits/byte",
            f"printable ratio: {printable / total:.4f}" if total else
            "printable ratio: 0",
            "",
            "signature observations:",
        ]
        if sigs:
            lines += [f"  offset {s['offset']}: {s['label']} (magic {s['magic']})"
                      for s in sigs]
        else:
            lines.append("  none matched the conservative signature table")
        lines += ["", f"top {len(top)} byte values by frequency:"]
        lines += [f"  0x{b:02x} ({b:3d}): {c} ({c / total:.4f})"
                  for b, c in top]
        report, truncated = _cap("\n".join(lines) + "\n")
        return {"report_text": report,
                "summary_line": (f"{total} B · entropy "
                                 f"{_shannon(counts, total):.2f} · "
                                 f"{len(sigs)} signature(s)"),
                "facts": {"bytes": total, "signatures": len(sigs),
                          "printable_ratio": round(printable / total, 4)
                          if total else 0.0},
                "truncated": truncated}


# ---------------------------------------------------------------------------
# strings@1
# ---------------------------------------------------------------------------

class StringsAdapter:
    id = "strings@1"

    def availability(self) -> dict[str, Any]:
        return {"available": True, "reason": None}

    def params_schema(self) -> dict[str, Any]:
        return {
            "min_len": {"type": "int", "default": 4, "min": 2, "max": 256},
            "max_results": {"type": "int", "default": 500, "min": 1,
                            "max": 20000},
            "offset": {"type": "int", "default": 0, "min": 0,
                       "max": 1 << 40},
            "length": {"type": "int", "default": 0, "min": 0, "max": 1 << 40},
            "encoding": {"type": "enum", "default": "ascii",
                         "choices": ["ascii", "utf16le"]},
        }

    def run(self, data: bytes, params: dict[str, Any]) -> dict[str, Any]:
        start = min(params["offset"], len(data))
        end = len(data) if params["length"] == 0 else \
            min(start + params["length"], len(data))
        window = data[start:end]
        min_len = params["min_len"]
        results: list[tuple[int, str]] = []

        if params["encoding"] == "ascii":
            run_start = None
            run_bytes: list[int] = []
            for i, b in enumerate(window):
                if 0x20 <= b < 0x7f:
                    if run_start is None:
                        run_start = i
                    run_bytes.append(b)
                else:
                    if run_start is not None and len(run_bytes) >= min_len:
                        results.append((start + run_start,
                                        bytes(run_bytes).decode("ascii")))
                    run_start, run_bytes = None, []
            if run_start is not None and len(run_bytes) >= min_len:
                results.append((start + run_start,
                                bytes(run_bytes).decode("ascii")))
        else:  # utf16le: printable ASCII followed by 0x00
            i = 0
            run_start = None
            chars: list[str] = []
            while i + 1 < len(window):
                lo, hi = window[i], window[i + 1]
                if 0x20 <= lo < 0x7f and hi == 0x00:
                    if run_start is None:
                        run_start = i
                    chars.append(chr(lo))
                    i += 2
                    continue
                if run_start is not None and len(chars) >= min_len:
                    results.append((start + run_start, "".join(chars)))
                run_start, chars = None, []
                i += 1
            if run_start is not None and len(chars) >= min_len:
                results.append((start + run_start, "".join(chars)))

        shown = results[:params["max_results"]]
        lines = [f"STRINGS (min_len={min_len}, encoding={params['encoding']}, "
                 f"window {start}..{end} of {len(data)} bytes)",
                 f"{len(results)} run(s) found; showing {len(shown)}", ""]
        # exact byte offsets — the whole point
        lines += [f"  0x{off:08x} ({off}): {text}" for off, text in shown]
        report, truncated = _cap("\n".join(lines) + "\n")
        truncated = truncated or len(shown) < len(results)
        if len(shown) < len(results) and not report.endswith(_TRUNCATION_NOTICE):
            report += (f"\n[RESULTS TRUNCATED — {len(results)} runs found, "
                       f"{len(shown)} shown; raise max_results to see more]\n")
        return {"report_text": report,
                "summary_line": f"{len(results)} strings · showing {len(shown)}",
                "facts": {"found": len(results), "shown": len(shown),
                          "window": [start, end]},
                "truncated": truncated}


# ---------------------------------------------------------------------------
# entropy@1
# ---------------------------------------------------------------------------

class EntropyAdapter:
    id = "entropy@1"

    def availability(self) -> dict[str, Any]:
        return {"available": True, "reason": None}

    def params_schema(self) -> dict[str, Any]:
        return {
            "block_bytes": {"type": "int", "default": 4096, "min": 256,
                            "max": 1 << 20},
            "max_blocks": {"type": "int", "default": 4096, "min": 1,
                           "max": 100000},
            "high_threshold": {"type": "int", "default": 7,  # ×/8 → 0.875
                               "min": 1, "max": 8},
        }

    def run(self, data: bytes, params: dict[str, Any]) -> dict[str, Any]:
        block = params["block_bytes"]
        threshold = params["high_threshold"]  # bits/byte, integer for determinism
        rows = []
        high_spans = 0
        offset = 0
        emitted = 0
        while offset < len(data) and emitted < params["max_blocks"]:
            chunk = data[offset:offset + block]
            counts = [0] * 256
            for b in chunk:
                counts[b] += 1
            entropy = _shannon(counts, len(chunk))
            flag = " HIGH" if entropy >= threshold else ""
            if flag:
                high_spans += 1
            rows.append(f"  0x{offset:08x} ({len(chunk):6d} B): "
                        f"{entropy:.4f} bits/byte{flag}")
            offset += block
            emitted += 1
        total_blocks = (len(data) + block - 1) // block
        lines = [f"ENTROPY (block_bytes={block}, high≥{threshold} bits/byte)",
                 f"{total_blocks} block(s) total; showing {emitted}",
                 f"{high_spans} high-entropy block(s) in the shown range", ""]
        lines += rows
        report, truncated = _cap("\n".join(lines) + "\n")
        truncated = truncated or emitted < total_blocks
        if emitted < total_blocks and not report.endswith(_TRUNCATION_NOTICE):
            report += (f"\n[BLOCKS TRUNCATED — {total_blocks} blocks total, "
                       f"{emitted} shown; raise max_blocks or block_bytes]\n")
        return {"report_text": report,
                "summary_line": (f"{total_blocks} blocks · {high_spans} high "
                                 f"(≥{threshold} b/B)"),
                "facts": {"blocks_total": total_blocks, "blocks_shown": emitted,
                          "high_entropy_blocks": high_spans},
                "truncated": truncated}


# ---------------------------------------------------------------------------
# hexdump@1
# ---------------------------------------------------------------------------

class HexdumpAdapter:
    id = "hexdump@1"
    MAX_WINDOW = 64 * 1024

    def availability(self) -> dict[str, Any]:
        return {"available": True, "reason": None}

    def params_schema(self) -> dict[str, Any]:
        return {
            "offset": {"type": "int", "default": 0, "min": 0, "max": 1 << 40},
            "length": {"type": "int", "default": 512, "min": 1,
                       "max": self.MAX_WINDOW},
        }

    def run(self, data: bytes, params: dict[str, Any]) -> dict[str, Any]:
        start = min(params["offset"], len(data))
        requested = params["length"]
        end = min(start + requested, len(data))
        window = data[start:end]
        lines = [f"HEXDUMP window {start}..{end} of {len(data)} bytes "
                 f"(requested {requested}, cap {self.MAX_WINDOW})", ""]
        for row_off in range(0, len(window), 16):
            row = window[row_off:row_off + 16]
            hex_part = " ".join(f"{b:02x}" for b in row).ljust(47)
            ascii_part = "".join(chr(b) if 0x20 <= b < 0x7f else "."
                                 for b in row)
            lines.append(f"  0x{start + row_off:08x}  {hex_part}  |{ascii_part}|")
        report, truncated = _cap("\n".join(lines) + "\n")
        # the window is hard-capped at MAX_WINDOW by the schema; note when the
        # requested length exceeded what the file (or window) could provide
        clipped = end - start < requested and end < len(data)
        return {"report_text": report,
                "summary_line": f"{end - start} B dumped from 0x{start:08x}",
                "facts": {"start": start, "end": end,
                          "bytes_dumped": end - start,
                          "requested": requested},
                "truncated": truncated or clipped}


# ---------------------------------------------------------------------------
# structure@1 — conservative headers only, NO speculative parsing
# ---------------------------------------------------------------------------

class StructureAdapter:
    id = "structure@1"

    def availability(self) -> dict[str, Any]:
        return {"available": True, "reason": None}

    def params_schema(self) -> dict[str, Any]:
        return {"max_entries": {"type": "int", "default": 200, "min": 1,
                                "max": 5000}}

    def run(self, data: bytes, params: dict[str, Any]) -> dict[str, Any]:
        limit = params["max_entries"]
        lines = [f"STRUCTURE (conservative — recognized headers only) of "
                 f"{len(data)} bytes", ""]
        facts: dict[str, Any] = {"container": None, "entries": 0}
        try:
            if data.startswith(b"\x7fELF"):
                lines += self._elf(data, limit, facts)
            elif data.startswith(b"MZ"):
                lines += self._pe(data, limit, facts)
            elif data.startswith(b"PK\x03\x04"):
                lines += self._zip(data, limit, facts)
            elif data.startswith(b"\x1f\x8b"):
                lines += self._gzip(data, facts)
            else:
                lines.append("no recognized container header — nothing is "
                             "parsed speculatively; use overview@1 / strings@1 "
                             "/ entropy@1 to explore")
        except Exception as exc:
            # a malformed header must degrade to an honest note, never a crash
            lines.append(f"header present but not cleanly parseable "
                         f"({type(exc).__name__}) — stopping conservatively "
                         "rather than guessing")
        report, truncated = _cap("\n".join(lines) + "\n")
        return {"report_text": report,
                "summary_line": (f"{facts['container'] or 'no container'} · "
                                 f"{facts['entries']} entr"
                                 f"{'y' if facts['entries'] == 1 else 'ies'}"),
                "facts": facts, "truncated": truncated}

    def _u(self, data: bytes, off: int, size: int, little: bool) -> int:
        return int.from_bytes(data[off:off + size],
                              "little" if little else "big")

    def _elf(self, data, limit, facts):
        facts["container"] = "ELF"
        little = data[5] == 1
        is64 = data[4] == 2
        out = [f"ELF: {'64' if is64 else '32'}-bit, "
               f"{'little' if little else 'big'}-endian"]
        # section header table — headers only, names not chased into strtab
        if is64:
            e_shoff = self._u(data, 40, 8, little)
            e_shentsize = self._u(data, 58, 2, little)
            e_shnum = self._u(data, 60, 2, little)
        else:
            e_shoff = self._u(data, 32, 4, little)
            e_shentsize = self._u(data, 46, 2, little)
            e_shnum = self._u(data, 48, 2, little)
        out.append(f"section headers: {e_shnum} at offset {e_shoff} "
                   f"(entsize {e_shentsize})")
        shown = min(e_shnum, limit)
        for i in range(shown):
            base = e_shoff + i * e_shentsize
            if base + e_shentsize > len(data):
                out.append(f"  [section {i}] header runs past EOF — stopping")
                break
            sh_type = self._u(data, base + (4 if not is64 else 4), 4, little)
            out.append(f"  [section {i}] type=0x{sh_type:08x}")
        facts["entries"] = shown
        return out

    def _pe(self, data, limit, facts):
        facts["container"] = "PE"
        pe_off = self._u(data, 0x3c, 4, True)
        if data[pe_off:pe_off + 4] != b"PE\x00\x00":
            return ["MZ header present but no PE signature at e_lfanew — "
                    "stopping conservatively"]
        num_sections = self._u(data, pe_off + 6, 2, True)
        opt_size = self._u(data, pe_off + 20, 2, True)
        sect_base = pe_off + 24 + opt_size
        out = [f"PE: {num_sections} section(s)"]
        shown = min(num_sections, limit)
        for i in range(shown):
            base = sect_base + i * 40
            name = data[base:base + 8].rstrip(b"\x00").decode("latin-1", "replace")
            vsize = self._u(data, base + 8, 4, True)
            out.append(f"  [section {i}] {name!r} virtual_size={vsize}")
        facts["entries"] = shown
        return out

    def _zip(self, data, limit, facts):
        facts["container"] = "ZIP"
        # walk local file headers conservatively; stop at the first non-header
        out = ["ZIP local file headers:"]
        off = 0
        count = 0
        while off + 30 <= len(data) and data[off:off + 4] == b"PK\x03\x04" \
                and count < limit:
            name_len = self._u(data, off + 26, 2, True)
            extra_len = self._u(data, off + 28, 2, True)
            comp_size = self._u(data, off + 18, 4, True)
            name = data[off + 30:off + 30 + name_len].decode("utf-8", "replace")
            out.append(f"  {name!r} compressed={comp_size}")
            off += 30 + name_len + extra_len + comp_size
            count += 1
        facts["entries"] = count
        if count == 0:
            out.append("  (no cleanly-walkable local headers)")
        return out

    def _gzip(self, data, facts):
        facts["container"] = "gzip"
        facts["entries"] = 1
        flg = data[3]
        mtime = self._u(data, 4, 4, True)
        out = [f"gzip: flags=0x{flg:02x}, mtime={mtime}"]
        if flg & 0x08:  # FNAME present
            end = data.find(b"\x00", 10)
            if 10 <= end != -1:
                out.append(f"  original name: "
                           f"{data[10:end].decode('latin-1', 'replace')!r}")
        return out


# ---------------------------------------------------------------------------
# binwalk@1 — external tool, SCAN/IDENTIFY ONLY (no extraction)
# ---------------------------------------------------------------------------

class BinwalkAdapter:
    """Signature scan via the external `binwalk` tool through the allowlisted
    executor. This revision is scan/identify ONLY — extraction (`-e`/`--dd`/
    `--run-as`) is never passed and is explicitly refused. A future
    `binwalk-extract@1` gets its own security review."""

    id = "binwalk@1"
    tool_id = "binwalk"

    def availability(self) -> dict[str, Any]:
        from adapters import projects_tool_exec
        probe = projects_tool_exec.probe(self.tool_id)
        return {"available": bool(probe.get("available")),
                "reason": probe.get("reason"),
                "version": probe.get("version"),
                "external": True}

    def params_schema(self) -> dict[str, Any]:
        return {"timeout_s": {"type": "int", "default": 60, "min": 5,
                              "max": 600}}

    def run(self, data: bytes, params: dict[str, Any]) -> dict[str, Any]:
        from adapters import projects_tool_exec
        # scan/identify only: -B signature scan, no -e/--dd/--extract EVER.
        result = projects_tool_exec.execute(
            self.tool_id,
            args=["-B", projects_tool_exec.INPUT_TOKEN],
            input_file_bytes=data, timeout_s=params["timeout_s"])
        if not result.get("ok"):
            return {"failed": True, "code": result.get("code"),
                    "detail": result.get("detail"),
                    "tool": result.get("evidence"),
                    "stderr": result.get("stderr")}
        signatures = _parse_binwalk(result["stdout"])
        lines = [f"BINWALK signature scan (identify only — extraction "
                 f"disabled in {self.id})",
                 f"tool: {result['evidence'].get('exe')} "
                 f"{result['evidence'].get('version') or '(version unknown)'}",
                 f"argv: {' '.join(result['evidence'].get('argv_template') or [])}",
                 f"{len(signatures)} signature(s):", ""]
        for sig in signatures:
            lines.append(f"  offset 0x{sig['offset']:08x} ({sig['offset']}): "
                         f"{sig['description']}")
        if result.get("stdout_capped"):
            lines.append("\n[TOOL STDOUT TRUNCATED at the executor cap]")
        report, capped = _cap("\n".join(lines) + "\n")
        return {"report_text": report,
                "summary_line": f"{len(signatures)} signature(s) · "
                                f"{result['evidence'].get('exe')} "
                                f"{result['evidence'].get('version') or '?'}",
                "facts": {"signatures": len(signatures),
                          "extraction_enabled": False},
                "tool": result["evidence"],
                "truncated": capped or result.get("stdout_capped", False)}


def _parse_binwalk(stdout: str) -> list[dict[str, Any]]:
    """binwalk -B table: `DECIMAL  HEXADECIMAL  DESCRIPTION`. Conservative —
    a line whose first two columns are not int/hex is skipped."""
    out = []
    for line in stdout.splitlines():
        parts = line.split(None, 2)
        if len(parts) < 3:
            continue
        dec, hexcol, desc = parts
        if not dec.isdigit() or not hexcol.lower().startswith("0x"):
            continue
        try:
            offset = int(dec)
        except ValueError:
            continue
        out.append({"offset": offset, "hex": hexcol, "description": desc.strip()})
    return out


# ---------------------------------------------------------------------------
# capstone-disasm@1 — bounded disassembly via the capstone Python library
# ---------------------------------------------------------------------------

# architecture must be SUPPLIED and supported — never guessed from bytes.
CAPSTONE_ARCHS = {
    "x86-64": ("CS_ARCH_X86", "CS_MODE_64"),
    "x86-32": ("CS_ARCH_X86", "CS_MODE_32"),
    "arm": ("CS_ARCH_ARM", "CS_MODE_ARM"),
    "thumb": ("CS_ARCH_ARM", "CS_MODE_THUMB"),
    "arm64": ("CS_ARCH_ARM64", "CS_MODE_ARM"),
    "mips32": ("CS_ARCH_MIPS", "CS_MODE_MIPS32"),
    "mips64": ("CS_ARCH_MIPS", "CS_MODE_MIPS64"),
}
CAPSTONE_MAX_BYTES = 64 * 1024   # hard cap: no accidental 128 MB disassembly


class CapstoneDisasmAdapter:
    """Bounded disassembly via the `capstone` Python library. Architecture is
    REQUIRED and must be supported — never inferred from the bytes. Analyzed
    length is hard-capped so an operator cannot disassemble a whole firmware
    image by accident."""

    id = "capstone-disasm@1"

    def availability(self) -> dict[str, Any]:
        try:
            import capstone
            return {"available": True, "reason": None, "external": True,
                    "version": getattr(capstone, "__version__", None)}
        except ImportError:
            return {"available": False, "external": True,
                    "reason": "the capstone Python module is not installed — "
                              "install it for this adapter (nothing is faked)"}

    def params_schema(self) -> dict[str, Any]:
        return {
            "arch": {"type": "enum", "default": "x86-64",
                     "choices": sorted(CAPSTONE_ARCHS)},
            "endian": {"type": "enum", "default": "little",
                       "choices": ["little", "big"]},
            "offset": {"type": "int", "default": 0, "min": 0, "max": 1 << 40},
            "length": {"type": "int", "default": 256, "min": 1,
                       "max": CAPSTONE_MAX_BYTES},
            "base_address": {"type": "int", "default": 0, "min": 0,
                             "max": (1 << 64) - 1},
            "max_instructions": {"type": "int", "default": 2000, "min": 1,
                                 "max": 100000},
        }

    def run(self, data: bytes, params: dict[str, Any]) -> dict[str, Any]:
        import capstone

        arch_name = params["arch"]           # REQUIRED (schema default is a
        if arch_name not in CAPSTONE_ARCHS:  # supported arch, never "guess")
            return {"failed": True, "code": "ARCH_REQUIRED",
                    "detail": f"architecture {arch_name!r} is not supported; "
                              f"supported: {sorted(CAPSTONE_ARCHS)}"}
        arch_const, mode_const = CAPSTONE_ARCHS[arch_name]
        mode = getattr(capstone, mode_const)
        if params["endian"] == "big":
            mode |= capstone.CS_MODE_BIG_ENDIAN
        else:
            mode |= capstone.CS_MODE_LITTLE_ENDIAN

        start = min(params["offset"], len(data))
        end = min(start + params["length"], len(data))
        window = data[start:end]            # length already schema-capped
        base = params["base_address"]

        md = capstone.Cs(getattr(capstone, arch_const), mode)
        lines = [f"CAPSTONE disassembly — arch={arch_name} endian="
                 f"{params['endian']}",
                 f"window bytes {start}..{end} of {len(data)} "
                 f"(cap {CAPSTONE_MAX_BYTES}); base 0x{base:x}", ""]
        count = 0
        for insn in md.disasm(window, base):
            if count >= params["max_instructions"]:
                break
            file_off = start + (insn.address - base)
            raw = insn.bytes.hex()
            lines.append(f"  file 0x{file_off:08x}  va 0x{insn.address:08x}  "
                         f"{raw:<20} {insn.mnemonic} {insn.op_str}".rstrip())
            count += 1
        if count == 0:
            lines.append("  (no instructions decoded — wrong arch/mode, or "
                         "non-code bytes; capstone decoded nothing)")
        report, capped = _cap("\n".join(lines) + "\n")
        return {"report_text": report,
                "summary_line": f"{count} instruction(s) · {arch_name} · "
                                f"bytes {start}..{end}",
                "facts": {"arch": arch_name, "endian": params["endian"],
                          "window": [start, end], "instructions": count,
                          "base_address": base},
                "tool": {"library": "capstone",
                         "version": getattr(capstone, "__version__", None),
                         "arch": arch_name, "mode": params["endian"]},
                "truncated": capped or count >= params["max_instructions"]}


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------

_ADAPTERS: dict[str, Any] = {a.id: a for a in (
    OverviewAdapter(), StringsAdapter(), EntropyAdapter(),
    HexdumpAdapter(), StructureAdapter(),
    BinwalkAdapter(), CapstoneDisasmAdapter())}


def ids() -> list[str]:
    return list(_ADAPTERS)


def get(adapter_id: str):
    return _ADAPTERS.get(str(adapter_id or ""))


def availability_all() -> list[dict[str, Any]]:
    out = []
    for adapter_id, adapter in _ADAPTERS.items():
        avail = adapter.availability()
        out.append({"id": adapter_id, **avail,
                    "params_schema": adapter.params_schema()})
    return out
