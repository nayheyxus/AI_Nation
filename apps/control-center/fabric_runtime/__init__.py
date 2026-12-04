"""SUPERBRAIN fabric_runtime — R1-B offline graph executor (DIRECT / CRITIQUE / REFINE).

Dependency direction: fabric_runtime -> fabric, fabric_transport. The pure
fabric package never imports this package (enforced by tests).

EXECUTOR CONTRACT (this slice):
  * in-process, sequential: one attempt in flight at a time, no queue, no
    general workflow engine. Graphs wider than one ready node (PANEL, any
    min_complete quorum) are refused as UNSUPPORTED_GRAPH_SHAPE;
  * every dependency is injected: graph, caller-built context envelope, offer
    source, trusted endpoint resolver, budget evidence, guarded transport,
    clocks and cancellation. There is no default path to the real fleet and no
    default transport or guard;
  * validation, dependencies/when-gates, offer eligibility/placement/ranking,
    context budgeting, deadline authorization, gates and commit resolution
    are the committed fabric functions; this package only sequences them;
  * graph-level retry/fallback happens here; the transport stays single-attempt;
  * no model lifecycle, no parsing of model text into commands, endpoints,
    graph changes or authority. Results carry authority NONE.

Nothing in this package is wired into Control Center.
"""

CONTRACT_VERSION = "r1b-executor"

from .executor import execute, rendering_scope, envelope_system_digest, template_sha256  # noqa: E402

__all__ = ["execute", "rendering_scope", "envelope_system_digest", "template_sha256",
           "CONTRACT_VERSION"]
