"""Start the shipped applications against the operator's own configuration.

Nothing here is a new server. Each application keeps its own entry point; this
module only writes the configuration it already reads, starts it as a local
process on a loopback port, and reports the address.
"""

from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

from . import apps as appmod
from . import config as cfg

READY_PATHS: dict[str, str | None] = {
    "control-center": "/api/status",
    "aero": "/api/health",
    "collective": "/",
    "aero-mobile": "/",
    "network-nation": None,
}

# Applications whose own entry point reads `config.json` beside itself.
BESIDE_APP = {"aero", "collective"}


def url_for(app_id: str, config: dict) -> str:
    key = {"control-center": "controlCenter", "aero": "aero",
           "collective": "collective", "aero-mobile": "aero"}.get(app_id, app_id)
    if app_id == "aero-mobile":
        return f"http://127.0.0.1:{_mobile_port(config)}"
    return f"http://127.0.0.1:{cfg.port(config, key)}"


def _mobile_port(config: dict) -> int:
    base = cfg.port(config, "aero")
    return base + 10 if base + 10 <= 65535 else base - 10


def _free(port: int, host: str = "127.0.0.1") -> bool:
    """Ask whether anything already answers on this loopback port.

    A bind test is not enough: on Windows a wildcard listener (`0.0.0.0:8787`)
    still allows a `127.0.0.1:8787` bind to succeed, and the new server then
    silently fails. A connect attempt sees the existing listener.
    """
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.4)
        if sock.connect_ex((host, port)) == 0:
            return False
    return True


def _log_path(state: Path, app_id: str) -> Path:
    directory = cfg.app_dir(Path(state), app_id)
    directory.mkdir(parents=True, exist_ok=True)
    return directory / "app.log"


def _detach() -> dict:
    if os.name == "nt":
        flags = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        return {"creationflags": flags, "close_fds": True}
    return {"start_new_session": True}


def prepare(app_id: str, config: dict, state: Path) -> Path | None:
    """Write the configuration the application reads, in the form it expects."""
    state = Path(state)
    if app_id == "control-center":
        return appmod.write_app_config("control-center", config, state)
    if app_id == "aero":
        written = appmod.write_app_config("aero", config, state)
        target = appmod.app_root("aero") / "config.json"
        shutil.copyfile(written, target)
        return target
    if app_id == "aero-mobile":
        return _write_mobile_config(config, state)
    if app_id == "collective":
        written = appmod.write_app_config("collective", config, state)
        target = appmod.app_root("collective") / "backend" / "config.json"
        shutil.copyfile(written, target)
        return target
    return None


def _write_mobile_config(config: dict, state: Path) -> Path:
    path = cfg.app_dir(Path(state), "aero-mobile") / "gateway.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    document = {
        "bind": "127.0.0.1",
        "port": _mobile_port(config),
        "harnessUrl": url_for("aero", config),
        "r4ConfigPath": str(appmod.app_root("aero") / "config.json"),
        "allowedLogins": [],
        "localPreview": True,
        "timeoutMs": 15000,
        "maxBodyBytes": 65536,
        "auditLog": str(cfg.app_dir(Path(state), "aero-mobile") / "aero-mobile-audit.jsonl"),
    }
    path.write_text(__import__("json").dumps(document, indent=2) + "\n", encoding="utf-8")
    return path


def command(app_id: str, config: dict, state: Path) -> list[str]:
    root = appmod.app_root(app_id)
    if app_id == "control-center":
        return [sys.executable, str(root / "nation_boot.py"), "--state", str(state)]
    if app_id == "aero":
        return [shutil.which("node") or "node", str(root / "server.js"),
                "--port", str(cfg.port(config, "aero"))]
    if app_id == "aero-mobile":
        gateway = root / "mobile" / "gateway"
        return [shutil.which("node") or "node", str(gateway / "server.js"),
                "--config", str(_write_mobile_config(config, state))]
    if app_id == "collective":
        backend = root / "backend"
        return [shutil.which("node") or "node", str(backend / "server.js")]
    raise cfg.NationError(f"{app_id} cannot be started from here")


def wait_ready(url: str, path: str | None, timeout: float = 25.0) -> tuple[bool, str]:
    if not path:
        return True, "not polled"
    target = url.rstrip("/") + path
    deadline = time.time() + float(timeout)
    last = "no response"
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(target, timeout=3) as response:
                return True, f"HTTP {response.status}"
        except urllib.error.HTTPError as exc:
            if exc.code < 500:
                return True, f"HTTP {exc.code}"
            last = f"HTTP {exc.code}"
        except Exception as exc:  # noqa: BLE001 - startup polling
            last = str(exc)
        time.sleep(0.5)
    return False, last


def start(app_id: str, config: dict, state: Path, *, open_browser: bool = True,
          foreground: bool = False, timeout: float = 25.0) -> dict:
    row = appmod.app(app_id)
    ok, detail = appmod.runtime_available(app_id)
    if not ok:
        raise cfg.NationError(detail)

    port_key = {"control-center": "controlCenter", "aero": "aero",
                "collective": "collective", "aero-mobile": None}.get(app_id)
    if port_key:
        port = cfg.port(config, port_key)
        if not _free(port):
            raise cfg.NationError(
                f"port {port} is already in use. Stop what is using it, or change "
                f"\"ports\".{port_key} in {cfg.config_path(Path(state))}.")

    prepare(app_id, config, Path(state))
    cmd = command(app_id, config, Path(state))
    cwd = str(appmod.app_root(app_id))
    log = _log_path(Path(state), app_id)
    url = url_for(app_id, config)

    if foreground:
        print("Running in the foreground:", " ".join(cmd))
        print(f"Open {url}  (Ctrl+C stops it)")
        try:
            return {"app": app_id, "url": url, "pid": None, "log": str(log), "ready": True,
                    "code": subprocess.call(cmd, cwd=cwd)}
        except KeyboardInterrupt:
            return {"app": app_id, "url": url, "pid": None, "log": str(log), "ready": True,
                    "code": 0}

    with open(log, "ab") as handle:
        handle.write(f"\n--- {time.strftime('%Y-%m-%d %H:%M:%S')} {app_id} ---\n".encode())
        handle.flush()
        process = subprocess.Popen(cmd, cwd=cwd, stdout=handle, stderr=subprocess.STDOUT,
                                   stdin=subprocess.DEVNULL, **_detach())
    ready, detail = wait_ready(url, READY_PATHS.get(app_id), timeout)
    if open_browser and ready:
        try:
            webbrowser.open(url)
        except Exception:  # noqa: BLE001 - a browser is a convenience, not a requirement
            pass
    return {"app": app_id, "name": row["name"], "url": url, "pid": process.pid,
            "log": str(log), "ready": ready, "detail": detail}


def start_all(config: dict, state: Path, *, open_browser: bool = True) -> list[dict]:
    started = []
    if cfg.app_enabled(config, "controlCenter"):
        started.append(start("control-center", config, state, open_browser=False))
    if cfg.app_enabled(config, "aero"):
        started.append(start("aero", config, state, open_browser=False))
    if started and open_browser:
        try:
            webbrowser.open(started[-1]["url"])
        except Exception:  # noqa: BLE001
            pass
    return started
