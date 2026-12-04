"""Explicit node-local observation composition. Importing this module does no I/O.

The already-running REINS host supplies only trusted read capabilities. Do not
import agent here: its module initialization adopts an engine and loads a token.
No driver, ledger, inference, lifecycle or desired-state writer is composed.
"""
from __future__ import annotations

from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
import platform

from adapters import molding_identity as identity
from adapters.evidence_contracts import epoch, utc_now
from adapters.molding_observation import (
    ObservationEndpoint, ResidentObserver, _bounded_get, _fresh, _key, _origin, _unknown,
    same_host_boot,
)
from adapters.molding_receipts import PinnedReceipt, PinnedRuntimeBundle, _plain_path
from adapters.molding_reins_probe import LlamaReadOnlyHTTP, ReinsResidentProbe, ReinsStateReader

# Explicit approved Windows observation runtime profiles only.
# Not "any Windows node": X1 and unknown remain unsupported.
# Origin is always loopback + approved engine_port — never an operator-supplied arbitrary URL.
APPROVED_OBSERVATION_PROFILES = {
    'MSI': {'backend': 'llama_cpp', 'engine_port': 8080,
            'inference_origin': 'http://127.0.0.1:8080',
            'launch_vocabulary': 'default'},
    'DESKTOP': {'backend': 'llama_cpp', 'engine_port': 8081,
                'inference_origin': 'http://127.0.0.1:8081',
                'launch_vocabulary': 'desktop_unsloth'},
}
# Historical MSI constant retained for existing MSI fixtures/assertions.
INFERENCE_ORIGIN = APPROVED_OBSERVATION_PROFILES['MSI']['inference_origin']


def approved_inference_origin(node):
    profile = APPROVED_OBSERVATION_PROFILES.get(node)
    if profile is None:
        _unknown('observation node is not an approved Windows runtime profile')
    return profile['inference_origin']


@dataclass(frozen=True)
class ObservationConfig:
    enabled: bool = False
    node: str = 'MSI'
    audience: str | None = None
    observation_origin: str | None = None
    key_id: str | None = None
    key_path: str | None = None
    model_path: str | None = None
    runtime_path: str | None = None
    hardware_receipt_path: str | None = None
    resident_binding_path: str | None = None
    model_identity_id: str | None = None
    deployment_profile_id: str | None = None


@dataclass(frozen=True)
class PureReinsReaders:
    """Capabilities supplied in-process by the already-running REINS owner.

    Bind snapshot_source=S.snapshot, busy_source=local_busy_reason, and
    pids_source=BACKEND.find_pids. Bind desired_source/workload_source to fresh
    read-only authority snapshots (or ReadOnlyJSON below), not status routes.
    Bind models_source to reins_config.enabled_models(CONFIG) (or equivalent)
    so residency resolves catalog ID -> runtime alias. Callbacks are trusted
    application code, never request-supplied plugins.
    """
    snapshot_source: object
    busy_source: object
    pids_source: object
    desired_source: object
    workload_source: object
    backend_control: bool
    models_source: object = None

    def compose(self, now, *, busy_source, node):
        if self.backend_control is not True or not all(callable(getattr(self, k)) for k in (
                'snapshot_source', 'busy_source', 'pids_source', 'desired_source', 'workload_source')):
            _unknown('explicit pure REINS read capabilities required')
        return ReinsStateReader(snapshot_source=self.snapshot_source, busy_source=busy_source,
            pids_source=self.pids_source, desired_source=_NodeAuthority(self.desired_source, node),
            workload_source=_NodeAuthority(self.workload_source, node), backend_control=self.backend_control, now=now)


class _NodeAuthority:
    def __init__(self, source, node):
        self._source, self.node = source, node

    def __call__(self):
        value = identity.bounded(self._source())
        if not isinstance(value, dict) or value.get('node') != self.node:
            _unknown('authority snapshot is not bound to this node')
        return value


class _StrictBusy:
    """local_busy_reason conflates unavailable /slots with idle. Require proof.

    A second bounded read of the local slots requires every processing flag to
    be an explicit false. This never calls a status/reconcile or inference route.
    """
    def __init__(self, local_busy_source, transport, inference_origin):
        self._local, self._transport, self._origin = local_busy_source, transport, inference_origin

    def __call__(self):
        reason = self._local()
        if reason is not None: return reason
        slots = _bounded_get(self._origin + '/slots', transport=self._transport)
        if (not isinstance(slots, list) or not slots or
                any(not isinstance(slot, dict) or slot.get('is_processing') is not False for slot in slots)):
            _unknown('explicit idle runtime slots required')
        return None


