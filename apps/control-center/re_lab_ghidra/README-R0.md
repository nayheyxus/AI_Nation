# RE Lab Ghidra R0 — WORK prototype

This module adds a pinned official Ghidra Headless Analyzer, a typed read-only
broker, and an Analysis Tools → Ghidra Field Station view. It is deliberately
absent from the production server's route registration. No installation,
deployment, service restart, provider call, or hardware operation occurs here.
Independent acceptance is required before any convergence or landing.

## Runtime and local operation

Run from `control-center` with the existing Python 3.12 interpreter. Runtime
code uses the standard library; tests also use already installed psutil,
Playwright, pytest and Node. Do not download dependencies as part of this GO.

The genuine proof used official Ghidra 12.1.4 and Temurin JDK 21.0.12.1+1 on X1.
Runtime locations and local tree hashes are explicit in `runtime-pin.json` in
the review evidence. The tree pin establishes local file identity; archive
publisher verification is separately recorded in the installer manifest.

```powershell
python -B -m re_lab_ghidra.pin_runtime --ghidra-home <local-path>\AI-Tools\ghidra\12.1.4 --java-home <local-path>\AI-Runtimes\ghidra-jdk\21.0.12.1+1 --out <local-path>\path\to\work\runtime-pin.json
python -B -m re_lab_ghidra.work_server --root <local-path>\path\to\work\ghidra-session --case SYNTHETIC-BENIGN-PROOF --runtime-pin <local-path>\path\to\work\runtime-pin.json
```

Use a fresh WORK root or an existing root with `GHIDRA_WORK_ONLY`. The service
binds `127.0.0.1:19341` by default and prints its standalone view URL. It has no
inference endpoint and no production case database. `--mock` accepts only the
known fixture and labels every result synthetic. Without either option the
runtime is visibly unavailable. Ctrl+C closes the local service and cancels
analysis workers. Existing completed records remain available for inspection.

The full Field Station entry and existing case submission callback are wired in
the accepted UI. Browser proofs supply synthetic case transport plus the actual
WORK Ghidra API. Production route wiring is intentionally not part of this
candidate. The standalone view can prepare a question but cannot submit one.

## Authority and evidence

An operator registers approved binary bytes and explicitly starts analysis.
Hardware descriptors are refused. Original bytes, SHA-256 and length are kept;
isolated input copies are checked again after analysis. No imported binary is
executed. ELF/PE recognition allows Ghidra's container loader; otherwise the
operator must provide `BinaryLoader`, a Ghidra language ID and image base.
Unsupported language/address spaces must be refused, never guessed.

Model-facing operations are exactly:

| Tool | Additional input |
| --- | --- |
| `ghidra.list_functions` | optional query, offset, limit |
| `ghidra.search_symbols` | optional query, offset, limit |
| `ghidra.search_strings` | optional query, offset, limit |
| `ghidra.decompile_function` | exact address, optional character offset |
| `ghidra.get_references` | exact known address, optional offset, limit |
| `ghidra.get_callers` | exact function address, optional offset, limit |
| `ghidra.get_callees` | exact function address, optional offset, limit |
| `ghidra.get_program_info` | none |

Every call carries exact case, artifact, job, program and original SHA-256 and
must match the trusted operator selection. Unknown fields are refused. There is
no model import, shell, filesystem-path, script, patch, hardware or note tool.
`schemas()` is the canonical closed JSON schema. Results carry the same identity,
runtime version and stored analysis SHA-256. The browser can inspect original
bytes, full structured analysis and full individual decompilations independently.

Source bytes are `SOURCE_ARTIFACT`; genuine output is `DERIVED_ANALYSIS`; mock
output is `SYNTHETIC_ANALYSIS`; simulated explanations are
`AI_INTERPRETATION_UNVERIFIED`. Notes require an operator name and review action,
remain `OPERATOR_NOTE_UNVERIFIED`, and retain `NOT_ADMITTED` Case Fabric status.
An additional click writes the existing local BadgerBook journal as an
operator note or hypothesis with exact source provenance and duplicate guard.
It does not create a confirmed finding or autoapprove imported material.

## Scrappy and context limits

The accepted pre-case request uses `tools:false`; configured general model tools
are disabled. Existing coordinator code uses a structured protocol and does not
establish reliable native function calling for the resident model. Neither
current resident model identity nor native Qwen compatibility was proven by
inference. Full Qwen agentic operation remains PENDING.

