"""Bounded, atomic, single-process evidence store; no inference or network calls.

One writer instance per Control Center process. Deployment must keep the current
single-process server; sharing this file between server processes is unsupported.
GET readers never repair, prune, initialize, or write the store.
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import threading
import uuid
from pathlib import Path

from adapters.evidence_contracts import PERFORMANCE_SCHEMA, epoch, identifier, number, utc_now

MAX_RECORDS = 256
MAX_PER_IDENTITY = 32
MAX_AGE_S = 30 * 86400
MAX_RECORD_BYTES = 8192
MAX_FILE_BYTES = 3 * 1024 * 1024
IDENTITY_KEYS = {"model_alias", "model_path", "model_sha256", "family", "parameters", "quantization",
                 "runtime", "runtime_build", "accelerator", "config_fingerprint", "topology_fingerprint"}
METRIC_KEYS = {"prompt_tokens", "generated_tokens", "prefill_tokens_s", "decode_tokens_s", "ttft_ms", "elapsed_ms"}
ALLOWED_SOURCES = {"ask.query_worker_stream", "ask.query_worker", "model_lab.query_worker_stream"}
ALLOWED_KINDS = {"stream", "fallback", "failed_attempt", "unary"}
RECORD_KEYS = {"schema_version", "source_id", "node_id", "execution_scope", "timestamp", "identity",
               "metrics", "outcome", "provenance", "source", "measurement_kind", "context_tokens",
               "input_chars", "stream_completed", "comparable", "identity_gaps", "identity_provenance", "metric_provenance"}


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def identity_provenance(identity):
    """Single producer/validator vocabulary; labels do not establish identity.

    Configured alias/backend are assertions, reported dimensions require an
    independently established source, and fingerprints describe derivation.
    """
    return {key: ("unknown" if identity[key] is None else
                  "configured" if key in {"model_alias", "runtime"} else
                  "derived_request_settings_subset" if key == "config_fingerprint" else
                  "derived_topology" if key == "topology_fingerprint" else "reported")
            for key in IDENTITY_KEYS}


def validate(record, now=None):
    if not isinstance(record, dict) or set(record) != RECORD_KEYS:
        raise ValueError("record fields")
    if record["schema_version"] != PERFORMANCE_SCHEMA:
        raise ValueError("schema")
    identifier(record["source_id"])
    identifier(record["node_id"])
    stamp = epoch(record["timestamp"])
    if stamp is None or stamp > (epoch(now or utc_now())):
        raise ValueError("timestamp")
    if record["execution_scope"] not in {"node", "distributed_topology"}:
        raise ValueError("execution scope")
    if record["outcome"] not in {"success", "failed", "partial"}:
        raise ValueError("outcome")
    if record["source"] not in ALLOWED_SOURCES or record["provenance"] != "measured_request_reported_provider_metrics":
        raise ValueError("untrusted source")
    if record["measurement_kind"] not in ALLOWED_KINDS:
        raise ValueError("measurement kind")
    identity = record["identity"]
    if not isinstance(identity, dict) or set(identity) != IDENTITY_KEYS:
        raise ValueError("identity fields")
    for v in identity.values():
        if v is not None and (not isinstance(v, str) or not 1 <= len(v) <= 1024):
            raise ValueError("identity value")
    for key in ("model_sha256", "config_fingerprint", "topology_fingerprint"):
        v = identity[key]
        if v is not None and (len(v) != 64 or any(c not in "0123456789abcdef" for c in v)):
            raise ValueError("identity digest")
    if not isinstance(record["metrics"], dict) or set(record["metrics"]) != METRIC_KEYS:
        raise ValueError("metric fields")
    expected_identity_provenance = identity_provenance(identity)
    if record["identity_provenance"] != expected_identity_provenance:
        raise ValueError("identity provenance")
    if record["metric_provenance"] != metric_provenance(record["metrics"]):
        raise ValueError("metric provenance")
    for key, v in record["metrics"].items():
        if v is not None and not number(v, integer=key in {"prompt_tokens", "generated_tokens"}):
            raise ValueError("invalid metric")
    for key in ("context_tokens", "input_chars"):
        if record[key] is not None and not number(record[key], integer=True):
            raise ValueError("invalid request characteristic")
    if type(record["stream_completed"]) is not bool or type(record["comparable"]) is not bool:
        raise ValueError("invalid flag")
    required = {"model_sha256", "runtime_build", "accelerator", "config_fingerprint"}
    if record["execution_scope"] == "distributed_topology":
        required.add("topology_fingerprint")
    gaps = sorted(k for k in required if not identity[k])
    if record["identity_gaps"] != gaps or record["comparable"] != (not gaps):
        raise ValueError("identity certainty")
    if len(canonical(record).encode()) > MAX_RECORD_BYTES:
        raise ValueError("oversize record")
    return copy.deepcopy(record)


def metric_provenance(metrics):
    return {k: "unknown" if v is None else
            "coordinator_measured" if k in {"ttft_ms", "elapsed_ms"} else "provider_reported"
            for k, v in metrics.items()}


def group_key(record):
    # Retention identity, NOT permission to compare partial identities.
    return canonical([record["node_id"], record["execution_scope"], record["identity"],
                      record["measurement_kind"], record["context_tokens"]])


def retained(records, now=None):
    cutoff = epoch(now or utc_now()) - MAX_AGE_S
    counts, out = {}, []
    for r in sorted(records, key=lambda x: (epoch(x["timestamp"]), x["source_id"]), reverse=True):
        if epoch(r["timestamp"]) < cutoff:
            continue
        key = group_key(r)
        if counts.get(key, 0) >= MAX_PER_IDENTITY:
            continue
        counts[key] = counts.get(key, 0) + 1
        out.append(r)
        if len(out) == MAX_RECORDS:
            break
    return out


class Store:
    def __init__(self, path):
        self.path = Path(path)
        self.lock = threading.Lock()

    def _read(self):
        try:
            with self.path.open("rb") as f:
                data = f.read(MAX_FILE_BYTES + 1)
        except FileNotFoundError:
            return []
        if len(data) > MAX_FILE_BYTES:
            raise ValueError("oversize store")
        body = json.loads(data)
        if set(body) != {"schema_version", "records"} or body["schema_version"] != "PerformanceStoreV1":
            raise ValueError("store schema")
        if not isinstance(body["records"], list) or len(body["records"]) > MAX_RECORDS:
            raise ValueError("store record bound")
        records = [validate(r) for r in body["records"]]
        if len({r["source_id"] for r in records}) != len(records):
            raise ValueError("duplicate stored ID")
        return records

    def snapshot(self):
        try:
            return {"status": "available" if self.path.exists() else "not_observed",
                    "records": copy.deepcopy(retained(self._read()))}
        except (OSError, ValueError, TypeError, KeyError, OverflowError, RecursionError):
            return {"status": "unavailable_or_invalid", "records": []}

    def append(self, record):
        record = validate(record)
        with self.lock:
            records = self._read()  # corrupt stores are preserved, never overwritten
            for existing in records:
                if existing["source_id"] == record["source_id"]:
                    if existing != record:
                        raise ValueError("conflicting duplicate")
                    return False
            records = retained([record, *records])
            data = canonical({"schema_version": "PerformanceStoreV1", "records": records}).encode()
            if len(data) > MAX_FILE_BYTES:
                raise ValueError("store size bound")
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temp = self.path.with_name(self.path.name + "." + uuid.uuid4().hex + ".tmp")
            try:
                with temp.open("xb") as f:
                    f.write(data)
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(temp, self.path)
            finally:
                temp.unlink(missing_ok=True)
            return True


def make_record(worker, metrics, report, request_config, *, source_id, input_chars,
                timestamp=None, identity_facts=None, source="ask.query_worker_stream"):
    """Identity comes from the server-selected worker, never an API caller.

    Alias is configuration, not loaded-model proof. Optional identity_facts may
    supply independently established dimensions only; catalog assertions are not
    accepted here. Provider timings remain reported measurements.
    """
    if source not in ALLOWED_SOURCES:
        raise ValueError("untrusted source")
    identity = dict.fromkeys(IDENTITY_KEYS)
    identity.update(model_alias=worker.get("model"), runtime=worker.get("backend"))
    facts = identity_facts if isinstance(identity_facts, dict) else {}
    for key in ("model_sha256", "runtime_build", "accelerator", "topology_fingerprint",
                "model_path", "family", "parameters", "quantization"):
        value = facts.get(key)
        if value is None:
            continue
        if not isinstance(value, str) or not 1 <= len(value) <= 1024:
            raise ValueError("identity value")
        identity[key] = value
    safe_config = {k: request_config[k] for k in ("max_tokens", "temperature", "top_p", "seed") if k in request_config}
    if any(not number(v) for v in safe_config.values()):
        raise ValueError("unsupported request setting")
    identity["config_fingerprint"] = hashlib.sha256(canonical(safe_config).encode()).hexdigest()
    scope = "distributed_topology" if worker.get("id") == "SUPERBRAIN" else "node"
    required = {"model_sha256", "runtime_build", "accelerator", "config_fingerprint"}
    if scope == "distributed_topology":
        required.add("topology_fingerprint")
    gaps = sorted(k for k in required if not identity[k])
    timings = metrics.get("timings") or {}
    if not isinstance(timings, dict):
        raise ValueError("provider timings")
    completed = metrics.get("stream_completed") is True
    fallback = metrics.get("fallback_used") is True
    unary = metrics.get("unary") is True or source == "ask.query_worker"
    # An incomplete stream is partial even if normalization found an answer.
    if unary:
        outcome = "success" if report.get("ok") is True else "failed"
        kind = "unary"
        completed_flag = False
        elapsed = metrics.get("total_latency_ms")
        if elapsed is None:
            elapsed = report.get("latency_ms")
        ttft = None
    else:
        outcome = ("success" if report.get("ok") is True and (completed or fallback) else
                   "partial" if metrics.get("streamed_chunk_count", 0) else "failed")
        kind = "fallback" if fallback else "stream" if completed else "failed_attempt"
        completed_flag = completed
        elapsed = metrics.get("total_latency_ms")
        ttft = metrics.get("ttft_ms") if not fallback else None
    result = {"schema_version": PERFORMANCE_SCHEMA, "source_id": source_id,
              "node_id": worker["id"], "execution_scope": scope, "timestamp": timestamp or utc_now(),
              "identity": identity, "metrics": {
                  "prompt_tokens": metrics.get("prompt_tokens"), "generated_tokens": metrics.get("final_output_tokens"),
                  "prefill_tokens_s": timings.get("prompt_per_second"), "decode_tokens_s": timings.get("predicted_per_second"),
                  "ttft_ms": ttft, "elapsed_ms": elapsed},
              "outcome": outcome, "provenance": "measured_request_reported_provider_metrics",
              "source": source, "measurement_kind": kind,
              "context_tokens": None, "input_chars": input_chars, "stream_completed": completed_flag,
              "comparable": not gaps, "identity_gaps": gaps}
    result["identity_provenance"] = identity_provenance(identity)
    result["metric_provenance"] = metric_provenance(result["metrics"])
    return validate(result)
