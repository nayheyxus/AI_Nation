"""Future Control Center API contract for Doctor R0.

Not registered on the production server in this slice. Product/UI work
comes after the engine proves useful.
"""
from nation_self_eng.contract import FUTURE_API
from nation_self_eng.doctor import diagnose


def report_from_snapshot(snapshot, *, now=None):
    """Pure adapter: snapshot in, Doctor R0 JSON out. No FastAPI import."""
    return diagnose(snapshot, now=now)


def route_contract():
    return dict(FUTURE_API)
