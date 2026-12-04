# RE Lab Ghidra R1 — Instruments R1.2 convergence, WORK only

This candidate extends Instruments R1.2 commit
`0eebf2398ea9f23492b0b7fe112e6dceeb6249b9` with accepted Ghidra R0
`67913ee1fef6132470c4ab9ec4b2b6c6cbcc40e5`. Independent convergence acceptance
and separate deployment authorization are required. SOURCE and LIVE were not
modified. `README-R0.md` preserves the original R0 documentation byte for byte
as historical provenance; this document supersedes its integration/status text.

## Application contract

The operator selects a binary in the current case's Cleanroom and chooses
**Analyze with Ghidra**. This opens a review panel inside Field Station's
Research Tools area, retaining case navigation and the persistent Scrappy dock.
The transfer and native job begin only after the approval checkbox and Start.
The same view is reachable from Hardware Workbench, which also exposes Cleanroom.

Cleanroom's `ghidraSelection()` copies only the explicitly selected available
bytes and verifies their recorded length and measured SHA-256. It requires the
session's case to match the current case and a current target. JSON objects and
arrays, metadata-only artifacts, changed bytes and inputs over 8 MiB are refused.
The existing small-byte persistence and large-byte current-tab storage remain
unchanged. Rehydrated sessions must be explicitly associated with the case again;
absent bytes require re-selection. There is no metadata-to-binary reconstruction.

The server remeasures the bytes and preserves the original Cleanroom session ID,
artifact ID, full source name, source type, import timestamp, acquisition text,
SHA-256, byte length, case and target. Acquisition text is classified as
`OPERATOR_REPORTED_ACQUISITION`, not independently proven physical evidence.
Repeated exact transfers reuse their registration. Job cache keys additionally
bind the engine/runtime/trusted script and loader configuration.

`adapters/re_lab_ghidra.py` is registered additively in `server.py`. This is the
actual same-origin router used in the convergence proof, not the standalone R0
server. Every result read, query, start or note rechecks the current server-owned
case/target context through the accepted bounded Labs transport: fixed GET
`http://127.0.0.1:8811/investigations/{case}/context`. Redirects and proxies are
disabled by that transport. No case database mutation occurs here.

GET routes under `/api/ghidra`: status, list, job, original, export, function.
POST routes: handoff, start, cancel, query, investigation, notes. There is no
generic proxy, browser-supplied path, shell, script, direct fixture, model client,
or native process-control route. POSTs require the matching Origin, JSON content
type and `X-Ghidra-Work: 1`; bodies and fields are bounded and schemas closed.
Model-facing capabilities remain only the eight read-only broker operations.

The router is unavailable by default. A trusted local process may opt in using
`GHIDRA_WORK_CONFIG`, the path to a JSON object with exactly:

```json
{"root":"<local-path>/path/to/work/analysis","runtime_pin":"<local-path>/path/to/work/runtime-pin.json","cases":["CASE-ID"]}
```

The root must be a WORK path with a `GHIDRA_WORK_ONLY` marker. The pin names the
dedicated local Ghidra and JDK and both full-tree hashes. The case registry is
bounded to 32 and does not grant access to any unrelated case. This config is an
operator/server setting, never accepted from browser or model. Invalid config
reports unavailable, with no mock fallback. This candidate does not install a
production config or launch the production application.

## Ghidra-assisted mode and model contract

**Review Ghidra-assisted question** explicitly selects `GHIDRA_ASSISTED_OPERATOR`.
The operator selects a genuine analyzed function, retrieves its decompilation,
reviews the exact bounded question and then clicks Ask Scrappy. The existing
case ask path receives that reviewed text under its unchanged 2,048 UTF-8-byte
question cap. It is still the existing tools-disabled/general case route. No
native provider tool loop is enabled. Synthetic analysis cannot submit inference.

Read-only metadata from the resident X1 server on 2026-10-20 identifies alias
`x1-local`, Qwen3-8B-Q4_K_M, a 4,096-token context, one slot, llama.cpp
`b11160-70c4e1582`. Its served template includes tools, JSON tool_call and
tool_response branches. This demonstrates format support, not reliable model
selection. Real Qwen behavior remains **PENDING**, requiring separately
authorized bounded inference and actual template/token accounting. No model was
started, switched, reconfigured or asked to infer under this GO.

