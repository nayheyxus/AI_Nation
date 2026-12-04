"""Intelligence identities: one readable file per identity, no code change needed.

This is the mechanism the Nation Labs handbook already used
(``nation-labs-r0/identities/*.md`` read by ``lib/registry.js``); here the file
lives in the operator's own state directory so a public installation never needs
to edit the program.

File format, deliberately plain::

    # Vale

    You coordinate. Keep answers short and say what you did not check.

The first ``# `` heading is the display name; everything after it is the
instruction text sent as the system prompt.
"""

from __future__ import annotations

from pathlib import Path

from . import config as cfg


def path_for(state: Path, identity_id: str) -> Path:
    return cfg.identities_dir(state) / f"{cfg.normalize_id(identity_id, 'identity id')}.md"


def default_text() -> str:
    return (
        "You are a local intelligence on the operator's own computer.\n"
        "Answer from what you know, keep replies short, and say plainly when you are "
        "not sure instead of inventing detail.\n"
        "You have no internet access and no tools. Never claim to have run or seen "
        "anything you did not."
    )


def create(
    state: Path,
    identity_id: str,
    name: str | None = None,
    text: str | None = None,
    force: bool = False,
) -> Path:
    path = path_for(state, identity_id)
    if path.exists() and not force:
        raise cfg.ConfigError(
            f"identity {identity_id!r} already exists at {path} (use --force to replace)"
        )
    path.parent.mkdir(parents=True, exist_ok=True)
    display = (name or identity_id.replace("-", " ").title()).strip()
    body = (text if text is not None else default_text()).strip()
    path.write_text(f"# {display}\n\n{body}\n", encoding="utf-8", newline="\n")
    return path


def load(state: Path, identity_id: str) -> dict:
    path = path_for(state, identity_id)
    if not path.exists():
        known = ", ".join(row["id"] for row in list_all(state)) or "none"
        raise cfg.ConfigError(
            f"no identity {identity_id!r} at {path} (known identities: {known})\n"
            f"Run:  python run.py identity add {identity_id}"
        )
    raw = path.read_text(encoding="utf-8")
    name = identity_id.replace("-", " ").title()
    body_lines = raw.splitlines()
    for index, line in enumerate(body_lines):
        if line.startswith("# "):
            name = line[2:].strip() or name
            body_lines = body_lines[index + 1 :]
            break
    return {"id": identity_id, "name": name, "text": "\n".join(body_lines).strip()}


def system_prompt(identity: dict) -> str:
    text = identity.get("text") or ""
    return f"You are {identity['name']}.\n\n{text}".strip()


def list_all(state: Path) -> list[dict]:
    directory = cfg.identities_dir(state)
    if not directory.is_dir():
        return []
    rows = []
    for path in sorted(directory.glob("*.md")):
        try:
            rows.append(load(state, path.stem))
        except (OSError, cfg.ConfigError):
            continue
    return rows
