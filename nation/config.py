"""One portable configuration for the whole AI NATION installation.

The Public Edition reuses Frontier's ``fleet.json`` instead of inventing another
orchestration file. Frontier already stores machines, endpoints, models and
identity bindings there, and its loader validates them. This module adds only the
nation-level fields a graphical installation needs:

* ``nation``  — the operator's name for their nation (display only);
* ``ports``   — loopback ports for the graphical applications;
* ``apps``    — which applications this installation has turned on.

Nothing here contains a machine name, an address, a port or a path from the
original laboratory. Every one of those values comes from the operator's own
file, which lives in their own state directory.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

from frontier import config as frontier
from frontier import identities as frontier_identities

DEFAULT_PORTS: dict[str, int] = {
    "controlCenter": 8787,
    "aero": 8860,
    "collective": 8899,
}

DEFAULT_APPS: dict[str, bool] = {
    "console": True,
    "controlCenter": True,
    "aero": True,
    "collective": False,
    "networkNation": True,
}

DEFAULT_NATION_NAME = "My Nation"
MAX_PORT = 65535


class NationError(Exception):
    """A problem the operator can fix themselves."""


# --------------------------------------------------------------------------- paths


def repo_root() -> Path:
    return Path(__file__).resolve().parents[1]


def state_dir(override: str | None = None) -> Path:
    """The operator's own state directory (same rule Frontier already uses)."""
    if override:
        return Path(override).expanduser()
    return frontier.default_state_dir()


def config_path(state: Path) -> Path:
    return frontier.config_path(Path(state))


def apps_root(state: Path) -> Path:
    return Path(state) / "apps"


def identities_dir(state: Path) -> Path:
    """Where an installation keeps its intelligence files (one .md each)."""
    return Path(state) / "identities"


def app_dir(state: Path, app_id: str) -> Path:
    return apps_root(state) / app_id


# ------------------------------------------------------------------------ defaults


def _clean_ports(raw: Any) -> dict[str, int]:
    ports = dict(DEFAULT_PORTS)
    if isinstance(raw, dict):
        for key, value in raw.items():
            if key not in ports:
                continue
            try:
                number = int(value)
            except (TypeError, ValueError):
                continue
            if 1 <= number <= MAX_PORT:
                ports[key] = number
    return ports


def _clean_apps(raw: Any) -> dict[str, bool]:
    apps = dict(DEFAULT_APPS)
    if isinstance(raw, dict):
        for key, value in raw.items():
            if key in apps and isinstance(value, bool):
                apps[key] = value
    return apps


def extend(config: dict) -> dict:
    """Add the nation-level fields to a validated Frontier configuration."""
    if not isinstance(config, dict):
        raise NationError("the configuration is not a JSON object")
    name = config.get("nation")
    if not isinstance(name, str) or not name.strip():
        config["nation"] = DEFAULT_NATION_NAME
    else:
        config["nation"] = name.strip()
    config["ports"] = _clean_ports(config.get("ports"))
    config["apps"] = _clean_apps(config.get("apps"))
    return config


def create(
    nation: str,
    computer: str,
    machine_id: str,
    endpoint: str,
    model: str,
    context: int | None = None,
) -> dict:
    """A valid single-computer installation."""
    config = frontier.empty_config(
        endpoint=endpoint,
        model=model,
        machine_id=machine_id,
        machine_name=computer,
        context=context,
    )
    config["nation"] = (nation or DEFAULT_NATION_NAME).strip() or DEFAULT_NATION_NAME
    return extend(config)


# ---------------------------------------------------------------------- load/save


def exists(state: Path) -> bool:
    return config_path(state).exists()


def load(state: Path) -> dict:
    try:
        return extend(frontier.load(Path(state)))
    except frontier.ConfigError as exc:
        raise NationError(str(exc)) from exc


