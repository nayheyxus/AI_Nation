"""Node-side, read-only REINS managed-process / llama.cpp observation adapter.

Application composition supplies a PURE snapshot of REINS state, its managed
launch record and protected-workload/desired-state reads. Never pass rc8's
engine_status route: that route reconciles/adopts processes on a read.
"""
from __future__ import annotations

import hashlib
import os
from datetime import datetime, timezone
from urllib.parse import urlsplit

import httpx

from adapters import molding_identity as identity
from adapters.molding_observation import _bounded_get, _fresh, _origin, _unknown, alias_matches_identity, launch_arguments, launch_vocabulary_for_node, same_host_boot
from adapters.evidence_contracts import epoch, utc_now


def enabled_catalog_models(models):
    """Authoritative REINS catalog index — mirrors reins_config.enabled_models.

    Accepts the map returned by enabled_models (id -> entry) or a raw models list.
    """
    out = {}
    if isinstance(models, list):
        rows = models
    elif isinstance(models, dict):
        # enabled_models map: id -> entry dict
        if models and all(isinstance(v, dict) for v in models.values()):
            for mid, entry in models.items():
                if not isinstance(mid, str) or not mid or not isinstance(entry, dict):
                    return {}
                if entry.get('enabled', True) is False:
                    continue
                if entry.get('id') not in (None, '') and str(entry['id']) != mid:
                    return {}
                out[mid] = entry
            return out
        rows = models.get('models') if isinstance(models.get('models'), list) else None
        if rows is None:
            return {}
    else:
        return {}
    for entry in rows:
        if isinstance(entry, dict) and entry.get('id') and entry.get('enabled', True):
            out[str(entry['id'])] = entry
    return out


def catalog_runtime_alias(catalog_id, models):
    """Resolve REINS catalog ID -> runtime alias using the authoritative catalog map.

    Uses the same `alias` field as adoption, GET /models, and _wait_engine_ready.
    Returns None (fail closed) when: catalog id absent; catalog/entry absent;
    alias absent; mapping ambiguous/inconsistent. Never falls back to
    bool(catalog_id) or cross-namespace equality.
    """
    if not isinstance(catalog_id, str) or not catalog_id.strip():
        return None
    catalog = enabled_catalog_models(models)
    if not catalog:
        return None
    entry = catalog.get(catalog_id)
    if not isinstance(entry, dict):
        return None
    if entry.get('id') not in (None, '') and str(entry['id']) != catalog_id:
        return None
    alias = entry.get('alias')
    if not isinstance(alias, str) or not alias.strip():
        return None
    for mid, other in catalog.items():
        if mid == catalog_id or not isinstance(other, dict):
            continue
        other_alias = other.get('alias')
        if isinstance(other_alias, str) and other_alias == alias:
            return None
    return alias


class LlamaReadOnlyHTTP:
    def __init__(self, origin, *, transport=None):
        self.origin = _origin(origin, loopback=True)
        self._transport = transport

    def sample(self):
        try:
            health = _bounded_get(self.origin + '/health', transport=self._transport)
            props = _bounded_get(self.origin + '/props', transport=self._transport)
            if not isinstance(health, dict) or health.get('status') != 'ok' or not isinstance(props, dict):
                _unknown('llama.cpp health/properties incomplete')
            return props
        except (httpx.HTTPError, ValueError, TypeError):
            _unknown('llama.cpp read-only probe unavailable')


class ReinsStateReader:
    """Read existing REINS state without engine_status's reconcile/adopt behavior.

    snapshot_source = rc8 S.snapshot (pure); busy_source = local_busy_reason;
    pids_source = read-only backend.find_pids. desired_source and workload_source
    must return fresh read-only authority snapshots, never synthesized defaults.
    This records current REINS management, not a claim that REINS spawned it.
    """
    def __init__(self, *, snapshot_source, busy_source, pids_source, desired_source,
                 workload_source, backend_control, now=utc_now):
        self._snapshot, self._busy, self._pids = snapshot_source, busy_source, pids_source
        self._desired, self._workload = desired_source, workload_source
        self._control, self.now = backend_control, now

    def __call__(self):
        now = self.now()
        snapshot = identity.bounded(self._snapshot())
        desired, workload = identity.bounded(self._desired()), identity.bounded(self._workload())
        if (not isinstance(desired,dict) or not isinstance(workload,dict) or
                not _fresh(desired.get('observed_at'),now) or not _fresh(workload.get('observed_at'),now)):
            _unknown('fresh desired/workload authority unavailable')
        pid, pids, reason = snapshot.get('pid'), self._pids(), self._busy()
        if (type(pid) is not int or pid <= 0 or type(self._control) is not bool or
                not isinstance(pids,list) or any(type(v) is not int or v <= 0 for v in pids) or
                reason is not None and not isinstance(reason,str)):
            _unknown('REINS managed-PID snapshot incomplete')
        if pid not in pids: _unknown('managed PID absent from current backend process inventory')
        return {'pid':pid, 'observed_at':min((now,desired['observed_at'],workload['observed_at']),key=epoch),
                'owner':'REINS', 'ownership_basis':'reins-managed-pid-and-live-os-identity-v1',
                'backend_control':self._control, 'engine_healthy':snapshot.get('state')=='READY',
                'loaded_model':snapshot.get('current_model_id'), 'busy':reason is not None,
                'unmanaged_pids':[v for v in pids if v!=pid], 'reserved':workload.get('reserved'),
                'protected_workloads':workload.get('protected_workloads'), 'desired_intent':desired.get('intent'),
                'operator_stop':False if desired.get('intent')=='RUNNING' else desired.get('operator_stop')}


