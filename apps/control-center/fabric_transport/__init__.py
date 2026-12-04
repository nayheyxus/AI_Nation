"""SUPERBRAIN fabric_transport — R1-B-T (single-attempt bounded HTTP transport).

Sibling package of fabric (dependency direction: fabric_transport -> fabric;
fabric never imports fabric_transport — enforced by tests). Pure R1-A
accounting is NOT duplicated here: the transport only reads bytes off the wire
and feeds them to fabric.bounded accumulators, honouring their read hints and
committing to their codes, units and completion rules.

TRANSPORT CONTRACT (this slice):
  * ONE attempt: no retries, fallbacks, scheduling or model lifecycle;
  * request bodies are built by coordinator.build_chat_body /
    build_stream_chat_body through a narrow adapter (no forking);
  * no tools/tool_choice outbound; endpoint URLs come from the trusted caller;
  * deadline + cancellation bound connection, headers and body together
    (a slow drip cannot extend the total deadline);
  * every response is closed on success, error, cap, cancellation and timeout;
  * cancellations before dispatch send nothing and report dispatch uncertainty
    honestly; transport-side cancellation is never proof a backend stopped.

Nothing here is wired into Control Center. No live authority is contacted;
guards are satisfied by caller-supplied interfaces (tests inject fakes).
"""

CONTRACT_VERSION = "r1b-t"

__all__ = ["request", "reader", "attempt", "reservation_adapter", "CONTRACT_VERSION"]