`simulated_investigation()` is an explicit injected-selector test seam: at most
three tool queries plus a final answer opportunity, no malformed-call retry,
exact citation validation, and a 12,000 UTF-8-byte context including system,
question, schemas, selected identity and accumulated tool results. It never
contacts REINS or any provider. This byte budget is not a measured tokenizer
limit; the actual model template/tokenizer must be measured during a separately
authorized operator test before native provider integration.

Broker responses are at most 4,096 UTF-8 bytes; simulator tool results at most
2,400 bytes. Pages contain at most 50 rows. Search ranks exact, prefix and
substring matches, then address. Large string fields are truthfully excerpted;
code offsets count Unicode characters. Full code is stored separately (1 MiB
per function), never inserted wholesale into the model context. A result that
cannot fit is refused. The operator-assisted question is reduced to a selected
function prefix and exact citation under the existing 2,048-byte question cap.
No backend question or authority limits are increased.

The integrated Ask button requires genuine output, current case visit, unchanged
selection and an explicit click. It hands only the reviewed bounded question to
the accepted case submission function. Case switching invalidates pending UI
responses. The proof clicks this button only against the synthetic case
transport: no real Qwen request was performed or authorized.

## Resource and recovery boundaries

Only one import worker or uncached decompilation runs at a time. Limits are:
8 MiB input, 32 artifacts and 32 jobs per WORK root, 32 MiB structured index,
100,000 functions/symbols/strings and 200,000 references (overflow fails).

Windows starts the trusted launcher suspended and attaches it to a Job Object
before execution: 3 GiB aggregate committed memory, two logical CPU affinity,
20% CPU hard rate, 120 seconds job CPU time, eight processes, kill on close.
Each native invocation has a 120-second wall timeout, Ghidra auto-analysis a
90-second timeout, and each selected decompilation a 25-second decompiler limit.
The Java heap is 1 GiB. Input, project, user home, AppData and temporary paths are
under that job. Global PATH/JAVA_HOME and services are not changed.

The 256 MiB disk budget is a periodic monitor, not a hard filesystem quota; short
overshoot is possible. Runtime tree hashing occurs before native launch and is
outside the native 120-second timer. Cancellation during hashing is observed
when control returns to the bounded launcher. Native descendants are killed and
verified inactive, parent handles are closed and log-file access is checked
before terminal completion. Import jobs expose cancellation; an in-progress
synchronous decompilation relies on its timeout and does not expose an
independent cancellation button. Reopened unfinished jobs become `INTERRUPTED`
with unconfirmed outcome, never fabricated success.

Cache keys bind case, artifact, original hash, engine/runtime/script fingerprint
and loader configuration. Stored results and function caches have integrity
checks; fresh decompilation refuses a changed runtime. Projects and review
evidence intentionally persist; temporary child processes do not.

This is a same-user, local prototype, not a hardened untrusted-binary sandbox or
multiuser service. Loopback Host/Origin checks prevent ordinary cross-origin
writes; there is no authentication against another local process. No OS network
deny policy or filesystem security boundary is claimed. Browser proofs block
external requests; the adapter contains no network/provider client. POSIX limit
code is supplied but was not exercised. Flat 8–16 digit addresses and established
direct calls are supported; indirect calls and undefined strings can be absent.

## Reproduction and future integration

```powershell
python -B -m re_lab_ghidra.proof --runtime-pin <local-path>\path\to\work\runtime-pin.json --work <local-path>\path\to\work\fresh-real-proof --out <local-path>\path\to\proof-output
$env:GHIDRA_TEST_TMP='<local-path>\path\to\work\test-temp'
python -B -m unittest discover -s tests -p test_ghidra_r0.py
```

`browser_proof.py` uses `GHIDRA_PROOF_ROOT` (fresh), `GHIDRA_PROOF_OUT`; mock
engine only. `real_browser_proof.py` uses the completed real proof root, output
directory and `GHIDRA_PROOF_PIN`; it reuses genuine analysis with synthetic case
requests. Existing browser fixtures and local Chromium are required.

Eventual Cleanroom integration must begin only from an accepted Instruments
revision. Transfer approved binary bytes, hash, byte length and originating case
through an explicit action; reject descriptors and metadata-only session
records. Preserve job/visit epochs, exact artifact selection, pending experiment
identity, operator review and BadgerBook approval controls. Add production API
registration, host authorization and a tested inference adapter only under a
later scoped GO. Do not merge an unaccepted Instruments review candidate.