def save(state: Path, config: dict) -> Path:
    try:
        return frontier.save(Path(state), extend(config))
    except frontier.ConfigError as exc:
        raise NationError(str(exc)) from exc


def load_or_empty(state: Path) -> dict:
    """Never raise: used by launchers that must explain a missing setup."""
    try:
        return load(state)
    except NationError:
        return extend(copy.deepcopy(frontier.empty_config()))


# ----------------------------------------------------------------------- accessors


def nation_name(config: dict) -> str:
    return str(config.get("nation") or DEFAULT_NATION_NAME)


def ports(config: dict) -> dict[str, int]:
    return _clean_ports(config.get("ports"))


def port(config: dict, app_id: str) -> int:
    return ports(config).get(app_id, DEFAULT_PORTS.get(app_id, 0))


def app_enabled(config: dict, app_id: str) -> bool:
    return bool(_clean_apps(config.get("apps")).get(app_id, False))


def machines(config: dict) -> list[dict]:
    return list(config.get("machines") or [])


def coordinator(config: dict) -> dict:
    wanted = config.get("coordinator")
    for row in machines(config):
        if row.get("id") == wanted:
            return row
    raise NationError("the configuration has no coordinator machine")


def machine(config: dict, machine_id: str | None = None) -> dict:
    wanted = machine_id or config.get("coordinator")
    for row in machines(config):
        if row.get("id") == wanted:
            return row
    raise NationError(f"no machine with id {wanted!r}")


def workers(config: dict) -> list[dict]:
    capital = config.get("coordinator")
    return [row for row in machines(config) if row.get("id") != capital]


def identity_rows(config: dict) -> list[dict]:
    return list(config.get("identities") or [])


def identity_names(state: Path) -> list[dict]:
    return frontier_identities.list_all(Path(state))


def identity_prompt(state: Path, identity_id: str) -> str:
    try:
        row = frontier_identities.load(Path(state), identity_id)
    except frontier.ConfigError as exc:
        raise NationError(str(exc)) from exc
    return frontier_identities.system_prompt(row)


def first_identity(state: Path, config: dict) -> dict | None:
    rows = identity_rows(config)
    if rows:
        try:
            return frontier_identities.load(Path(state), rows[0]["id"])
        except frontier.ConfigError:
            return None
    names = identity_names(state)
    return names[0] if names else None


# ------------------------------------------------------------------------ mutators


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
    try:
        return frontier.add_machine(
            config,
            machine_id=machine_id,
            name=name,
            endpoint=endpoint,
            model=model,
            context=context,
            api_key_env=api_key_env,
            present=present,
        )
    except frontier.ConfigError as exc:
        raise NationError(str(exc)) from exc


def add_identity(state: Path, config: dict, identity_id: str, name: str | None = None,
                 text: str | None = None) -> dict:
    """Create the identity file and bind it to the coordinator."""
    try:
        frontier_identities.create(Path(state), identity_id, name=name, text=text)
        frontier.bind_identity(config, identity_id, config["coordinator"])
    except frontier.ConfigError as exc:
        raise NationError(str(exc)) from exc
    return {"id": identity_id, "name": name or identity_id.replace("-", " ").title()}


def update_machine(config: dict, machine_id: str, **fields: Any) -> dict:
    row = machine(config, machine_id)
    for key, value in fields.items():
        if value is None:
            continue
        if key == "endpoint":
            value = str(value).strip().rstrip("/")
        row[key] = value
    return row


def set_apps(config: dict, updates: dict[str, bool]) -> dict:
    apps = _clean_apps(config.get("apps"))
    for key, value in updates.items():
        if key in apps:
            apps[key] = bool(value)
    config["apps"] = apps
    return config


def set_nation(config: dict, name: str) -> dict:
    config["nation"] = (name or DEFAULT_NATION_NAME).strip() or DEFAULT_NATION_NAME
    return config


def as_json(config: dict) -> str:
    return json.dumps(config, indent=2, sort_keys=False)