def _executable_matches_argv0(executable, argv0):
    """Match process.exe() to cmdline argv[0] without depending on observer cwd.

    Absolute or path-containing argv0: normalize with normpath (never abspath) and
    require full-path equality with executable.
    Bare image name: case-insensitive basename equality with executable.
    Missing/empty argv0 fails closed (caller raises).
    """
    if not isinstance(executable, str) or not executable:
        return False
    if not isinstance(argv0, str) or not argv0:
        return False
    # Path-containing: absolute, UNC, drive form, or any directory separator.
    if (os.path.isabs(argv0) or argv0.startswith(('\\', '//')) or '/' in argv0 or '\\' in argv0
            or (len(argv0) >= 2 and argv0[1] == ':' and argv0[0].isalpha())):
        return (os.path.normcase(os.path.normpath(argv0))
                == os.path.normcase(os.path.normpath(executable)))
    return (os.path.normcase(os.path.basename(argv0))
            == os.path.normcase(os.path.basename(executable)))


class ReinsResidentProbe:
    """No subprocess, shell, process control, config writes or fallback ownership.

    state_source and hardware_source must be local trusted read-only callbacks.
    Their timestamps are checked; hardware receipt may be operator-produced but
    must include host_boot_time, reference and verification time (at most 1h).
    state_source is either ReinsStateReader over the CURRENT REINS managed PID,
    or a trusted adapter carrying an actual managed_launch_record. The former
    does not claim spawn provenance; both require positive live OS identity.
    """
    def __init__(self, *, node, state_source, hardware_source, runtime, process_api=None,
                 models_source=None, now=utc_now):
        if process_api is None:
            import psutil
            process_api = psutil
        self.node, self._state, self._hardware, self._runtime = node, state_source, hardware_source, runtime
        self._models, self._os, self.now = models_source, process_api, now

    def _resolved_loaded_alias(self, state):
        """Catalog ID in state['loaded_model'] -> authoritative runtime alias."""
        if not callable(self._models):
            return None
        try:
            models = identity.bounded(self._models())
        except Exception:
            return None
        return catalog_runtime_alias(state.get('loaded_model'), models)

    def _process(self, pid):
        if type(pid) is not int or pid <= 0: _unknown('managed PID missing')
        process = self._os.Process(pid)
        with process.oneshot():
            if not process.is_running(): _unknown('managed process not running')
            executable, argv, created = process.exe(), process.cmdline(), process.create_time()
        if not argv or not _executable_matches_argv0(executable, argv[0]):
            _unknown('process executable/argv mismatch')
        launch_arguments(argv[1:], vocabulary=launch_vocabulary_for_node(self.node))  # reject unsupported/credential argv
        return {'pid':pid, 'created':created, 'executable':executable, 'argv':argv[1:]}

    def sample(self):
        try:
            state = identity.bounded(self._state())
            if not _fresh(state.get('observed_at'), self.now()): _unknown('stale REINS state')
            record = state.get('managed_launch_record')
            process = self._process(state.get('pid'))
            if record is not None:
                if not isinstance(record,dict) or record.get('owner') != 'REINS': _unknown('REINS launch ownership record malformed')
                for key in ('pid','created','executable','argv'):
                    if identity.canonical(record.get(key)) != identity.canonical(process[key]):
                        _unknown('managed launch record does not match OS process')
                basis = 'reins-managed-launch-record-and-live-os-identity-v1'
            else:
                if (type(self._state) is not ReinsStateReader or state.get('owner') != 'REINS' or state.get('backend_control') is not True or
                        state.get('ownership_basis') != 'reins-managed-pid-and-live-os-identity-v1'):
                    _unknown('REINS managed ownership evidence missing')
                basis = state['ownership_basis']
            props = self._runtime.sample()
            argv = process['argv']
            vocabulary = launch_vocabulary_for_node(self.node)
            args = launch_arguments(argv, vocabulary=vocabulary)
            port = int(args['--port'])
            listeners = [connection for connection in self._os.net_connections(kind='tcp')
                         if connection.status == 'LISTEN' and connection.laddr.port == port]
            # Unattributed or multiple owners fail closed, including router frontends.
            if not listeners or {c.pid for c in listeners} != {process['pid']}:
                _unknown('resident listener not exclusively owned by managed PID')
            hardware = identity.bounded(self._hardware())
            if (not _fresh(hardware.get('observed_at'), self.now(), 3600) or
                    not same_host_boot(hardware.get('host_boot_time'), self._os.boot_time()) or
                    not identity.text(hardware.get('reference')) or
                    hardware.get('method') not in ('operator_verified_manifest','authenticated_node_telemetry')):
                _unknown('fresh host-bound hardware evidence required')
            generation = props.get('default_generation_settings')
            if not isinstance(generation,dict): _unknown('runtime generation properties missing')
            context = generation.get('n_ctx')
            template = props.get('chat_template')
            if not identity.text(template,32768) or type(context) is not int or context <= 0:
                _unknown('runtime context/template missing')
            if not alias_matches_identity(args['--alias'], props.get('model_alias'), vocabulary=vocabulary):
                _unknown('resident alias not proven by runtime properties')
            # Full bounded observed settings, not selected favorable fields.
            parameters = {'argv':argv, 'runtime':generation}
            loaded_alias = self._resolved_loaded_alias(state)
            # Residency is alias-to-alias via authoritative catalog map — never
            # cross-namespace equality of catalog ID vs --alias, and never bool(loaded_model).
            # Desktop Unsloth may pass comma-separated --alias; membership vs catalog alias.
            resident = loaded_alias is not None and alias_matches_identity(
                args['--alias'], loaded_alias, vocabulary=vocabulary)
            result = {'node':self.node, 'observed_at':state['observed_at'], 'engine_pid':process['pid'],
                      'engine_started_at':datetime.fromtimestamp(process['created'], timezone.utc).isoformat(),
                      'owner':'REINS', 'ownership_verified':True, 'ownership_basis':basis, 'listener_pid':process['pid'],
                      'executable':process['executable'], 'argv':argv, 'inference_origin':self._runtime.origin,
                      'model_alias':props['model_alias'], 'context_tokens':context, 'parameters':parameters,
                      'chat_template_sha256':hashlib.sha256(template.encode('utf-8')).hexdigest(),
                      'backend':hardware.get('backend'), 'device':hardware.get('device'),
                      'host_ram_bytes':self._os.virtual_memory().total, 'vram_bytes':hardware.get('vram_bytes'),
                      'healthy':state.get('engine_healthy') is True, 'resident':resident,
                      'busy':state.get('busy'), 'reserved':state.get('reserved'), 'operator_stop':state.get('operator_stop'),
                      'unmanaged_pids':state.get('unmanaged_pids'), 'protected_workloads':state.get('protected_workloads'),
                      'desired_intent':state.get('desired_intent'), 'process_sample':process,
                      'hardware_reference':hardware['reference'], 'hardware_method':hardware['method'],
                      'hardware_observed_at':hardware['observed_at']}
            if not self.same_process(result): _unknown('process changed while probing')
            return result
        except identity.IdentityError: raise
        except Exception:
            _unknown('REINS/OS evidence incomplete or unavailable')

    def same_process(self, sample):
        try:
            if identity.canonical(self._process(sample['engine_pid'])) != identity.canonical(sample['process_sample']): return False
            state = identity.bounded(self._state())
            if not _fresh(state.get('observed_at'), self.now()): return False
            if state.get('managed_launch_record') is not None:
                if identity.canonical(state['managed_launch_record']) != identity.canonical({'owner':'REINS',**sample['process_sample']}): return False
            elif (type(self._state) is not ReinsStateReader or state.get('pid') != sample['engine_pid'] or
                  state.get('backend_control') is not True or state.get('ownership_basis') != sample.get('ownership_basis')):
                return False
            loaded_alias = self._resolved_loaded_alias(state)
            if (state.get('engine_healthy') is not True or loaded_alias is None or
                    loaded_alias != sample['model_alias']): return False
            return all(identity.canonical(state.get(k)) == identity.canonical(sample.get(k)) for k in
                       ('busy','reserved','operator_stop','unmanaged_pids','protected_workloads','desired_intent'))
        except Exception: return False
