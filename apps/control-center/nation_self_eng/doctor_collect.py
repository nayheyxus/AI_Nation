"""Typed read-only Doctor collectors. No generic callable injection."""
from __future__ import annotations

from nation_self_eng.contract import FORBIDDEN_MUTATIONS

_SNAPSHOT_FNS = {}


class ObservationOnlyViolation(PermissionError):
    """Doctor attempted a forbidden mutation or untyped collector registration."""


def refuse_mutation(action, *_args, **_kwargs):
    raise ObservationOnlyViolation(
        f"Doctor R0 is observation-only; refused {action}"
    )


class HostReader:
    def read_host(self, node):
        return None


class ReinsReader:
    def read_reins(self, node):
        return None


class EngineProbe:
    def read_engine(self, node):
        return None


class ReservationSnapshotReader:
    def read_reservation(self, node):
        return None


class TrustedObservationReader:
    def read_trusted_observation(self, node):
        return None


class RpcReader:
    def read_rpc(self, node):
        return None


class DesiredStateReader:
    def read_desired(self, node):
        return None


class RuntimeCapabilityReader:
    """Optional --list-devices observation. Default is absent (None)."""

    def read_runtime_capability(self, node):
        return None


class ConfiguredRuntimeCapabilityReader(RuntimeCapabilityReader):
    """Opt-in. observe_fleet does not register this automatically.

    Target is always derived from the node currently being read. Locality,
    if needed, is an explicit set of node ids, not a constructor-pinned
    identity that would stamp one node's report onto the rest of the fleet.
    """

    def __init__(self, probe=None, local_node_ids=()):
        self.probe = probe
        self.local_node_ids = frozenset(str(n).upper() for n in (local_node_ids or ()))

    def read_runtime_capability(self, node):
        from nation_self_eng.runtime_capability import attest
        from nation_self_eng.runtime_capability_targets import target_for

        node_id = node.get("node_id") if isinstance(node, dict) else node
        target = target_for(node_id)
        if not target:
            return None
        local = str(node_id or "").upper() in self.local_node_ids
        binary = target.get("list_devices_binary")
        if not binary:
            return attest(
                binary_path="",
                expected_device_ids=target["expected_device_ids"],
                expected_backend=target["expected_backend"],
                probe=self.probe,
                local=local,
            )
        return attest(
            binary_path=binary,
            expected_device_ids=target["expected_device_ids"],
            expected_backend=target["expected_backend"],
            probe=self.probe,
            local=local,
        )


APPROVED_ADAPTERS = (
    HostReader, ReinsReader, EngineProbe, ReservationSnapshotReader,
    TrustedObservationReader, RpcReader, DesiredStateReader,
    RuntimeCapabilityReader,
)

_SLOT_TO_TYPE = {
    "host": HostReader,
    "reins": ReinsReader,
    "engine": EngineProbe,
    "reservation": ReservationSnapshotReader,
    "trusted_observation": TrustedObservationReader,
    "rpc": RpcReader,
    "desired": DesiredStateReader,
    "runtime_capability": RuntimeCapabilityReader,
}

_READ_METHOD = {
    "host": "read_host",
    "reins": "read_reins",
    "engine": "read_engine",
    "reservation": "read_reservation",
    "trusted_observation": "read_trusted_observation",
    "rpc": "read_rpc",
    "desired": "read_desired",
    "runtime_capability": "read_runtime_capability",
}

_NAME_TO_SLOT = {
    "host_reachability": "host",
    "reins_status": "reins",
    "engine_process": "engine",
    "http_health": "engine",
    "inference_proof": "engine",
    "model_identity": "engine",
    "reservation_snapshot": "reservation",
    "trusted_observation": "trusted_observation",
    "rpc_sidecar": "rpc",
    "superbrain_session": "rpc",
    "desired_state": "desired",
    "runtime_capability": "runtime_capability",
}


class SnapshotOnlyReservation(ReservationSnapshotReader):
    """Capability-minimized RA-1 view: snapshot only. No inner client."""

    __slots__ = ("_token",)

    def __init__(self, client):
        snapshot = getattr(client, "snapshot", None)
        if not callable(snapshot):
            raise ObservationOnlyViolation("snapshot capability required")
        token = object()
        object.__setattr__(self, "_token", token)
        _SNAPSHOT_FNS[token] = snapshot

    def snapshot(self, node):
        fn = _SNAPSHOT_FNS.get(object.__getattribute__(self, "_token"))
        if fn is None:
            raise ObservationOnlyViolation("snapshot capability unavailable")
        return fn(node)

    def read_reservation(self, node):
        snap = self.snapshot(node.get("node_id") if isinstance(node, dict) else node)
        if not isinstance(snap, dict):
            return None
        return {
            "authenticated_snapshot": True,
            "state": snap.get("state"),
            "fail_closed": False,
            "ra1_reachable": True,
        }

    def acquire(self, *args, **kwargs):
        refuse_mutation("acquire")

    def check(self, *args, **kwargs):
        refuse_mutation("check")

    def dispatch(self, *args, **kwargs):
        refuse_mutation("dispatch")

    def release(self, *args, **kwargs):
        refuse_mutation("release")

    def __getattr__(self, name):
        if name in {"_inner", "inner", "client", "__inner__"}:
            raise AttributeError(name)
        if name in FORBIDDEN_MUTATIONS or name.startswith("acquire"):
            return lambda *a, **k: refuse_mutation(name)
        raise AttributeError(name)

    def __dir__(self):
        return ["snapshot", "read_reservation"]


