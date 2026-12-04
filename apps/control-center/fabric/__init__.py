"""SUPERBRAIN fabric — R1-A (contracts, validation, pure projections).

Design basis: SUPERBRAIN-R1-COGNITIVE-FABRIC-DESIGN.md + Addendum A + the R1-A
GO corrections (budget evidence, deadlines, result precedence, placement
relations, unit-specific caps, total occupancy).

PURITY CONTRACT (enforced by tests/test_fabric_purity.py):
  * no provider, network, health, filesystem, clock or process access;
  * no lifecycle imports (superbrain, superbrain_models, rpc_ops, reins, ...);
  * every time-dependent function takes `now` / monotonic values as inputs;
  * nothing here is authority: results carry authority NONE.

Nothing in this package is wired into Control Center in R1-A.
"""

CONTRACT_VERSION = "r1a"
SCHEMA_IDS = (
    "sb.capability/v1",
    "sb.graph/v1",
    "sb.attempt/v1",
    "sb.budget/v1",
    "sb.occupancy/v1",
    "sb.result/v1",
    "sb.events/v1",
)
