"""GET-only Doctor composition. All injected readers are passive by contract."""
from fastapi import APIRouter

from adapters.doctor import diagnose
from adapters.evidence_contracts import utc_now


class DoctorService:
    def __init__(self, *, nodes, cached, traffic, store, superbrain, clock=utc_now):
        self.sources = dict(nodes=nodes, cached=cached, traffic=traffic, store=store, superbrain=superbrain)
        self.clock = clock

    def report(self):
        snapshot = {}
        for name, read in self.sources.items():
            try:
                snapshot[name] = read()
            except Exception:
                # One unavailable source must not hide other findings or leak exception text.
                snapshot[name] = None
        from nation_self_eng.doctor_remediation import classify
        return classify(diagnose(snapshot, now=self.clock()))


def build_router(service):
    router = APIRouter(prefix="/api/doctor", tags=["AI NATION Doctor"])

    @router.get("")
    def report():
        return service.report()

    return router


def default_service():
    import cc_config
    from adapters import evidence_capture, reins_ops, superbrain
    from adapters.performance_evidence import Store
    return DoctorService(nodes=cc_config.node_definitions, cached=reins_ops.cached_evidence,
                         traffic=evidence_capture.snapshot,
                         store=lambda: Store(evidence_capture.store_path()).snapshot(),
                         superbrain=superbrain.evidence_session_facts)


def default_router():
    passive = default_service()

    class LatestService:
        def report(self):
            from nation_self_eng.doctor_remediation import get_service
            return get_service().latest_report() or passive.report()

    return build_router(LatestService())
