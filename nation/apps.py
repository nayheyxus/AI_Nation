"""The application registry and the portable configuration each app is given.

Every application here is the existing AI NATION application. This module does not
implement a frontend: it writes the configuration that application already reads,
using the operator's own values instead of the laboratory's.
"""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any

from . import config as cfg

# state reported by the inventory
SHIPPED = "shipped"
OPTIONAL = "optional"
EXPERIMENTAL = "experimental"

APPS: list[dict[str, Any]] = [
    {
        "id": "control-center",
        "name": "Control Center",
        "kind": "graphical",
        "runtime": "python",
        "status": SHIPPED,
        "config": "controlCenter",
        "description": "Fleet dashboard and API: machines, endpoint health, live model, "
                       "identities and 'Ask the Lab'.",
        "launch": "python nation.py launch control-center",
    },
    {
        "id": "aero",
        "name": "Aero",
        "kind": "graphical",
        "runtime": "node",
        "status": SHIPPED,
        "config": "aero",
        "description": "Intelligence interaction workspace: sessions, streaming replies, "
                       "the Commons room and artifact workspace.",
        "launch": "python nation.py launch aero",
    },
    {
        "id": "collective",
        "name": "Collective",
        "kind": "graphical",
        "runtime": "node",
        "status": OPTIONAL,
        "config": "collective",
        "description": "Fleet collaboration: shared rooms, scheduled turns and operator-gated "
                       "tools. Off by default; needs one model per machine it uses.",
        "launch": "python nation.py launch collective",
    },
    {
        "id": "aero-mobile",
        "name": "Aero Mobile",
        "kind": "web",
        "runtime": "node",
        "status": OPTIONAL,
        "config": "aero",
        "description": "Installable PWA and its loopback gateway. Desktop browsers use Aero "
                       "itself; the gateway is for a phone on your own network.",
        "launch": "python nation.py launch aero-mobile",
    },
    {
        "id": "network-nation",
        "name": "Network Nation",
        "kind": "console",
        "runtime": "python",
        "status": SHIPPED,
        "config": None,
        "description": "Offline LAN measurement of the machines you name: latency, throughput "
                       "and a local dashboard.",
        "launch": "python nation.py launch network-nation",
    },
]


def app(app_id: str) -> dict[str, Any]:
    for row in APPS:
        if row["id"] == app_id:
            return row
    raise cfg.NationError(f"unknown application {app_id!r} (try: {', '.join(a['id'] for a in APPS)})")


def apps_path() -> Path:
    return cfg.repo_root() / "apps"


def app_root(app_id: str) -> Path:
    return apps_path() / app_id


# ------------------------------------------------------------------ value helpers


def _health_url(endpoint: str) -> str:
    base = str(endpoint or "").rstrip("/")
    root = base[:-3] if base.endswith("/v1") else base
    return root + "/health"


def _host_port(endpoint: str) -> str:
    text = str(endpoint or "")
    for prefix in ("http://", "https://"):
        if text.startswith(prefix):
            text = text[len(prefix):]
    return text.rstrip("/")


def _model_name(model: str) -> str:
    stem = str(model or "").rsplit("/", 1)[-1]
    return stem or "model"


def _glyph(name: str) -> str:
    parts = [p for p in str(name or "").replace("-", " ").split() if p]
    if len(parts) >= 2:
        return (parts[0][:1] + parts[1][:1]).upper()
    return (parts[0][:2] if parts else "AI").upper()


def _identity_text(state: Path, identity_id: str) -> str:
    try:
        return cfg.identity_prompt(state, identity_id)
    except cfg.NationError:
        return "You are a local intelligence on the operator's computer."


# ------------------------------------------------------------- Control Center


def control_center_config(config: dict, state: Path) -> dict:
    """The configuration `control-center` already reads (`cc_config.load_config`)."""
    nodes: dict[str, dict] = {}
    for row in cfg.machines(config):
        is_capital = row.get("id") == config.get("coordinator")
        nodes[row["id"]] = {
            "display_name": row.get("name") or row.get("id"),
            "machine": ("Coordinator — this computer" if is_capital
                        else f"Registered machine · {_host_port(row.get('endpoint'))}"),
            "capabilities": (["coordination", "general"] if is_capital else ["general"]),
            "optional": not is_capital,
            "shared_machine": False,
            "enabled": True,
            "models_endpoint_semantics": "loaded",
        }
    return {
        "server": {"host": "127.0.0.1", "port": cfg.port(config, "controlCenter")},
        "health": {
            "cache_ttl_s": 10,
            "models_probe_timeout_s": 6,
            "chat_probe_timeout_s": 20,
            "chat_probe_ttl_s": 90,
        },
        "nodes": nodes,
        "modes": [
            {
                "id": "LOCAL",
                "label": f"{cfg.machine(config).get('name') or 'Local'} · local model",
                "wired": True,
                "strategy": "local_direct",
                "description": "One bounded turn against the coordinator's own model. "
                               "No fleet admission, no REINS.",
            }
        ],
    }


