# AI NATION · Collective R2 — live frontend (WORK candidate)

**Mode:** APPLICATION · **Host:** X1 · **Live Aero deployment authority:** none · Claude, 2026-11-28

> **Canonical copy:** this README is the accepted document, unchanged. `screens/live/*.jpg` (physical
> capture evidence) and `Launch Collective R2.cmd` (X1 convenience launcher) are not committed here; both
> remain in the WORK package, as `../docs/PROVENANCE.md` records. From this module, launch with
> `node serve.js --port 8830 --backends 8828`.

## Launch

1. The backends must already be running: R2.1 on 127.0.0.1:8826 (`COLLECTIVE-R2-BACKEND\src\agent-link`) and/or R3 on 127.0.0.1:8827 (`COLLECTIVE-R3-DEMO\src\agent-link`). This frontend never starts, stops or restarts them.
2. If 127.0.0.1:8830 is already listening (`Get-NetTCPConnection -LocalPort 8830 -State Listen`), just open **http://127.0.0.1:8830/**. Do not start a second copy.
3. Otherwise start it **detached**, as in Grok's operator handover (`HANDOFFS\COLLECTIVE-R2-OPERATOR-HANDOVER-20261128.md`):

```powershell
Start-Process -FilePath "<local-path>\Program Files\nodejs\node.exe" `
  -ArgumentList "serve.js" `
  -WorkingDirectory "<local-path>\COLLECTIVE-R2-FRONTEND" `
  -WindowStyle Hidden
