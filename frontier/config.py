"""One canonical, portable fleet configuration.

``fleet.json`` is the entire environment of a Frontier Foundation Alpha installation. Nothing
else in this distribution hardcodes a machine name, an address, a port, a model id
or a filesystem path. Every command reads this file and nothing else.

The shape is reused, not invented:

* field names (``endpoint``, ``model``, ``contextLimit``, ``apiKeyEnv``) follow the
  roster that already worked in Agent Link
  (``nation-labs-r0/work/agent-link-8824/config.json``);
* ``present`` and the routing of every role to the coordinator when no other
  machine exists follow Faktranet R1's ``vacant`` rows
  (``faktranet-r1/backend/app/nodes.json``);
* an endpoint that does not answer is *reported*, never substituted, following
  Ansel's refusal behaviour (``ansel-r0/ansel/fleet.py``).
"""

from __future__ import annotations

import datetime
import json
import os
import re
import tempfile
from pathlib import Path

STATE_ENV = "FRONTIER_STATE_DIR"
CONFIG_NAME = "fleet.json"
IDENTITIES_DIRNAME = "identities"
TRANSCRIPTS_DIRNAME = "transcripts"

DEFAULT_ENDPOINT = "http://127.0.0.1:8080/v1"
DEFAULT_CONTEXT = 8192
DEFAULT_MACHINE_ID = "coordinator"

ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
MODES = ("single", "multi")


class ConfigError(Exception):
    """A configuration problem the operator can fix."""


# --------------------------------------------------------------------------- paths


def default_state_dir() -> Path:
    """Where configuration and identities live between runs.

    ``FRONTIER_STATE_DIR`` wins; otherwise the platform's per-user data directory,
    the same pattern the Faktranet launcher used for ``%LOCALAPPDATA%\\Faktranet``.
    """
    override = os.environ.get(STATE_ENV, "").strip()
    if override:
        return Path(override).expanduser()
    if os.name == "nt":
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "AI-NATION-FRONTIER"
    base = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(base) / "ai-nation-frontier"


def config_path(state: Path) -> Path:
    return Path(state) / CONFIG_NAME


def identities_dir(state: Path) -> Path:
    return Path(state) / IDENTITIES_DIRNAME


def transcripts_dir(state: Path) -> Path:
    return Path(state) / TRANSCRIPTS_DIRNAME


# ------------------------------------------------------------------------- helpers


def normalize_id(value: str, what: str = "id") -> str:
    text = str(value or "").strip().lower().replace(" ", "-").replace("_", "-")
    if not ID_RE.match(text):
        raise ConfigError(
            f"{what} {value!r} is not usable: use 1-32 lowercase letters, digits or dashes"
        )
    return text


def _today() -> str:
    return datetime.date.today().isoformat()


# ------------------------------------------------------------------------- defaults


def empty_config(
    endpoint: str = DEFAULT_ENDPOINT,
    model: str = "",
    machine_id: str = DEFAULT_MACHINE_ID,
    machine_name: str | None = None,
    context: int | None = None,
) -> dict:
    """A valid single-machine configuration: one coordinator, no other machines."""
    machine_id = normalize_id(machine_id, "machine id")
    return {
        "version": 1,
        "mode": "single",
        "coordinator": machine_id,
        "machines": [
            {
                "id": machine_id,
                "name": (machine_name or "This computer").strip() or "This computer",
                "role": "coordinator",
                "endpoint": str(endpoint).strip().rstrip("/"),
                "model": str(model or "").strip(),
                "contextLimit": int(context or DEFAULT_CONTEXT),
                "apiKeyEnv": None,
                "present": True,
                "addedAt": _today(),
            }
        ],
        "identities": [],
        "apps": {"console": True},
    }


# ------------------------------------------------------------------------ validate