The retained broker offers exactly `ghidra.list_functions`, `search_symbols`,
`search_strings`, `decompile_function`, `get_references`, `get_callers`,
`get_callees`, and `get_program_info`. Every call carries the exact selected case,
artifact, job, program and SHA-256; R1 adds current-target authorization and
source provenance to results. The model cannot start analysis, change artifacts,
save notes, approve evidence or obtain authority from decompiled strings.

`Integration.simulate()` is an injected-selector test seam, with target checks
before every broker use. It calls no provider. The accepted limit is three tool
queries plus one final answer opportunity, no malformed-call retry, validated
citations, and a 12,000-byte serialized context including schemas. Results are
at most 4,096 bytes (2,400 in the simulated loop), 50 rows/page; full functions
remain outside the prompt up to 1 MiB. These byte caps are not a guarantee that
a future provider request fits this model's 4,096-token window.

## Evidence and lifecycle

Original bytes are SOURCE_ARTIFACT; native output is DERIVED_ANALYSIS. An AI
explanation is an unverified interpretation. Saved commentary or hypotheses stay
OPERATOR_NOTE_UNVERIFIED, with exact analysis and Cleanroom provenance. Separate
review/save actions create a local BadgerBook entry; Case Fabric remains
NOT_ADMITTED, with no automatic approval, confirmed finding or USED receipt.
Case/target/visit changes invalidate pending UI work. A late upload can leave an
artifact registered only to its original case but cannot launch a job or restore
the old view. Manual artifact changes clear the prior selection and approval.

The accepted headless engine, fixed Java export script and resource manager are
unchanged. Ghidra 12.1.4 and Temurin 21.0.12.1+1 are pinned in their dedicated
folders. Import and selected-function decompilation revalidate runtime trees.
Original bytes are never executed. Each native job has a private project, home,
AppData and temp directory; global PATH/JAVA_HOME are unchanged.

Windows limits: 3 GiB aggregate job memory, 1 GiB Java heap, two CPU affinity,
20% CPU hard rate, eight processes, 120 seconds CPU and native wall time,
90-second Ghidra analysis and 25-second decompiler limit. There is one native
operation per Lab. Input/index/function bounds and result integrity checks remain
as documented in README-R0. Cancellation kills and verifies descendants; reopened
unfinished records are INTERRUPTED. Unsupported architecture and failed imports
produce failures without invented results. The 256 MiB disk limit is monitored,
not a hard filesystem quota. Runtime hashing precedes the native timer and may
delay cancellation. Synchronous decompilation relies on its timeout.

This remains a same-user WORK service, not an OS sandbox or multiuser security
boundary. There is no local-process authentication or OS network deny policy.
Only Windows was executed. Supported addresses are flat 8–16 digit hexadecimal;
static analysis may omit indirect calls and undefined strings. Files and native
projects remain available for review; worker processes are cleaned up.

## Verification and reproduction

Run from `control-center` with the existing Python 3.12, Node and local Chromium;
no downloads are needed. The output package contains exact commands/results.

```powershell
python -X utf8 -B -m re_lab_ghidra.convergence_proof --pin <local-path>/path/to/runtime-pin.json --root <local-path>/path/to/work/fresh-convergence --out <local-path>/path/to/evidence
python -X utf8 -B -m re_lab_ghidra.native_boundary_proof --pin <local-path>/path/to/runtime-pin.json --root <local-path>/path/to/work/completed-convergence --out <local-path>/path/to/native-evidence
```

The convergence proof uses the merged case UI and real new FastAPI router, actual
Cleanroom upload and genuine Ghidra results. Only case transport is synthetic;
the intercepted case ask explicitly fails without a fabricated answer. It checks
removed bytes, late upload and late query A→B→A races, original identity, native
project creation, cache reuse, review, unverified BadgerBook and cleanup.

The R0 engine, 53 backend and five frontend tests remain. R0 browser component
proofs use a test-only mount wrapper selecting their original standalone API
contract; only the container selector changes to the integrated panel. This
wrapper is absent from application code. The real R0 browser proof now refuses
the intercepted case ask instead of inventing a completion. These component
regressions supplement, and do not substitute for, the genuine convergence proof.
Native boundary proof uses the known fixture and its 32-byte truncated prefix,
an invalid architecture ID, observed Java cancellation and a test-only 0.3-second
timeout. No arbitrary private or production binary is analyzed.