```

`Launch Collective R2.cmd` does exactly this: it checks for a listener on 8830 first, then runs `Start-Process` hidden without `--open`, then opens the URL. The frontend outlives the launch window.

**Stop** with `taskkill /PID <pid>`, without `/F` first, after confirming the PID owns 8830 and its working directory is this folder.

`serve.js` passes requests through unchanged, by path only, to two allowlisted loopback backends:
- `/b/8826/api/link/*` → 127.0.0.1:8826 (R2.1);
- `/b/8827/api/link/*` → 127.0.0.1:8827 (R3);
- `/api/link/*` → 8826, the legacy path.

It never binds 8820–8827, and it has no store, no scheduler and no CORS.

## Backend selector and R3 per-agent context (2026-11-28)

**Selector.** **R2.1 · 8826 | R3 · 8827** sits in the top bar, and the choice is remembered (`?be=`).
- Each backend has its own client, which can only address its own `/b/<port>` path.
- Switching clears every room, approval, artifact and activity record from the screen, and discards late answers from the previous backend.
- Every action checks that the room or approval belongs to the selected backend before sending anything.
- The smoke test confirms that after a switch every request goes to `/b/8827` only.

**Context policy.** The policy is shown in the LIVE badge and in each room.
- **Per-agent (R3).** Each crew card shows the speaker's own window (`32K own ctx`) and reply reserve. These come from the room's `context` report: window, source, reply reserve and prompt budget.
- **Shared (R2.1, which reports none).** Cards show `4K shared · own 32K`.
- The "room window = smallest participant" restriction is shown only under the shared policy. Per-agent diagnostics say that the smallest participant no longer limits the others.
- Each message shows the context its turn was built for (`32K own ctx`).

**Doctrine fit.** The creation sheet uses each speaker's **effective** window: its own window per-agent, the room minimum when shared. On R3, Atlas keeps 8K beside a 4K peer, so Full fits for Atlas; on R2.1 the same crew is refused.

**Artifact paging.** `artifact-read-continued` events (agent, artifact, offset, step) are listed in Diagnostics.

**Autonomous objective prefill.** "New autonomous run…" fills the objective from the room's existing one: the live run's objective, then `collab-start`, then the first operator TASK. The previous coordinator is preselected. Nothing is sent until **Start run**.

**Deliverables.** A run that published its own deliverable and later received an operator-assisted version shows both: "The run published deliverable.md (#16); a later deliverable.md (#21) was produced with operator assistance". It no longer says the run ended without one.

## R4 — Liberation (8828): assignments and assembly style (2026-11-28)

The selector now lists **R2.1 · 8826**, **R3 · 8827** and **R4 — Liberation · 8828**. Each backend keeps its own rooms, approvals and actions; every request goes to `/b/<port>/api/link` for the backend that owns the displayed room. `serve.js` allowlists 8826, 8827 and 8828 and still never binds 8820–8828.

**Creating an R4 project** (New room → Autonomous):
- pick the coordinator;
- choose **I assign responsibilities** and write one task per worker (8–600 characters; blank workers are left to the coordinator), or choose **Coordinator decides**;
- choose the assembly style: **Creative**, **Summary** or **Verbatim**, with optional instructions (≤300 characters);
- **Create room and start run** is the authorization. Nothing is sent before it, and no JSON is written by hand.

The frontend sends the documented body `{mode:'auto', coordinator, objective, assignments:[{agent, task}], assembly}` and confirms the backend's echo of the assignments and style. A room's **Run again** form is prefilled with the previous objective, coordinator and plan, and still needs Start run.

The capabilities endpoint does not distinguish R4 from R2.1/R3, and the older backends would silently ignore `assignments`. The plan fields are therefore offered only on 8828; on 8826/8827 the sheet notes that assignments are available on R4.

**R4 workspace** (Outcome tab, plan panel): each assignment with its task, its state (CONTRIBUTED with file chips, WORKING, OUTSTANDING, NOT RECEIVED), bounded retries and any pending approval; then the coordinator's assembly row (ASSEMBLED #n, ASSEMBLING, waiting, or NO DELIVERABLE). The room header shows the assembly style. Worker sections sent to the operator count as contributions. Only the coordinator's own message or an explicit ARTIFACT counts as the deliverable. Run ended, deliverable published and task success remain separate lines, and task success is never ticked automatically. Approvals stay manual (`grantWrites:false`).

Checked against the recorded demonstration room *Project: The Long Silence* (`cnv_mx13yf24ff91fab4`): 5 assignments, 5 of 5 contributed (msi contributed `myth-factions.md` and is also waiting on approval `apr_mx1403tp5fd03d2c`), Vale ASSEMBLED `deliverable.md` at #15, creative style, published by the run.

## What the operator gets

The accepted Collective R2 design (`COLLECTIVE-R2-DESIGN`) is kept as the visual reference. It is unchanged; here it runs on the real backend only.

| Requirement | Where it comes from |
|---|---|
| Fleet readiness and identities | `GET /agents`, `GET /fleet`, which probes each engine every 20 s |
| Active Ascension profile and context | `activeProfile`, `contextLimit`, `maxTokens` from `/agents` and `/fleet` (Vale: DISCOVERED chip) |
| Room creation, participants, operation, Doctrine | `POST /conversations {topic, participants, mode?, handbook}`; then `POST /collaborate` for collaborative or autonomous rooms, or `POST /messages` for the objective in a manual room |
| Available controls | `GET /capabilities` (modes, autonomy, doctrine profiles) plus the live `GET /collaborate` status |
| Messages, delegation and activity | `GET /conversations/:id`; `GET /activity` turn records, which link each message to its model profile, doctrine and malformed flag |
| Run controls | pause and resume (autonomous only) and stop, shown only while a run is live; manual turns per agent; cancel turn |
| Artifacts and downloads | room `artifacts[]`; `GET /artifacts/:id` bytes (preview plus download) |
| Pending approvals | `GET /approvals` across all rooms, showing the exact `tool`, `args`, `argsHash`, workspace and reason. Approve or deny needs a second explicit click, and `grantWrites` is always false |

### How states are kept honest

Every label is derived from structured fields, never from message wording.

**Run and project are separate lines.** The run line comes from `collaboration.status`, falling back after a restart to `autoCollab.status`/`closedAt` and the `collab-end` activity. The project line follows the deliverable contract: an agent message to `operator` that carries artifacts.

**The project line distinguishes these cases:**
- deliverable produced by the run;
- **deliverable produced with operator assistance:** published after the run ended, or after operator TASKs posted mid-run;
- incomplete: the run ended with none, with the backend's own skip or refusal reason;
- failed;
- awaiting approval;
- operator assistance required.

**Message tags:**
- `via: "operator-approved"` and `…:tools` → Execution result.
- `…:raw` → Malformed reply.
- `APPROVAL_REQUEST` → Requested action.
- `TASK` → Delegation, or "Your request" when it comes from the operator.

**Doctrine fit.** The creation sheet runs the backend's own `promptBudget()` formula per speaker. It uses this backend's measured costs: Compact about 770 characters, Full about 3,000–3,250 characters, and a first turn about 3.5 k. Full is shown as **REFUSED** where it cannot fit, with Compact recommended, and creation stays blocked until the operator explicitly confirms. Example: Atlas's 2,048-token reserve in a 4K room leaves 5,760 characters; the backend refused exactly this case at 6,701.

**Limited profiles.** Vale Rapid is flagged "LIMITED: NO TOOLS", because its tool calls come back as text that the backend does not execute. Other catalog rows are labelled "declared, not physically verified". These notes come from the backend handoff (labelled as such), because the API does not expose the catalog rows.

If the backend stops answering, every view switches to "backend not answering". Nothing stale is shown as live.

## Physical demonstration — 2026-11-28, real backend pid 30092

Run in the Claude desktop app's built-in browser on X1. Screenshots are in `screens\live\`; they are 800-px captures downscaled by the browser tool.

1. **All six intelligences ready:** Atlas (Inkling 2 Mini), Vale (Vale Classic, discovered), Wren, Scholar, Forge, Scout — `01`, `11`.
2. **Existing demonstration project** `cnv_mx0v9ai888aae494`: "Run ended · done" and "Deliverable produced with operator assistance — the run itself ended without one" — `09`.
3. **Real artifact:** `deliverable.md` (`art_e11c2b1cb753`, 1,659 B). The preview matches the backend's bytes exactly — `10`.
4. **New room created** `cnv_mx0wytg931c63b04`: Forge and Scout, Standard, Doctrine stored as `compact`, objective posted to Forge — `03`, `05`. The live Full-on-4K refusal warning is in `04`.
5. **One real turn:** Forge ran on MSI and made a structured `fs.write` call. The backend returned **HTTP 202 awaiting-approval** — `06`, `07`.
6. **Real pending approval** `apr_mx0wz1i237949df3`, showing its exact path, content, workspace and argsHash. **It was left undecided** — `08`. A pending `python.run` approval from Freebuff's concurrent R2.1 run also showed in "Needs you" (`02`). It was not touched, and neither was that room.

## R2.1 behaviour check (2026-11-28, same backend, contract unchanged)

- **Deliverable published by the run.** The published message or artifact is matched against the run's own `deliverables` record: message ids in the live state, artifact ids in `collab-end` after a restart. `cnv_mx0wl6u4b331871c` shows "Run ended · done" and "Deliverable published by the run: deliverable.md" — `screens\live\12`.
- **Run ended without a deliverable.** The backend's note is shown verbatim, for example "the coordinator produced no deliverable artifact". The project is Incomplete and the operator line says assistance is required. `cnv_mx0w9ojw12dfe7ff` — `13`.
- **Operator-assisted** now means the file is not in the run's own record and arrived after the run ended, or after operator TASKs beyond the run's objective message.
- **Task success** is its own line, never inferred: the backend does not judge it, so the operator reads the deliverable against the objective.
- **Vale Classic** reports `maxTokens 2048`, `outputSource "profile"`. The Doctrine fit check uses the value live.
- **A finished run's leftover queue** is no longer shown as "Scheduled" work.

## Files

- `index.html`, `css/collective.css` (the design stylesheet plus live states), `js/live-client.js` (the documented endpoints only), `js/workspace-live.js`.
- `serve.js`, `Launch Collective R2.cmd`.
- `assets/`: byte copies of the R4 art; see `PROVENANCE.md`.
- `tools/smoke.py`: focused browser smoke test, 15 checks. It ran in Claude's workspace against a **sandbox copy** of the backend (its code plus a read-only snapshot of its store, with no reachable models).
- `scratch/backend-snapshot-readonly.tar`: that snapshot, kept for reproducing the smoke test. It is not used by the product.

The product has no mock, fixture or demo path.