def validate(config: dict) -> dict:
    if not isinstance(config, dict):
        raise ConfigError("fleet.json must contain a JSON object")
    if config.get("version") != 1:
        raise ConfigError("unsupported fleet.json version (expected 1)")
    if config.get("mode") not in MODES:
        raise ConfigError("mode must be one of: " + ", ".join(MODES))

    machines = config.get("machines")
    if not isinstance(machines, list) or not machines:
        raise ConfigError("machines must be a non-empty list")

    seen: set[str] = set()
    for row in machines:
        if not isinstance(row, dict):
            raise ConfigError("each machine must be an object")
        mid = row.get("id")
        if not isinstance(mid, str) or not ID_RE.match(mid):
            raise ConfigError(f"invalid machine id {mid!r}")
        if mid in seen:
            raise ConfigError(f"duplicate machine id {mid!r}")
        seen.add(mid)
        endpoint = row.get("endpoint")
        if not isinstance(endpoint, str) or not endpoint.strip():
            raise ConfigError(f"machine {mid!r} has no endpoint")
        if not endpoint.startswith(("http://", "https://")):
            raise ConfigError(f"machine {mid!r} endpoint must start with http:// or https://")
        context = row.get("contextLimit", DEFAULT_CONTEXT)
        if not isinstance(context, int) or context <= 0:
            raise ConfigError(f"machine {mid!r} contextLimit must be a positive integer")
        key_env = row.get("apiKeyEnv")
        if key_env is not None and not isinstance(key_env, str):
            raise ConfigError(f"machine {mid!r} apiKeyEnv must be a variable name or null")

    coordinator = config.get("coordinator")
    if coordinator not in seen:
        raise ConfigError("coordinator must name one of the registered machines")

    identities = config.get("identities", [])
    if not isinstance(identities, list):
        raise ConfigError("identities must be a list")
    ids: set[str] = set()
    for row in identities:
        if not isinstance(row, dict):
            raise ConfigError("each identity binding must be an object")
        iid = row.get("id")
        if not isinstance(iid, str) or not ID_RE.match(iid):
            raise ConfigError(f"invalid identity id {iid!r}")
        if iid in ids:
            raise ConfigError(f"duplicate identity id {iid!r}")
        ids.add(iid)
        if row.get("machine") not in seen:
            raise ConfigError(
                f"identity {iid!r} is bound to unknown machine {row.get('machine')!r}"
            )

    if not isinstance(config.get("apps", {}), dict):
        raise ConfigError("apps must be an object")
    return config


# ---------------------------------------------------------------------- load/save


def load(state: Path) -> dict:
    path = config_path(state)
    if not path.exists():
        raise ConfigError(
            f"no configuration at {path}\n"
            "Run:  python run.py init"
        )
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ConfigError(f"{path} could not be read as JSON: {exc}") from exc
    return validate(data)


def save(state: Path, config: dict) -> Path:
    validate(config)
    state = Path(state)
    state.mkdir(parents=True, exist_ok=True)
    path = config_path(state)
    handle, tmp = tempfile.mkstemp(dir=str(state), prefix=".fleet-", suffix=".json")
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as stream:
            json.dump(config, stream, indent=2)
            stream.write("\n")
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return path


# ------------------------------------------------------------------------ machines


def find_machine(config: dict, machine_id: str | None = None) -> dict:
    wanted = machine_id or config.get("coordinator")
    for row in config.get("machines", []):
        if row.get("id") == wanted:
            return row
    raise ConfigError(f"no machine with id {wanted!r}")


def add_machine(
    config: dict,
    machine_id: str,
    name: str,
    endpoint: str,
    model: str = "",
    context: int | None = None,
    api_key_env: str | None = None,
    present: bool = False,
) -> dict:
    """Register a machine that does not have to be switched on right now."""
    machine_id = normalize_id(machine_id, "machine id")
    if any(row.get("id") == machine_id for row in config["machines"]):
        raise ConfigError(f"machine {machine_id!r} is already registered")
    endpoint = str(endpoint or "").strip().rstrip("/")
    if not endpoint.startswith(("http://", "https://")):
        raise ConfigError("endpoint must start with http:// or https://")
    row = {
        "id": machine_id,
        "name": (name or machine_id).strip() or machine_id,
        "role": "worker",
        "endpoint": endpoint,
        "model": str(model or "").strip(),
        "contextLimit": int(context or DEFAULT_CONTEXT),
        "apiKeyEnv": (api_key_env or None),
        "present": bool(present),
        "addedAt": _today(),
    }
    config["machines"].append(row)
    config["mode"] = "multi"
    return row


def bind_identity(config: dict, identity_id: str, machine_id: str) -> dict:
    identity_id = normalize_id(identity_id, "identity id")
    find_machine(config, machine_id)
    for row in config.setdefault("identities", []):
        if row.get("id") == identity_id:
            row["machine"] = machine_id
            return row
    row = {"id": identity_id, "machine": machine_id}
    config["identities"].append(row)
    return row


def primary_identity(config: dict) -> str | None:
    rows = config.get("identities") or []
    return rows[0]["id"] if rows else None