def _read_file(path, limit):
    """Bounded local operator files only; no implicit lookup of existing secrets."""
    if not isinstance(path, (str, Path)) or not Path(path).is_absolute():
        _unknown('explicit absolute observation provisioning path required')
    try:
        with _plain_path(path).open('rb') as stream:
            data = stream.read(limit + 1)
        if not 0 < len(data) <= limit: _unknown('observation provisioning file exceeds bounds')
        return data
    except OSError:
        _unknown('observation provisioning file unavailable')


class ReadOnlyJSON:
    """Re-read an operator/authority-owned bounded JSON file; never renew its date."""
    def __init__(self, path):
        self.path = path

    def __call__(self):
        try:
            value = identity.strict_json(_read_file(self.path, 65536))
            if not isinstance(value, dict): raise ValueError()
            return value
        except (ValueError, RecursionError):
            _unknown('observation provisioning JSON unavailable or malformed')


class HostHardwareSource:
    """Fresh receipt bound to the configured node, OS hostname AND OS boot time.

    Device UUID/backend/VRAM remain explicit operator-verified hardware claims;
    RAM and boot identity are independently read from this host on every call.
    """
    def __init__(self, path, *, node, process_api, hostname_source, now):
        self._read = ReadOnlyJSON(path)
        self.node, self._os, self._hostname, self.now = node, process_api, hostname_source, now

    def __call__(self):
        receipt = self._read()
        if (receipt.get('node') != self.node or receipt.get('host_name') != self._hostname() or
                not same_host_boot(receipt.get('host_boot_time'), self._os.boot_time()) or
                receipt.get('host_ram_bytes') != self._os.virtual_memory().total or
                not _fresh(receipt.get('observed_at'), self.now(), 3600) or
                receipt.get('method') not in ('operator_verified_manifest', 'authenticated_node_telemetry') or
                not identity.text(receipt.get('reference'))):
            _unknown('fresh local host-bound hardware receipt required')
        return receipt


class _ObservationOnly:
    def __init__(self, observer, now):
        self._observer, self.now = observer, now

    def observe(self):
        # Snapshot only: never acquire, prepare, renew, recover or release a lease.
        from node_reservation import configured_store
        before = configured_store().snapshot(self._observer.deployment['node'])
        if before['reservation'] is not None: _unknown('node is reserved')
        row = self._observer.observe()
        evidence = row['runtime_evidence']
        after = configured_store().snapshot(row['node'])
        if (before != evidence['node_reservation'] or before != after or
                not _fresh(row['admission']['observed_at'], self.now()) or
                not _fresh(evidence['hardware_observed_at'], self.now(), 3600)):
            _unknown('observation authority/state changed or evidence expired')
        if (self._observer._runtime_receipt.check() != evidence['runtime_receipt'] or
                self._observer._model_receipt.check() != evidence['model_receipt']):
            _unknown('observation artifact/bundle receipt changed before publication')
        return row


class ObservationService:
    """Owns immutable file pins; router publication is a second explicit gate."""
    def __init__(self, endpoint, resources):
        self.endpoint, self._resources, self._closed = endpoint, resources, False

    def router(self, *, enabled=False):
        if type(enabled) is not bool: raise ValueError('explicit boolean mount gate required')
        if not enabled: return None
        if self._closed: _unknown('observation service closed')
        return self.endpoint.router()

    def close(self):
        self._closed = True
        self._resources.close()

    def __enter__(self): return self
    def __exit__(self, *_): self.close()


def _prepare(config, model, deployment, readers, resources, process_api, hostname_source, llama_transport, now):
    model, deployment = identity.bounded(model), identity.bounded(deployment)
    identity.validate_exact(model, deployment, now())
    bundle = identity.require_runtime_bundle(deployment)
    profile = APPROVED_OBSERVATION_PROFILES.get(config.node)
    if (profile is None or deployment['node'] != config.node or
            config.model_identity_id != identity.model_identity_id(model) or
            config.deployment_profile_id != identity.deployment_profile_id(deployment)):
        _unknown('explicit approved observation node exact manifest identity mismatch')
    origin = profile['inference_origin']
    if type(readers) is not PureReinsReaders: _unknown('pure REINS readers required')
    state = readers.compose(now, busy_source=_StrictBusy(readers.busy_source, llama_transport, origin),
                            node=config.node)
    if process_api is None:
        import psutil
        process_api = psutil
    for path in (config.model_path, config.runtime_path):
        if not isinstance(path, (str, Path)) or not Path(path).is_absolute():
            _unknown('explicit absolute model/runtime pin paths required')
    model_pin = resources.enter_context(PinnedReceipt(config.model_path,
        expected_sha256=model['artifact']['sha256'], tokenizer=True))
    runtime_pin = resources.enter_context(PinnedRuntimeBundle(Path(config.runtime_path).parent, bundle=bundle))
    if Path(config.runtime_path) != Path(runtime_pin.path):
        _unknown('configured runtime path is not the primary bundle component')
    hardware = HostHardwareSource(config.hardware_receipt_path, node=config.node,
        process_api=process_api, hostname_source=hostname_source, now=now)
    probe = ReinsResidentProbe(node=config.node, state_source=state, hardware_source=hardware,
        runtime=LlamaReadOnlyHTTP(origin, transport=llama_transport), process_api=process_api,
        models_source=readers.models_source, now=now)
    return model, deployment, model_pin, runtime_pin, probe, origin


