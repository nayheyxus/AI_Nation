"""REINS Next, mounted into the real Control Center.

The seam between `reins-next/` (which knows nothing about this application) and
`control-center/` (which knows nothing about desired state). Everything here is
wiring; the decisions all live on the other side of it.

Four properties this file is responsible for, none of which the modules it
wires can enforce on their own:

BEARER CREDENTIALS STAY SERVER-SIDE. The transport is built on the existing
    `adapters/reins.py::_call`, which reads the token from the environment or
    the configured file and puts it in an Authorization header. Nothing in a
    response body carries it, no route returns it, and the browser never sees
    it. Reusing that adapter rather than writing a second client is deliberate:
    two credential paths is one too many.

THE ROSTER IS THE CONFIG, NOT THE NETWORK. Nodes come from
    `cc_config.node_definitions()`. A panel whose list of reindeer comes from
    "what answered" cannot show OFFLINE — the node would simply vanish, which
    is the opposite of useful.

rc8 NODES STAY COMPATIBLE. A node running rc8 has no `/desired` and no
    `/recovery`; it answers 404. That is NOT unreachable and must not read as
    OFFLINE — it is a healthy node that has not been upgraded. It gets its own
    state, and no route ever tries to drive desired state on one.

NOTHING RESTARTS. Importing this module opens no sockets and touches no node.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import cc_config
from adapters import reins as reins_adapter

# reins-next is a sibling work area, not an installed package.
NEXT_DIR = cc_config.REPO_ROOT / "reins-next"
if NEXT_DIR.is_dir() and str(NEXT_DIR) not in sys.path:
    sys.path.insert(0, str(NEXT_DIR))

try:
    import control_center_api as CC
    import enrollment as E
    import node_client as NC
    AVAILABLE = True
    IMPORT_ERROR = None
except ImportError as exc:                                 # pragma: no cover
    AVAILABLE = False
    IMPORT_ERROR = str(exc)

# Where the Control Center keeps its enrolment register. Beside the config,
# never inside it: enrolments are runtime state, config is deployed.
REGISTER_PATH = Path(
    cc_config.CONFIG.get("enrolment_register")
    or (cc_config.CONTROL_CENTER_DIR / "enrolments.json"))


def transport(node_id: str, method: str, path: str, body: Any):
    """One call to one reindeer, over the Control Center's own REINS client.

    Raises `NodeUnreachable` when the node did not answer at all, and returns
    the status otherwise — including 404, which is how an rc8 node politely
    says it does not speak REINS Next.
    """
    base = reins_adapter.reins_url_for(node_id.upper())
    if not base:
        raise NC.NodeUnreachable(
            f"{node_id} has no reins_url configured in the Control Center")
    if str(method).upper() != "GET":
        # M1 adaptive node: mutations of a multi-environment node need a fresh
        # confirmed, admitted dispatch environment (shared adapter gate).
        refused = reins_adapter.environment_refusal(node_id)
        if refused is not None:
            return refused
    status, parsed = reins_adapter._call(base + path, method=method, body=body)
    if status == 0:
        # `_call` returns 0 for "could not connect", with the reason in the
        # body. That is OFFLINE, and it is a fact about the node.
        detail = parsed.get("error") if isinstance(parsed, dict) else parsed
        raise NC.NodeUnreachable(f"{node_id}: {detail}")
    return status, parsed


def roster() -> list[str]:
    """Every node the Control Center knows about and has an address for.

    Enabled nodes only — a node switched off in config is not a reindeer that
    has gone quiet, it is one nobody asked for.
    """
    return [n["id"] for n in cc_config.node_definitions()
            if n.get("enabled", True) and n.get("reins_url")]


def build():
    """The router, or None when the work area is absent.

    Returning None rather than raising means a Control Center deployed without
    `reins-next/` still starts. This is additive; it must never be load-bearing
    for the application that already works.
    """
    if not AVAILABLE:                                      # pragma: no cover
        return None
    register = E.Register(REGISTER_PATH)
    client = NC.NodeClient(transport)
    return CC.build_router(register, client, nodes=roster)


def status() -> dict[str, Any]:
    """What the Control Center can say about REINS Next without asking a node."""
    return {
        "available": AVAILABLE,
        "import_error": IMPORT_ERROR,
        "register": str(REGISTER_PATH),
        "roster": roster() if AVAILABLE else [],
        "note": ("REINS Next is additive. Nodes that do not speak it are "
                 "reported as such and are never driven."),
    }
