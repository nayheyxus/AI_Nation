"""Start the real Control Center against the operator's own nation.

Control Center's roster is rebindable: this launcher fills `coordinator.WORKERS`
and `coordinator.X1_LOCAL` from the operator's `fleet.json` *before* `server` is
imported. The application itself is unchanged, and it contacts no machine the
operator did not register.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
for path in (str(REPO), str(HERE)):
    if path not in sys.path:
        sys.path.insert(0, path)

from nation import apps as nation_apps  # noqa: E402
from nation import config as nation_config  # noqa: E402


def _health_url(endpoint: str) -> str:
    base = str(endpoint or "").rstrip("/")
    root = base[:-3] if base.endswith("/v1") else base
    return root + "/health"


def _profile(row: dict, *, capital: bool, system: str) -> dict:
    return {
        "id": row["id"],
        "name": (row.get("name") or row["id"]) + ("-LOCAL" if capital else ""),
        "role": "COORDINATOR" if capital else "WORKER",
        "backend": "OPENAI_COMPATIBLE",
        "base": row.get("endpoint"),
        "health": _health_url(row.get("endpoint")),
        "health_kind": "health",
        "model": row.get("model") or "",
        "system": system,
        "timeout_s": 240 if capital else 120,
        "max_tokens": 900 if capital else 700,
        "send_thinking_kwargs": False,
        "fold_system_into_user": False,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Control Center on a portable nation")
    parser.add_argument("--state", default=None)
    args = parser.parse_args()

    state = nation_config.state_dir(args.state)
    try:
        config = nation_config.load(state)
    except nation_config.NationError as exc:
        print(str(exc), file=sys.stderr)
        print("\nRun:  python nation.py setup", file=sys.stderr)
        return 2

    app_dir = nation_config.app_dir(state, "control-center")
    app_dir.mkdir(parents=True, exist_ok=True)
    cc_config_path = nation_apps.write_app_config("control-center", config, state)
    os.environ["CC_CONFIG_PATH"] = str(cc_config_path)
    os.environ["CC_RUNS_DIR"] = str(app_dir / "runs")

    identity_id = (nation_config.identity_rows(config) or [{}])[0].get("id")
    if identity_id:
        try:
            system = nation_config.identity_prompt(state, identity_id)
        except nation_config.NationError:
            system = "You are a local intelligence on the operator's computer."
    else:
        system = "You are a local intelligence on the operator's computer."

    import coordinator  # noqa: E402

    capital = nation_config.machine(config)
    coordinator.X1_LOCAL.clear()
    coordinator.X1_LOCAL.update(_profile(capital, capital=True, system=system))

    profiles = []
    for row in nation_config.workers(config):
        profiles.append(_profile(
            row, capital=False,
            system=(f"You are {row.get('name') or row['id']}, a machine registered in "
                    "this nation. Answer from what you know and say what you did not check.")))
    coordinator.WORKERS[:] = profiles

    port = nation_config.port(config, "controlCenter")
    print(f"[control-center] {nation_config.nation_name(config)} · "
          f"capital {capital.get('name')} · {capital.get('endpoint')}", flush=True)
    print(f"[control-center] http://127.0.0.1:{port}/", flush=True)

    import uvicorn  # noqa: E402
    import server  # noqa: E402  (the unchanged application)

    uvicorn.run(server.app, host="127.0.0.1", port=port, log_level="warning")
    return 0


if __name__ == "__main__":
    sys.exit(main())