def _observer(prepared, binding, now):
    model, deployment, model_pin, runtime_pin, probe, origin = prepared
    deployment['provenance']['resident_artifact_binding'] = identity.bounded(binding)
    return _ObservationOnly(ResidentObserver(model=model, deployment=deployment,
        model_receipt=model_pin, runtime_receipt=runtime_pin, probe=probe,
        inference_origin=origin, now=now), now)


def create_msi_observation(config=ObservationConfig(), *, model=None, deployment=None, readers=None,
                           process_api=None, hostname_source=platform.node, llama_transport=None, now=utc_now):
    """Explicit preparation, not startup wiring. Disabled returns without any I/O.

    Historical MSI factory name: accepts approved profiles MSI|DESKTOP only.
    Enabled preparation opens/hashes the configured model and runtime bundle and loads
    a dedicated raw HMAC key and explicit binding. It does not mount a router or
    run inference. OS/REINS/HTTP evidence is sampled only on authenticated reads.
    Tests supply synthetic process_api and HTTP MockTransport, never live models.
    """
    if type(config) is not ObservationConfig or type(config.enabled) is not bool:
        raise ValueError('explicit observation configuration required')
    if not config.enabled: return None
    if not all(identity.text(v, 128) for v in (config.node, config.audience, config.key_id)):
        _unknown('dedicated observation peer configuration required')
    _origin(config.observation_origin)
    key = _key(_read_file(config.key_path, 4096))
    binding = ReadOnlyJSON(config.resident_binding_path)()
    with ExitStack() as resources:
        prepared = _prepare(config, model, deployment, readers, resources,
            process_api, hostname_source, llama_transport, now)
        observer = _observer(prepared, binding, now)
        endpoint = ObservationEndpoint(origin=config.observation_origin, node=config.node,
            audience=config.audience, key_id=config.key_id, key=key, observer=observer, now=now)
        return ObservationService(endpoint, resources.pop_all())


def operator_bind_current_resident(config, *, model, deployment, readers, expected_pid,
        expected_started_at, reference, operator_verified_manifest=False, process_api=None,
        hostname_source=platform.node, llama_transport=None, now=utc_now):
    """Return (never write) the existing resident_artifact_binding contract.

    This is a separate operator preparation API, NOT an HTTP endpoint or an
    automatic service fallback. True asserts independent verification of bytes
    already loaded by the specified PID/start. Pins/path/alias cannot prove that.
    Never invoke on behalf of an observation request or periodically refresh it.
    """
    if (operator_verified_manifest is not True or type(expected_pid) is not int or expected_pid <= 0 or
            epoch(expected_started_at) is None or not identity.text(reference)):
        _unknown('explicit operator resident-byte assertion and PID/start/reference required')
    with ExitStack() as resources:
        prepared = _prepare(config, model, deployment, readers, resources,
            process_api, hostname_source, llama_transport, now)
        sample = prepared[-2].sample()  # probe; prepared[-1] is inference_origin
        if sample['engine_pid'] != expected_pid or epoch(sample['engine_started_at']) != epoch(expected_started_at):
            _unknown('operator assertion does not match current managed OS PID/start')
        binding = {'method':'operator_verified_manifest', 'reference':reference, 'observed_at':now(),
            'engine_pid':sample['engine_pid'], 'engine_started_at':sample['engine_started_at'],
            'model_sha256':prepared[0]['artifact']['sha256'], 'runtime_sha256':prepared[1]['runtime_sha256'],
            'runtime_bundle_id':identity.runtime_bundle_id(prepared[1]['runtime_bundle'])}
        # Re-sample through every exact identity/admission check before returning.
        _observer(prepared, binding, now).observe()
        return binding