# --------------------------------------------------------------------- Aero


def aero_config(config: dict, state: Path) -> dict:
    """The configuration Aero's harness already reads (`app/config.json`)."""
    capital = cfg.machine(config)
    providers = []
    for row in cfg.machines(config):
        model = str(row.get("model") or "")
        if not model:
            continue
        providers.append(
            {
                "id": str(row["id"]),
                "host": row.get("name") or row["id"],
                "role": "COORDINATOR" if row["id"] == capital["id"] else "WORKER",
                "endpoint": row.get("endpoint"),
                "apiKeyEnv": row.get("apiKeyEnv"),
                "models": [
                    {
                        "id": f"{row['id']}-{_model_name(model)}",
                        "name": _model_name(model),
                        "wire": model,
                        "ctx": int(row.get("contextLimit") or 8192),
                        "maxOutputTokens": 1024,
                        "detail": f"your model · {_host_port(row.get('endpoint'))}",
                        "caps": ["chat"],
                    }
                ],
            }
        )

    first_model = providers[0]["models"][0]["id"] if providers else ""
    identities = cfg.identity_rows(config)
    agents = []
    for index, row in enumerate(identities):
        identity_id = row["id"]
        display = identity_id.replace("-", " ").title()
        agents.append(
            {
                "id": identity_id,
                "name": display,
                "glyph": _glyph(display),
                "color": ["#ff7a3d", "#7cd8ff", "#3ddc97", "#d9a7ff"][index % 4],
                "role": "Local intelligence on your own model. No tools.",
                "modelId": first_model,
                "tools": [],
                "authority": "read-only",
                "workspace": "<session>/workspace",
                "instructions": _identity_text(Path(state), identity_id),
            }
        )
    if not agents:
        agents = [
            {
                "id": "operator",
                "name": "Operator",
                "glyph": "OP",
                "color": "#ff7a3d",
                "role": "Local intelligence on your own model. No tools.",
                "modelId": first_model,
                "tools": [],
                "authority": "read-only",
                "workspace": "<session>/workspace",
                "instructions": "You are a local intelligence on the operator's computer.",
            }
        ]

    return {
        "version": "public-edition-r1",
        "product": "ai-nation-aero",
        "bind": "127.0.0.1",
        "port": cfg.port(config, "aero"),
        "dataDir": str(cfg.app_dir(Path(state), "aero") / "data"),
        "agentLink": {"services": []},
        "controlCenter": {
            "url": (f"http://127.0.0.1:{cfg.port(config, 'controlCenter')}"
                    if cfg.app_enabled(config, "controlCenter") else ""),
            "timeoutMs": 4000,
        },
        "providers": providers,
        "extraModels": [],
        "unverifiedHosts": [],
        "limits": {
            "maxSteps": 16,
            "maxTokens": 1536,
            "temperature": 0.2,
            "inferenceTimeoutMs": 300000,
            "toolTimeoutMs": 300000,
            "defaultCommandTimeoutS": 60,
            "maxToolOutputBytes": 24000,
            "maxArtifactPreviewBytes": 65536,
            "maxWriteBytes": 1048576,
            "maxCtxChars": 22000,
        },
        "capabilityCacheHours": 6,
        "python": {"path": None},
        "agents": agents,
        "commons": {
            "title": "THE COMMONS",
            "rounds": 2,
            "maxRounds": 4,
            "responseBudget": min(4, max(1, len(agents))),
            "maxResponseBudget": 12,
            "turnTimeoutMs": 120000,
            "probeTimeoutMs": 3500,
            "temperature": 0.45,
            "maxResponseChars": 2600,
            "maxTranscriptChars": 9000,
            "standaloneEndpoints": [
                {
                    "id": f"{row['id']}-{_model_name(row.get('model'))}",
                    "host": row.get("name") or row["id"],
                    "wire": row.get("model"),
                    "endpoint": row.get("endpoint"),
                    "ctx": int(row.get("contextLimit") or 8192),
                    "maxTokens": 1024,
                    "enabled": True,
                    "detail": "Registered in your nation configuration.",
                }
                for row in cfg.machines(config)
                if row.get("model")
            ],
        },
        "fleetNotes": {},
    }


