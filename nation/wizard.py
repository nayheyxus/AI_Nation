"""First run: name the nation, name the computer, find a model, create an intelligence.

The wizard asks only what an installation genuinely needs and accepts a blank
answer for everything that has a safe default. It never contacts anything except
the endpoint the operator names, and it writes nothing outside the state
directory.
"""

from __future__ import annotations

import sys
from pathlib import Path

from . import config as cfg
from . import inference

DEFAULT_ENDPOINT = "http://127.0.0.1:8080/v1"
DEFAULT_CONTEXT = 8192


def _ask(prompt: str, default: str = "") -> str:
    suffix = f" [{default}]" if default else ""
    try:
        answer = input(f"{prompt}{suffix}: ").strip()
    except EOFError:
        answer = ""
    return answer or default


def _yes(prompt: str, default: bool = True) -> bool:
    answer = _ask(prompt + (" (Y/n)" if default else " (y/N)"), "y" if default else "n")
    return answer.lower().startswith("y")


def _slug(text: str) -> str:
    cleaned = "".join(ch if ch.isalnum() else "-" for ch in text.strip().lower())
    while "--" in cleaned:
        cleaned = cleaned.replace("--", "-")
    return cleaned.strip("-")[:32] or "coordinator"


def run(state: Path, *, assume_yes: bool = False, stream=None) -> dict:
    out = stream or sys.stdout
    state = Path(state)

    print("\nAI NATION — first run\n" + "=" * 21, file=out)
    print("This creates your own nation. Nothing is uploaded, and nothing outside\n"
          "your state directory is written.\n", file=out)
    print(f"State directory: {state}\n", file=out)

    if cfg.exists(state):
        print("A configuration already exists.\n", file=out)
        if not assume_yes and not _yes("Replace it with a new one?", False):
            print("Nothing changed.", file=out)
            return cfg.load(state)

    nation = _ask("Name your nation", cfg.DEFAULT_NATION_NAME)
    computer = _ask("Name this computer", "This computer")
    machine_id = _ask("Machine id (lowercase, dashes)", _slug(computer))

    endpoint = DEFAULT_ENDPOINT
    model = ""
    context = DEFAULT_CONTEXT

    while True:
        endpoint = _ask("Your OpenAI-compatible endpoint", endpoint)
        print(f"  checking {endpoint} ...", file=out)
        try:
            rows = inference.models(endpoint, timeout=6.0)
        except inference.DiscoveryError as exc:
            print(f"  not usable: {exc}", file=out)
            print("  Is your local model server running? Enter another address, or\n"
                  "  leave it blank to use the default and fix it later.", file=out)
            if not _yes("Try another endpoint?", True):
                break
            continue

        if not rows:
            print("  the endpoint answered but lists no models.", file=out)
            if not _yes("Try another endpoint?", True):
                break
            continue

        print("  models offered:", file=out)
        for index, row in enumerate(rows, start=1):
            note = f"  ctx {row['context']}" if row.get("context") else ""
            print(f"    {index}. {row['id']}{note}", file=out)
        choice = _ask("Model to use (number or id)", rows[0]["id"])
        if choice.isdigit() and 1 <= int(choice) <= len(rows):
            chosen = rows[int(choice) - 1]
        else:
            chosen = inference.choose_model(rows, choice) or rows[0]
        model = chosen["id"]
        context = int(chosen.get("context") or DEFAULT_CONTEXT)
        break

    config = cfg.create(
        nation=nation,
        computer=computer,
        machine_id=machine_id,
        endpoint=endpoint,
        model=model,
        context=context,
    )

    identity_id = _ask("First intelligence id (lowercase, dashes)", "operator")
    identity_name = _ask("Its display name", identity_id.replace("-", " ").title())
    cfg.add_identity(state, config, _slug(identity_id), name=identity_name)

    if not assume_yes:
        if _yes("Turn on the graphical applications (Control Center and Aero)?", True):
            cfg.set_apps(config, {"controlCenter": True, "aero": True, "console": True})
        else:
            cfg.set_apps(config, {"controlCenter": False, "aero": False})

    path = cfg.save(state, config)
    print("\nSaved:", path, file=out)
    print(f"Nation: {cfg.nation_name(config)}  ·  Capital: {computer} ({machine_id})", file=out)
    print(f"Endpoint: {endpoint}  ·  Model: {model or '(none selected yet)'}", file=out)
    print("\nNext:\n  python nation.py launch control-center\n"
          "  python nation.py chat \"In one line, what are you?\"\n", file=out)
    return config
