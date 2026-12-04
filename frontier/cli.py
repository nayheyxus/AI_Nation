"""Command line for Frontier Foundation Alpha.

Every command reads the canonical ``fleet.json`` and nothing else. Output is plain
``key : value`` lines plus one block per machine, so a person can read it and a
script can parse it.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from . import EDITION, __version__
from . import config as cfg
from . import identities
from . import probe as probe_mod
from .client import EndpointError, chat

APP_TABLE = (
    ("console", "released", "One bounded chat turn with a registered endpoint."),
    ("fleet", "released", "One fleet.json; machines can be registered while switched off."),
    ("identity", "released", "Create and bind intelligence identities as editable files."),
    ("monitor", "experimental", "Passive collection, incident grouping, advisory dashboard (Ansel R2). Not in this release."),
    ("rooms", "experimental", "Shared multi-agent rooms and bounded collaboration (Agent Link R1). Not in this release."),
    ("world", "experimental", "Synthetic-internet browser (Faktranet). Not in this release."),
)
APP_STATUS = {row[0]: row[1] for row in APP_TABLE}


# ------------------------------------------------------------------- small helpers


def _state(args) -> Path:
    return Path(args.state).expanduser()


def _prompt(question: str, default: str, interactive: bool) -> str:
    if not interactive:
        return default
    label = f"{question} [{default}]: " if default else f"{question}: "
    try:
        answer = input(label).strip()
    except (EOFError, KeyboardInterrupt):
        print()
        return default
    return answer or default


def _append_transcript(state: Path, identity_id: str, machine: dict, model: str, user_text: str, reply: dict) -> Path:
    directory = cfg.transcripts_dir(state)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{identity_id}.jsonl"
    record = {
        "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "identity": identity_id,
        "machine": machine["id"],
        "model": reply.get("model") or model,
        "user": user_text,
        "assistant": reply["text"],
        "latencyMs": reply.get("latencyMs"),
        "usage": reply.get("usage") or {},
    }
    with open(path, "a", encoding="utf-8", newline="\n") as stream:
        stream.write(json.dumps(record) + "\n")
    return path


def _machine_line(row: dict) -> str:
    state = "present" if row.get("present") else "registered, not contacted"
    return f"machine {row['id']} [{row['role']}, {state}]"


# ---------------------------------------------------------------------- commands


def cmd_init(args) -> int:
    state = _state(args)
    path = cfg.config_path(state)
    interactive = (not args.yes) and sys.stdin.isatty()

    if path.exists() and not args.force:
        print(f"configuration already exists: {path}")
        print("nothing was changed. Use --force to replace it, or run: python run.py status")
        return 2

    print(f"AI NATION - {EDITION} {__version__} first run")
    print(f"configuration : {path}")
    print("")

    endpoint = (args.endpoint or _prompt("Local inference endpoint", cfg.DEFAULT_ENDPOINT, interactive)).strip()
    machine_name = (args.machine_name or _prompt("Name for this computer", "This computer", interactive)).strip()
    identity_id = (args.identity or _prompt("First intelligence identity id", "assistant", interactive)).strip()
    model = (args.model or _prompt("Model id (blank: discover from the endpoint)", "", interactive)).strip()

    machine_id = cfg.normalize_id(args.machine_id or cfg.DEFAULT_MACHINE_ID, "machine id")
    identity_id = cfg.normalize_id(identity_id, "identity id")

    context = None
    if not args.no_probe:
        print(f"checking      : {endpoint}")
        found = probe_mod.probe(endpoint)
        if found["reachable"]:
            model = model or (found["model"] or "")
            context = found["context"]
            served = ", ".join(found["models"]) or "no model reported"
            print(f"                reachable - serving {served}")
        else:
            print(f"                not reachable - {found['detail']}")
            print("                saving anyway; correct the address later in fleet.json")

    config = cfg.empty_config(
        endpoint=endpoint,
        model=model,
        machine_id=machine_id,
        machine_name=machine_name,
        context=context,
    )
    cfg.bind_identity(config, identity_id, machine_id)
    cfg.save(state, config)
    identities.create(state, identity_id, force=args.force)

    print("")
    print(f"coordinator   : {machine_id} - {config['machines'][0]['name']}")
    print(f"endpoint      : {endpoint}")
    print(f"model         : {model or 'auto (discovered at first turn)'}")
    print(f"identity      : {identity_id}  ({identities.path_for(state, identity_id)})")
    print("")
    print("next:")
    print(f"  python run.py status")
    print(f'  python run.py chat "hello"')
    print("")
    return 0


def cmd_status(args) -> int:
    state = _state(args)
    config = cfg.load(state)
    machines = config["machines"]
    present = [row for row in machines if row.get("present")]
    bound = config.get("identities") or []
    enabled = [key for key, value in (config.get("apps") or {}).items() if value]
    coordinator = cfg.find_machine(config)

    print(f"config       : {cfg.config_path(state)}")
    print(f"edition      : {EDITION} {__version__}")
    print(f"mode         : {config['mode']}")
    print(f"coordinator  : {coordinator['id']} - {coordinator['name']}")
    print(f"machines     : {len(machines)} registered, {len(present)} present")
    print(f"identities   : {', '.join(row['id'] for row in bound) or 'none'}")
    print(f"apps enabled : {', '.join(enabled) or 'none'}")

    for row in machines:
        print("")
        print(_machine_line(row))
        print(f"  endpoint   : {row['endpoint']}")
        print(f"  model      : {row.get('model') or 'auto (discovered)'}")
        print(f"  context    : {row.get('contextLimit')}")
        print(f"  api key    : {'env ' + row['apiKeyEnv'] if row.get('apiKeyEnv') else 'none'}")
        if not row.get("present"):
            print("  reachable  : unknown - not contacted (registered ahead of the machine)")
            continue
        if args.no_probe:
            print("  reachable  : not checked")
            continue
        found = probe_mod.probe(row["endpoint"], row.get("apiKeyEnv"))
        if found["reachable"]:
            extra = f", context {found['context']}" if found["context"] else ""
            print(f"  reachable  : yes - {len(found['models'])} model(s){extra}")
        else:
            print(f"  reachable  : no - {found['detail']}")
    print("")
    return 0


def cmd_probe(args) -> int:
    state = _state(args)
    config = cfg.load(state)
    rows = config["machines"] if args.all else [cfg.find_machine(config, args.machine)]
    reachable = 0
    for row in rows:
        found = probe_mod.probe(row["endpoint"], row.get("apiKeyEnv"))
        print(f"machine    : {row['id']} - {row['endpoint']}")
        if found["reachable"]:
            reachable += 1
            print("reachable  : yes")
            print(f"models     : {', '.join(found['models']) or 'none reported'}")
            print(f"selected   : {found['model'] or 'none'}")
            print(f"context    : {found['context'] or 'not reported'}")
            configured = row.get("model")
            if configured and found["models"] and configured not in found["models"]:
                print(f"note       : configuration says {configured!r}; endpoint serves {found['model']!r}")
        else:
            print(f"reachable  : no - {found['detail']}")
        print("")
    return 0 if reachable else 3


def cmd_chat(args) -> int:
    state = _state(args)
    config = cfg.load(state)

    identity_id = args.identity or cfg.primary_identity(config)
    if not identity_id:
        print("error     : no identity is bound yet", file=sys.stderr)
        print("run       : python run.py identity add assistant", file=sys.stderr)
        return 2
    identity_id = cfg.normalize_id(identity_id, "identity id")

    machine_id = args.machine
    if not machine_id:
        machine_id = next(
            (row["machine"] for row in config.get("identities") or [] if row["id"] == identity_id),
            config["coordinator"],
        )
    machine = cfg.find_machine(config, machine_id)
    identity = identities.load(state, identity_id)

    message = " ".join(args.message).strip()
    if not message:
        print("error     : nothing to send (give the message as arguments)", file=sys.stderr)
        return 2

    model = machine.get("model") or ""
    if not model:
        found = probe_mod.probe(machine["endpoint"], machine.get("apiKeyEnv"))
        if not found["reachable"]:
            print(f"error     : {machine['endpoint']} did not answer - {found['detail']}", file=sys.stderr)
            print("hint      : python run.py probe  (read-only check)", file=sys.stderr)
            return 3
        model = found["model"] or ""
        if not model:
            print("error     : the endpoint reported no model", file=sys.stderr)
            return 3

    print(f"identity  : {identity['id']} ({identity['name']})")
    print(f"machine   : {machine['id']} - {machine['endpoint']}")
    print(f"model     : {model}")

    try:
        reply = chat(
            machine["endpoint"],
            model,
            identities.system_prompt(identity),
            message,
            api_key_env=machine.get("apiKeyEnv"),
            max_tokens=args.max_tokens,
            timeout=args.timeout,
        )
    except EndpointError as exc:
        print(f"error     : {exc}", file=sys.stderr)
        return 3

    print("--- reply ---")
    print(reply["text"])
    print("--- end ---")
    usage = reply.get("usage") or {}
    detail = [f"{reply['latencyMs']:.0f} ms"]
    if usage.get("total_tokens"):
        detail.append(f"{usage['total_tokens']} tokens")
    print("latency   : " + ", ".join(detail))

    path = _append_transcript(state, identity_id, machine, model, message, reply)
    print(f"transcript: {path}")
    return 0


def cmd_machine_add(args) -> int:
    state = _state(args)
    config = cfg.load(state)
    row = cfg.add_machine(
        config,
        args.id,
        args.name or args.id,
        args.endpoint,
        model=args.model or "",
        context=args.context,
        api_key_env=args.api_key_env,
        present=bool(args.present),
    )
    cfg.save(state, config)
    print(f"registered : {row['id']} - {row['name']}")
    print(f"endpoint   : {row['endpoint']}")
    print(f"model      : {row.get('model') or 'auto (discovered)'}")
    print(f"status     : {'present' if row['present'] else 'registered, not contacted (the machine does not have to exist yet)'}")
    print(f"mode       : {config['mode']}")
    return 0


def cmd_machine_list(args) -> int:
    state = _state(args)
    config = cfg.load(state)
    print(f"machines   : {len(config['machines'])} registered, coordinator {config['coordinator']}")
    for row in config["machines"]:
        print("")
        print(_machine_line(row))
        print(f"  endpoint   : {row['endpoint']}")
        print(f"  model      : {row.get('model') or 'auto (discovered)'}")
        print(f"  context    : {row.get('contextLimit')}")
    print("")
    return 0


def cmd_identity_add(args) -> int:
    state = _state(args)
    config = cfg.load(state)
    identity_id = cfg.normalize_id(args.id, "identity id")

    text = args.text
    if args.from_file:
        try:
            text = Path(args.from_file).expanduser().read_text(encoding="utf-8")
        except OSError as exc:
            print(f"error     : could not read {args.from_file}: {exc}", file=sys.stderr)
            return 2

    path = identities.create(state, identity_id, name=args.name, text=text, force=args.force)
    machine_id = args.machine or config["coordinator"]
    cfg.bind_identity(config, identity_id, machine_id)
    cfg.save(state, config)

    print(f"identity   : {identity_id} ({args.name or identity_id.replace('-', ' ').title()})")
    print(f"file       : {path}")
    print(f"machine    : {machine_id}")
    print("")
    print("edit the file to change the instructions; no restart or code change is needed.")
    return 0


def cmd_identity_list(args) -> int:
    state = _state(args)
    try:
        config = cfg.load(state)
        bound = {row["id"]: row["machine"] for row in config.get("identities") or []}
    except cfg.ConfigError:
        bound = {}
    rows = identities.list_all(state)
    if not rows:
        print("identities : none")
        return 0
    print(f"identities : {len(rows)}")
    for row in rows:
        print("")
        print(f"identity {row['id']} - {row['name']}")
        print(f"  machine    : {bound.get(row['id'], 'unbound')}")
        print(f"  file       : {identities.path_for(state, row['id'])}")
        print(f"  chars      : {len(row['text'])}")
    print("")
    return 0


def cmd_apps(args) -> int:
    state = _state(args)
    enabled: dict = {}
    try:
        enabled = cfg.load(state).get("apps") or {}
    except cfg.ConfigError:
        pass
    print(f"apps       : {EDITION}")
    for key, status, note in APP_TABLE:
        mark = "on " if enabled.get(key) else "off"
        print(f"  [{mark}] {key:<10} {status:<13} {note}")
    print("")
    print("released applications are supported by this distribution;")
    print("experimental ones are described in ROADMAP.md and are not included.")
    return 0


def cmd_config(args) -> int:
    state = _state(args)
    path = cfg.config_path(state)
    print(path)
    if not path.exists():
        print("(does not exist yet - run: python run.py init)")
    return 0


# --------------------------------------------------------------------------- main


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="run.py",
        description=f"AI NATION {EDITION} - single-machine fleet and local inference.",
        epilog="Configuration lives in fleet.json under the state directory; see README.md.",
    )
    parser.add_argument(
        "--state",
        default=str(cfg.default_state_dir()),
        help=f"state directory (default: {cfg.default_state_dir()}; env {cfg.STATE_ENV})",
    )
    parser.add_argument("--version", action="version", version=f"{EDITION} {__version__}")
    subparsers = parser.add_subparsers(dest="command", metavar="command")

    init = subparsers.add_parser("init", help="first-run configuration")
    init.add_argument("--endpoint", help=f"local inference endpoint (default: {cfg.DEFAULT_ENDPOINT})")
    init.add_argument("--model", help="model id (blank: discover from the endpoint)")
    init.add_argument("--machine-id", help=f"this machine's id (default: {cfg.DEFAULT_MACHINE_ID})")
    init.add_argument("--machine-name", help="this machine's display name")
    init.add_argument("--identity", help="first intelligence identity id (default: assistant)")
    init.add_argument("--no-probe", action="store_true", help="do not contact the endpoint")
    init.add_argument("--yes", action="store_true", help="non-interactive: accept the defaults")
    init.add_argument("--force", action="store_true", help="replace an existing configuration")
    init.set_defaults(func=cmd_init)

    status = subparsers.add_parser("status", help="show configuration and endpoint state")
    status.add_argument("--no-probe", action="store_true", help="do not contact any endpoint")
    status.set_defaults(func=cmd_status)

    prob = subparsers.add_parser("probe", help="read-only discovery of an endpoint")
    prob.add_argument("--machine", help="machine id (default: the coordinator)")
    prob.add_argument("--all", action="store_true", help="every registered machine")
    prob.set_defaults(func=cmd_probe)

    talk = subparsers.add_parser("chat", help="one bounded turn with the local model")
    talk.add_argument("message", nargs="+", help="the message to send")
    talk.add_argument("--identity", help="identity id (default: the first bound identity)")
    talk.add_argument("--machine", help="machine id (default: the identity's machine)")
    talk.add_argument("--max-tokens", type=int, default=512, help="reply cap (default: 512)")
    talk.add_argument("--timeout", type=float, default=180.0, help="request timeout in seconds")
    talk.set_defaults(func=cmd_chat)

    machine = subparsers.add_parser("machine", help="register and list machines")
    machine_sub = machine.add_subparsers(dest="machine_command", metavar="action")
    add = machine_sub.add_parser("add", help="register a machine (it need not be reachable)")
    add.add_argument("--id", required=True, help="machine id, e.g. workshop")
    add.add_argument("--name", help="display name")
    add.add_argument("--endpoint", required=True, help="its OpenAI-compatible base URL, e.g. http://192.0.2.55:8080/v1")
    add.add_argument("--model", help="model id (blank: discover)")
    add.add_argument("--context", type=int, help="context length in tokens (default: 8192)")
    add.add_argument("--api-key-env", help="environment variable holding its API key, if any")
    add.add_argument("--present", action="store_true", help="the machine is running right now")
    add.set_defaults(func=cmd_machine_add)
    listing = machine_sub.add_parser("list", help="list registered machines")
    listing.set_defaults(func=cmd_machine_list)
    machine.set_defaults(func=lambda args: (machine.print_help(), 2)[1])

    ident = subparsers.add_parser("identity", help="create and list intelligence identities")
    ident_sub = ident.add_subparsers(dest="identity_command", metavar="action")
    create = ident_sub.add_parser("add", help="create an identity file")
    create.add_argument("id", help="identity id, e.g. researcher")
    create.add_argument("--name", help="display name")
    create.add_argument("--text", help="instructions (default: a short local-assistant prompt)")
    create.add_argument("--from", dest="from_file", help="read the instructions from a file")
    create.add_argument("--machine", help="bind to this machine (default: the coordinator)")
    create.add_argument("--force", action="store_true", help="replace an existing identity")
    create.set_defaults(func=cmd_identity_add)
    ilist = ident_sub.add_parser("list", help="list identities")
    ilist.set_defaults(func=cmd_identity_list)
    ident.set_defaults(func=lambda args: (ident.print_help(), 2)[1])

    apps = subparsers.add_parser("apps", help="released and experimental applications")
    apps.set_defaults(func=cmd_apps)

    where = subparsers.add_parser("config", help="print the configuration path")
    where.set_defaults(func=cmd_config)

    return parser


def main(argv=None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        parser.print_help()
        return 2
    try:
        return int(args.func(args) or 0)
    except cfg.ConfigError as exc:
        print(f"error     : {exc}", file=sys.stderr)
        return 2
