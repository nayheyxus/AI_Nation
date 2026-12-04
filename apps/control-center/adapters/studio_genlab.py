"""Studio G1: declare the GenLab execution node to the existing Studio R0.1 proxy.

No new route, section, service, port or token. When enabled, StudioWorkflow sees one more node
(node id from the config, default X1) whose URL is inproc://genlab: the R0.1 media-job port backed
by GenLab G0.1, hosted in this CC process. Configuration: cc_config.CONFIG["studio_genlab"] if
present, else studio/studio_genlab/config/studio_genlab.json shipped in the release (dispatch: held).
STUDIO_GENLAB_DISPATCH=held|enabled in the launcher overrides dispatch only.
R0 (studio_product) and the read-only bridge (studio_ops) do not see this node.
"""
from __future__ import annotations

import json
import os
import sys
import threading
from pathlib import Path
from typing import Any, Callable, Optional

import cc_config

_STUDIO_ROOT = Path(__file__).resolve().parents[2] / "studio"
_SIDECAR = _STUDIO_ROOT / "studio_genlab" / "config" / "studio_genlab.json"
GENLAB_PROVIDERS = {"image": "genlab_sdxl_base_1_0", "video": "genlab_wan22_ti2v_5b"}
GENLAB_PROVIDER_IDS = frozenset(GENLAB_PROVIDERS.values())
GENLAB_FIELDS = ("resolution", "count", "worker", "preset", "shots")
INPROC_URL = "inproc://genlab"
_lock = threading.Lock()
_transport: Optional[Callable] = None


def section() -> dict[str, Any]:
    cfg = cc_config.CONFIG.get("studio_genlab") if isinstance(cc_config.CONFIG, dict) else None
    if isinstance(cfg, dict):
        out = dict(cfg)
    else:
        try:
            out = json.loads(_SIDECAR.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {"enabled": False}
    dispatch = os.environ.get("STUDIO_GENLAB_DISPATCH", "").strip().lower()
    if dispatch in ("held", "enabled"):        # launcher-level switch for the HUMAN GO; anything else is ignored
        out["dispatch"] = dispatch
    if not out.get("runtime_root"):
        out["runtime_root"] = os.environ.get("STUDIO_RUNTIME_ROOT") or str(_STUDIO_ROOT / "studio_runtime")
    return out


def node() -> dict[str, str]:
    s = section()
    if not s.get("enabled"):
        return {}
    return {str(s.get("node_id") or "X1"): INPROC_URL}


def _port():
    if str(_STUDIO_ROOT) not in sys.path:
        sys.path.insert(0, str(_STUDIO_ROOT))
    from studio_genlab import service  # noqa: E402  (imported on first GenLab use only)
    return service.instance(section())


def routing_transport(fallback: Callable) -> Callable:
    """inproc://genlab URLs go to the GenLab port; every other URL goes to the normal node transport."""

    def route(url, method="GET", body=None, timeout=0, raw=False):
        if not str(url).startswith(INPROC_URL):
            return fallback(url, method, body, timeout, raw)
        global _transport
        with _lock:
            if _transport is None:
                if str(_STUDIO_ROOT) not in sys.path:
                    sys.path.insert(0, str(_STUDIO_ROOT))
                try:
                    from studio_genlab.inproc import make_transport
                except Exception as exc:  # noqa: BLE001 - GenLab must not take Studio down
                    return 503, {"detail": {"code": "GENLAB_UNAVAILABLE", "detail": f"{type(exc).__name__}"}}, {}
                _transport = make_transport(_port)
        return _transport(url, method, body, timeout, raw)

    return route