# ---------------------------------------------------------------- Collective


def collective_config(config: dict, state: Path) -> dict:
    """Override the shipped example with the operator's fleet and identities."""
    example = app_root("collective") / "backend" / "config.example.json"
    try:
        document = json.loads(example.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise cfg.NationError(f"Collective template could not be read: {exc}") from exc

    capital = cfg.machine(config)
    identity = cfg.first_identity(Path(state), config)
    fleet = []
    for row in cfg.machines(config):
        fleet.append(
            {
                "machine": row["id"],
                "name": row.get("name") or row["id"],
                "addr": _host_port(row.get("endpoint")),
                "role": "Coordinator host" if row["id"] == capital["id"] else "Registered machine",
                "hardware": "Operator's own computer",
                "inference": (f"OpenAI-compatible endpoint · {row.get('model') or 'no model selected'}"),
                "agent": identity["id"] if identity else "operator",
                "state": "ready" if row.get("present") else "unknown",
                "stateNote": "Registered in your nation configuration; Collective starts nothing.",
                "verifiedAt": "",
            }
        )
    document["bind"] = "127.0.0.1"
    document["port"] = cfg.port(config, "collective")
    document["dataDir"] = str(cfg.app_dir(Path(state), "collective") / "data")
    document["workDir"] = str(cfg.app_dir(Path(state), "collective") / "work")
    document["fleet"] = fleet
    document["endpointHandoff"] = {}
    document["ascensionProfiles"] = {}
    document["fleetNotes"] = {}

    agents = []
    for index, row in enumerate(cfg.identity_rows(config) or [{"id": "operator"}]):
        display = row["id"].replace("-", " ").title()
        # Each intelligence answers on the machine it is bound to; the local adapter
        # needs that machine's endpoint, model and window, not a second roster.
        try:
            host = cfg.machine(config, row.get("machine") or capital.get("id"))
        except cfg.NationError:
            host = capital
        agents.append(
            {
                "id": row["id"],
                "name": display,
                "kind": "agent",
                "glyph": _glyph(display),
                "adapter": "local-openai",
                "machine": host.get("id"),
                "endpoint": host.get("endpoint"),
                "model": host.get("model"),
                "contextLimit": host.get("contextLimit"),
                "allowDelegation": False,
                "role": "Local intelligence on your own model.",
            }
        )
    document["agents"] = agents
    document["instance"] = "AI NATION Public Edition · Collective on this computer"
    document["workInstance"] = (
        "Public Edition instance: rooms, turns and operator-gated tools on this computer's "
        "own data directory. It starts nothing and reads no historical store."
    )
    return document


# ------------------------------------------------------------------ writing


def config_path_for(app_id: str, state: Path) -> Path:
    return cfg.app_dir(Path(state), app_id) / "config.json"


def write_app_config(app_id: str, config: dict, state: Path) -> Path:
    path = config_path_for(app_id, Path(state))
    path.parent.mkdir(parents=True, exist_ok=True)
    if app_id == "control-center":
        document = control_center_config(config, Path(state))
    elif app_id == "aero":
        document = aero_config(config, Path(state))
    elif app_id in ("aero-mobile", "collective"):
        document = collective_config(config, Path(state)) if app_id == "collective" else aero_config(config, Path(state))
    else:
        raise cfg.NationError(f"{app_id} has no generated configuration")
    text = json.dumps(document, indent=2)
    path.write_text(text + "\n", encoding="utf-8", newline="\n")
    (cfg.app_dir(Path(state), app_id) / "data").mkdir(parents=True, exist_ok=True)
    return path


def write_enabled_configs(config: dict, state: Path) -> dict[str, Path]:
    written: dict[str, Path] = {}
    for row in APPS:
        key = row.get("config")
        if not key or not cfg.app_enabled(config, key):
            continue
        try:
            written[row["id"]] = write_app_config(row["id"], config, Path(state))
        except cfg.NationError:
            continue
    return written


def runtime_available(app_id: str) -> tuple[bool, str]:
    row = app(app_id)
    if row["runtime"] == "python":
        return True, ""
    node = shutil.which("node")
    if not node:
        return False, "Node.js 18 or newer is required for this application and was not found on PATH"
    return True, node