class ReadOnlyCollectors:
    """Registry of constructed approved adapter types only."""

    ALLOWED = frozenset(_NAME_TO_SLOT)

    def __init__(self, adapters=None, **slots):
        self._adapters = {
            "host": HostReader(),
            "reins": ReinsReader(),
            "engine": EngineProbe(),
            "reservation": ReservationSnapshotReader(),
            "trusted_observation": TrustedObservationReader(),
            "rpc": RpcReader(),
            "desired": DesiredStateReader(),
            "runtime_capability": RuntimeCapabilityReader(),
        }
        for item in _iter_adapters(adapters, slots):
            self.register(item)

    def register(self, adapter):
        if not isinstance(adapter, APPROVED_ADAPTERS):
            raise ObservationOnlyViolation(
                f"unapproved adapter type {type(adapter).__name__}"
            )
        for slot, cls in _SLOT_TO_TYPE.items():
            if isinstance(adapter, cls):
                self._adapters[slot] = adapter
                return
        raise ObservationOnlyViolation("adapter did not match a collector slot")

    def read(self, name, *args, **kwargs):
        if name in FORBIDDEN_MUTATIONS:
            refuse_mutation(name)
        if name not in self.ALLOWED:
            raise ObservationOnlyViolation(f"unknown collector {name}")
        slot = _NAME_TO_SLOT[name]
        adapter = self._adapters[slot]
        method = getattr(adapter, _READ_METHOD[slot])
        return method(*args, **kwargs)

    def __getattr__(self, name):
        if name in FORBIDDEN_MUTATIONS:
            return lambda *a, **k: refuse_mutation(name)
        raise AttributeError(name)


def _iter_adapters(adapters, slots):
    items = []
    if adapters is None:
        pass
    elif isinstance(adapters, (list, tuple)):
        items.extend(adapters)
    elif isinstance(adapters, APPROVED_ADAPTERS):
        items.append(adapters)
    elif isinstance(adapters, dict):
        raise ObservationOnlyViolation("arbitrary callables cannot be registered")
    else:
        raise ObservationOnlyViolation("unapproved collector argument")
    for key, value in slots.items():
        if key not in _SLOT_TO_TYPE:
            raise ObservationOnlyViolation(f"unknown collector slot {key}")
        if not isinstance(value, _SLOT_TO_TYPE[key]):
            raise ObservationOnlyViolation(
                f"slot {key} requires {_SLOT_TO_TYPE[key].__name__}"
            )
        items.append(value)
    return items


def collect_snapshot(nodes, collectors, *, observed_at):
    if isinstance(collectors, dict):
        raise ObservationOnlyViolation("arbitrary callables cannot be registered")
    if not isinstance(collectors, ReadOnlyCollectors):
        collectors = ReadOnlyCollectors(collectors)
    out = []
    for node in nodes:
        node_id = node["node_id"] if isinstance(node, dict) else node
        base = dict(node) if isinstance(node, dict) else {"node_id": node_id}
        for name in ReadOnlyCollectors.ALLOWED:
            try:
                value = collectors.read(name, base)
            except ObservationOnlyViolation:
                raise
            except Exception:
                value = None
            if value is None:
                continue
            if not isinstance(value, dict):
                continue
            if name == "host_reachability":
                base["host"] = {**(base.get("host") or {}), **value}
            elif name == "reins_status":
                base["reins"] = {**(base.get("reins") or {}), **value}
            elif name in ("engine_process", "http_health", "inference_proof", "model_identity"):
                base["engine"] = {**(base.get("engine") or {}), **value}
            elif name == "reservation_snapshot":
                base["reservation"] = {**(base.get("reservation") or {}), **value}
            elif name == "trusted_observation":
                base["trusted_observation"] = {**(base.get("trusted_observation") or {}), **value}
            elif name in ("rpc_sidecar", "superbrain_session"):
                base["rpc"] = {**(base.get("rpc") or {}), **value}
            elif name == "desired_state":
                base["reins"] = {**(base.get("reins") or {}), **value}
            elif name == "runtime_capability":
                base["runtime_capability"] = value
        out.append(base)
    return {"observed_at": observed_at, "nodes": out}
