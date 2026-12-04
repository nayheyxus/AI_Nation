"""Verified facts for this installation.

The original laboratory's hardware inventory, hostnames and addresses are not
published, so this module ships empty. An operator may record measurements of
their own machines here; the shape is a mapping of node id to a list of strings,
exactly as the application already expects.

`FACT_CONFLICT_PATTERNS` stays part of the public surface because `normalize.py`
imports it, but it ships with no patterns: this installation has no laboratory
facts for a model answer to contradict.
"""

from __future__ import annotations

VERIFIED_LAB_FACTS: dict[str, list[str]] = {}

FACT_CONFLICT_PATTERNS: list[tuple[str, str]] = []


def facts_as_text() -> str:
    lines = ["VERIFIED FACTS (measurements recorded by this installation):", ""]
    for node, items in VERIFIED_LAB_FACTS.items():
        lines.append(f"[{node}]")
        for item in items:
            lines.append(f"- {item}")
        lines.append("")
    if not VERIFIED_LAB_FACTS:
        lines.append("None recorded. This installation has no laboratory inventory.")
    return "\n".join(lines).rstrip()
