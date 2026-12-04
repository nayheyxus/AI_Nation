"""Narrow §A9 adapter: the transport guard seam over the EXISTING authorities.

This implements no second reservation or policy system. It binds the
attempt(guard={...}) callbacks onto the committed machinery:

  * node_reservation.operations([node], "INFERENCE", ttl_s=..., policy=True)
    owns acquisition, the fleet-admission gate (its own
    `from companion_admission import require_fleet` inside the INFERENCE
    branch), durable dispatch marking (claim.dispatch()) and the nested
    uncertainty rule. guarded_inference is deliberately NOT reused: its
    return-shape assumptions (result[0]['http_status'], optional stream
    report) do not fit a single transport record (Addendum A §A9 reason).
  * for external-admission profiles the applicable lease scope is
    external_execution.scope(worker) (identity-checked health row +
    adapters.intelligence_admission.lease). It is entered before acquisition
    and held for the whole attempt. scope_module is injectable so tests can
    execute this branch without any health probe or network.
  * Reservation disposition follows the committed Claim semantics exactly:
      claim.dispatch()            == durable mark_dispatched (done by
                                     operations() before the guard runs)
      claim.completed()           == mark_completed (only a qualifying
                                     COMPLETE response reaches it; refused
                                     after retain_uncertainty)
      claim.retain_uncertainty()  == mark_uncertain (a nested unverified
                                     outcome can never be cleared by its
                                     caller; release() then QUARANTINEs)
      mark_failed                 == keep uncertainty + release (never
                                     completion)
    The adapter never fabricates dispatch: a gate refusal or uncertainty
    raises before the guard is built, so neither claim.dispatch() nor the
    HTTP request happens (the exception propagates to the caller).

The reservation authority stays the committed LOCAL SQLite Store configured
through AI_NATION_RESERVATION_DB; tests point it at a test-owned tmp_path
database (no remote authority, no fleet state). The external policy boundary
(companion_admission.require_fleet) is imported by operations() at call time
and is replaced in tests via sys.modules injection. Fakes therefore sit only
at the authority/policy/lease boundaries, while operations(), Claim, their
uncertainty handling and this adapter execute for real.
"""
from __future__ import annotations

import contextlib
import sys
from pathlib import Path
from typing import Any, Callable

_CC_DIR = Path(__file__).resolve().parent.parent
_REPO_ROOT = _CC_DIR.parent
for _p in (str(_CC_DIR), str(_REPO_ROOT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)


def guarded_reservation_attempt(worker: dict[str, Any], user_text: str, *, ttl_s: int,
                                attempt_fn: Callable | None = None,
                                scope_module: Any | None = None,
                                **attempt_kwargs) -> dict:
    """One guarded attempt under the committed INFERENCE reservation path.

    scope_module defaults to the committed external_execution module for
    external-admission profiles (no scope for ordinary profiles); tests pass
    a fake to execute the branch at the lease boundary. attempt_fn defaults
    to fabric_transport.attempt.attempt. All other keyword arguments are the
    attempt() keyword arguments (stream, deadline_ts, cancelled, limits...).

    pre_send_freshness (R1.1c, optional) rides in attempt_kwargs and lands
    inside attempt(): the literal-send freshness decision runs AFTER the
    external lease scope, reservation acquisition and the fleet-admission
    policy gate (all blocking, all above) and IMMEDIATELY BEFORE the HTTP
    send. A refusal there leaves through this function's normal guard stack:
    no send, claim uncertainty retained and released (QUARANTINE semantics
    owned by the committed Claim path), no lease or resource leak.
    """
    import node_reservation as nr  # appends its own reins/ path lazily
    from .attempt import attempt

    if attempt_fn is None:
        attempt_fn = attempt

    is_external = worker.get("external_admission") is not None
    if is_external and scope_module is None:
        import external_execution  # committed boundary; never faked by default
        scope_module = external_execution

    nodes = worker.get("reservation_nodes") or [worker.get("id")]

    # The reservation must not outlive the attempt record: this ExitStack (not
    # a decorator) holds the claim open until the record exists, then releases
    # through Claim.release() — QUARANTINE when uncertainty was retained.
    with contextlib.ExitStack() as stack:
        if is_external:
            stack.enter_context(scope_module.scope(worker))
        claims = stack.enter_context(nr.operations(
            nodes, "INFERENCE", ttl_s=ttl_s, complete=False, policy=True))
        guard = _Guard(claims)
        return attempt_fn(worker, user_text, guard=guard.as_mapping(),
                          **attempt_kwargs)
    raise AssertionError("unreachable")  # pragma: no cover


class _Guard:
    """Maps §A9 guard ops onto the claims' committed dispositions."""

    def __init__(self, claims: list):
        self.claims = claims
        self.ops: list[str] = []

    def as_mapping(self) -> dict:
        def before_dispatch():
            # operations() already dispatched; a refusal here could not unsend
            # that durable marking, so refusal happens only in the gates that
            # run before this guard is built (require_fleet, scope, acquisition).
            self.ops.append("before_dispatch")
            return None

        def mark_dispatched():
            self.ops.append("mark_dispatched")  # claim.dispatch() already ran

        def mark_uncertain():
            self.ops.append("mark_uncertain")
            for claim in self.claims:
                claim.retain_uncertainty()

        def mark_completed():
            self.ops.append("mark_completed")
            for claim in self.claims:
                claim.completed()

        def mark_failed():
            self.ops.append("mark_failed")
            for claim in self.claims:
                claim.retain_uncertainty()   # keep durable uncertainty
                claim.release()              # QUARANTINE through the committed path

        return {"before_dispatch": before_dispatch, "mark_dispatched": mark_dispatched,
                "mark_uncertain": mark_uncertain, "mark_completed": mark_completed,
                "mark_failed": mark_failed}
