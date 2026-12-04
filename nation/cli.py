"""`python nation.py` — the Public Edition entry point.

Frontier's console commands stay on `python run.py`. This entry point adds the
nation-level operations: first-run setup, the application inventory, launching
the graphical applications, registering machines and creating intelligences.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from frontier import __version__, EDITION
from frontier import client as frontier_client
from frontier import identities as frontier_identities

from . import apps as appmod
from . import config as cfg
from . import inference
from . import launch as launcher
from . import wizard


def _state(args: argparse.Namespace) -> Path:
    # Absolute before anything is spawned: a child process starts in the
    # application's own directory, where a relative --state would point elsewhere.
    return cfg.state_dir(getattr(args, "state", None)).resolve()


def _load(args: argparse.Namespace) -> dict:
    state = _state(args)
    try:
        return cfg.load(state)
    except cfg.NationError as exc:
        raise SystemExit(f"{exc}\n\nRun:  python nation.py setup") from exc


# ------------------------------------------------------------------- commands


def cmd_setup(args: argparse.Namespace) -> int:
    wizard.run(_state(args), assume_yes=args.yes)
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    state = _state(args)
    config = _load(args)
    capital = cfg.machine(config)
    ok, detail = inference.health(capital["endpoint"], capital.get("apiKeyEnv"))

    print(f"{EDITION} {__version__}")
    print(f"nation      : {cfg.nation_name(config)}")
    print(f"config      : {cfg.config_path(state)}")
    print(f"capital     : {capital.get('name')} ({capital.get('id')})")
    print(f"endpoint    : {capital.get('endpoint')}  {'ready' if ok else 'not answering'}")
    print(f"             {detail}")
    print(f"model       : {capital.get('model') or '(none selected)'}")
    print(f"machines    : {len(cfg.machines(config))} registered, "
          f"{sum(1 for m in cfg.machines(config) if m.get('present'))} present")
    for row in cfg.machines(config):
        mark = "*" if row.get("id") == config.get("coordinator") else " "
        print(f"  {mark} {row.get('id'):<12} {row.get('name'):<24} {row.get('endpoint')}")

    identities = cfg.identity_rows(config)
    print(f"intelligences: {len(identities) or 'none'}")
    for row in identities:
        prompt = None
        try:
            prompt = frontier_identities.load(state, row["id"])
        except Exception:  # noqa: BLE001 - identity files are optional detail
            prompt = None
        label = prompt["name"] if prompt else row["id"]
        print(f"  - {row['id']:<14} {label}")

    print("applications:")
    for row in appmod.APPS:
        key = row.get("config")
        state_word = "on" if (key and cfg.app_enabled(config, key)) else "off"
        print(f"  {row['id']:<15} {state_word:<4} port {_port_note(config, row['id']):<6} {row['status']}")
    return 0


def _port_note(config: dict, app_id: str) -> str:
    key = {"control-center": "controlCenter", "aero": "aero",
           "collective": "collective", "aero-mobile": "aero"}.get(app_id)
    if not key:
        return "-"
    return str(cfg.port(config, key))


def cmd_apps(args: argparse.Namespace) -> int:
    state = _state(args)
    config = None
    try:
        config = cfg.load(state)
    except cfg.NationError:
        pass
    print(f"{'application':<16}{'runtime':<9}{'status':<13}{'state':<6}what it is")
    for row in appmod.APPS:
        key = row.get("config")
        enabled = bool(config and key and cfg.app_enabled(config, key))
        available = "" if appmod.runtime_available(row["id"])[0] else "  (runtime missing)"
        print(f"{row['id']:<16}{row['runtime']:<9}{row['status']:<13}"
              f"{'on' if enabled else 'off':<6}{row['description']}{available}")
    print("\nDetails and honest limitations: docs/APPLICATIONS.md")
    return 0


def cmd_launch(args: argparse.Namespace) -> int:
    state = _state(args)
    config = _load(args)
    target = args.application
    if target == "all":
        started = launcher.start_all(config, state, open_browser=not args.no_browser)
    else:
        started = [launcher.start(target, config, state,
                                  open_browser=not args.no_browser,
                                  foreground=args.foreground)]
    for row in started:
        status = "ready" if row.get("ready") else "not answering yet"
        print(f"{row.get('name') or row['app']}: {row['url']}  ({status})")
        print(f"  pid {row['pid']}  log {row['log']}")
    return 0


def cmd_chat(args: argparse.Namespace) -> int:
    state = _state(args)
    config = _load(args)
    capital = cfg.machine(config, args.machine)
    identity_id = args.identity or (cfg.identity_rows(config) or [{}])[0].get("id")
    if identity_id:
        system = cfg.identity_prompt(state, identity_id)
    else:
        system = "You are a local intelligence on the operator's computer."
    prompt = " ".join(args.prompt).strip()
    if not prompt:
        raise SystemExit("usage: python nation.py chat \"your question\"")
    try:
        reply = frontier_client.chat(
            endpoint=capital["endpoint"],
            model=capital.get("model") or "",
            system=system,
            user=prompt,
            api_key_env=capital.get("apiKeyEnv"),
            max_tokens=args.max_tokens,
        )
    except frontier_client.EndpointError as exc:
        print(f"the endpoint could not answer: {exc}", file=sys.stderr)
        return 3
    print(reply["text"])
    print(f"\n[{reply['model']} · {reply['latencyMs']} ms · "
          f"{reply.get('usage', {}).get('total_tokens', '?')} tokens]", file=sys.stderr)
    return 0


def cmd_machine(args: argparse.Namespace) -> int:
    state = _state(args)
    config = _load(args)
    if args.action == "list":
        for row in cfg.machines(config):
            mark = "*" if row.get("id") == config.get("coordinator") else " "
            print(f"{mark} {row.get('id'):<12} {row.get('name'):<24} {row.get('endpoint')}")
        return 0
    if args.action == "add":
        if not args.id:
            raise SystemExit("machine add needs --id")
        cfg.add_machine(config, args.id, args.name or args.id, args.endpoint,
                        model=args.model or "", context=args.context,
                        api_key_env=args.api_key_env, present=False)
        cfg.save(state, config)
        print(f"registered {args.id} ({args.endpoint}); it is not required for startup")
        return 0
    raise SystemExit("usage: python nation.py machine {list|add}")


def cmd_identity(args: argparse.Namespace) -> int:
    state = _state(args)
    config = _load(args)
    if args.action == "list":
        for row in frontier_identities.list_all(state):
            print(f"{row['id']:<14} {row['name']}")
        return 0
    if args.action == "add":
        if not args.id:
            raise SystemExit("identity add needs --id")
        cfg.add_identity(state, config, args.id, name=args.name,
                         text=(Path(args.text_file).read_text(encoding="utf-8")
                               if args.text_file else None))
        cfg.save(state, config)
        print(f"created intelligence {args.id} — edit {cfg.identities_dir(state)}")
        return 0
    raise SystemExit("usage: python nation.py identity {list|add}")


def cmd_config(args: argparse.Namespace) -> int:
    state = _state(args)
    config = _load(args)
    if args.json:
        print(cfg.as_json(config))
        return 0
    print(cfg.config_path(state))
    return 0


def cmd_version(_: argparse.Namespace) -> int:
    print(f"{EDITION} {__version__}")
    return 0


# ---------------------------------------------------------------------- parser


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python nation.py",
        description="AI NATION Public Edition — your hardware, your intelligences, your nation.")
    parser.add_argument("--state", help="state directory (default: your per-user data directory)")
    sub = parser.add_subparsers(dest="command", required=True)

    setup = sub.add_parser("setup", help="first run: name your nation and find your model")
    setup.add_argument("--yes", action="store_true", help="accept every default")
    setup.set_defaults(func=cmd_setup)

    status = sub.add_parser("status", help="your nation as it is right now")
    status.set_defaults(func=cmd_status)

    apps = sub.add_parser("apps", help="the application inventory")
    apps.set_defaults(func=cmd_apps)

    launch = sub.add_parser("launch", help="start an application")
    launch.add_argument("application", help="control-center, aero, collective, aero-mobile, all")
    launch.add_argument("--no-browser", action="store_true")
    launch.add_argument("--foreground", action="store_true")
    launch.set_defaults(func=cmd_launch)

    chat = sub.add_parser("chat", help="one bounded turn from the terminal")
    chat.add_argument("prompt", nargs="+")
    chat.add_argument("--identity")
    chat.add_argument("--machine")
    chat.add_argument("--max-tokens", type=int, default=512)
    chat.set_defaults(func=cmd_chat)

    machine = sub.add_parser("machine", help="register the machines you have")
    machine.add_argument("action", choices=["list", "add"])
    machine.add_argument("--id")
    machine.add_argument("--name")
    machine.add_argument("--endpoint")
    machine.add_argument("--model", default="")
    machine.add_argument("--context", type=int)
    machine.add_argument("--api-key-env")
    machine.set_defaults(func=cmd_machine)

    identity = sub.add_parser("identity", help="your intelligences")
    identity.add_argument("action", choices=["list", "add"])
    identity.add_argument("--id")
    identity.add_argument("--name")
    identity.add_argument("--text-file")
    identity.set_defaults(func=cmd_identity)

    config = sub.add_parser("config", help="where your configuration lives")
    config.add_argument("--json", action="store_true")
    config.set_defaults(func=cmd_config)

    version = sub.add_parser("version", help="edition and version")
    version.set_defaults(func=cmd_version)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args) or 0)
    except cfg.NationError as exc:
        print(str(exc), file=sys.stderr)
        return 2
