# AI Nation Labs — R0 final

Four capability workspaces — **MODEL FORGE**, **RE LAB**, **NATION SCOUT**, **WAR ROOM** — each backed by its own standalone module from the original laboratory (not included in this edition). The pages read the modules **only** through the Control Center's same-origin bridge (`control-center/adapters/labs_bridge.py`, `/api/labs/r0/...`).

- **Entry point:** the Equipment Bay toolbar's **Labs** link → `/future-modules/index.html`. Every Labs page has **‹ Equipment Bay** (`../index.html?shell=bay`). Classic (`static/index.html`, `app.js`) is untouched.
- **Data source (top bar, every page):** `SOURCE  MODULE API | FIXTURE`.
  - **MODULE API** is the default. The badge reads `MODULE API` beside the module's health chip.
  - **FIXTURE** is for demonstration and replay only, and only when chosen: the switch sets `?source=fixture` for that view (the choice travels with Labs navigation links; `?adapter=fixture` is an alias). The badge reads `PREVIEW DATA · FIXTURE`. Nothing else — no storage, no inference — selects the fixture. `labs-adapters.js` sets every module to `api`.
  - A MODULE API page that cannot read its module shows **MODULE API · NOT CONNECTED** with the state (`STOPPED`, `UNAVAILABLE`, `INCOMPATIBLE`, `NOT_INSTALLED`) and why, and **no data**. It never falls back to a fixture; it offers a link to open the page in FIXTURE mode explicitly.
- **Health words:** `READY`/`OK`, `DEGRADED`, `STARTING`, `STOPPED`, `NOT_INSTALLED`, `INCOMPATIBLE`, `UNAVAILABLE`. ONLINE / LIVE / HEALTHY / CONNECTED are never used as states.

## Transport

`labs-bridge.js` is the only file that makes requests. It builds relative URLs `'/api/labs/r0/' + <scout|forge|re-lab|war-room> + <path>`, with `credentials: 'same-origin'`, `redirect: 'error'`, JSON bodies on POST. There is no base-URL parameter and no host or port anywhere in the Labs sources (a unit test scans for them). A client-side allowlist mirrors the bridge route matrix; anything else is refused before `fetch`. The only query parameter sent is War Room `?branch=`. Write routes are the named actions below; everything else is GET.

| Bridge state | Page state |
|---|---|
| module answered as itself, 200 | READY |
| module answered as itself, 503 / degraded body | DEGRADED |
| `LABS_MODULE_ABSENT` (nothing on the fixed port) | STOPPED |
| `LABS_MODULE_UNREACHABLE` / `TIMEOUT` / `TOO_LARGE` / `REDIRECT_REFUSED`, CC unreachable | UNAVAILABLE |
| wrong module identity / unreadable shape / `LABS_UPSTREAM_BAD_RESPONSE` | INCOMPATIBLE |
| `/api/labs/r0` answers 404 without the Labs origin header | NOT_INSTALLED |

## Modules

| Module | Identity | MODULE API reads | Named actions |
|---|---|---|---|
| Nation Scout | 0.2.0 · 9b94bb2 · DURABLE | health, capabilities, investigations (+ evidence, graph, summary, report per investigation, newest 40) | NEW INVESTIGATION, START (QUEUED), CANCEL (QUEUED/RUNNING), OPEN REPORT. Provider modes come from the module (`PREPARED` / `REAL_ENABLED` / `FIXTURE` / `UNAVAILABLE`); ENABLE PROVIDER stays disabled (construction-time gating in R0). No fixture retry exists. |
| Model Forge | 0.2.0 · e677e47f · DURABLE | health, capabilities, projects, jobs, recipes, approvals, real-worker (pin + availability), project artifacts; selected job: stages, artifacts, provenance, evaluation, manifest, recipe, dataset, project | CREATE PROJECT, CREATE JOB (authority FIXTURE or HUMAN_GO), START, CANCEL. The module's authority seam decides: only FIXTURE runs (fixture worker, labelled SIMULATED); anything else is **REQUIRES APPROVAL** with a REQUESTED approval, never self-granted. REAL worker = ONE pinned op `gguf_inspect_dryrun_q4km` (dry-run GGUF inspection; COMPLETE means inspected, not quality). Convert / quantize / qualify / list are NOT SUPPORTED R0. |
| RE Lab | 8bec2dd · DURABLE · DYNAMIC DISABLED_R0 | health, capabilities, targets, investigations; selected case: investigation, evidence, unknowns ledger | SET PHASE (DYNAMIC disabled), RUN a TIER 0 capability of the current phase, OPEN INVESTIGATION on an admitted target. TIER 1/2/3 are listed as not offered; the bridge refuses them before the module. |
| War Room | faccaca · EPHEMERAL_R0 | health, game; **actor seat (WEST/EAST/MERIDIANA): `/games/{id}/actors/{seat}/view` only**; GM seat: `/gm/view`, `/gm/timeline`, `/gm/after-action`, `/state` | NEW GAME (create + start, scripted actors only), ADVANCE phase/turn, ADD EVENT (inject), FORK. Games live in module memory: a restart clears them and the page says so. |

Seats: NATO = WEST, USSR = EAST, MERIDIANA = MERIDIANA, WORLD/GM = GM. An actor seat never receives GM truth: rival stations show only what the module put in that seat's view (rivals' traffic reads *Not sent to this seat*), and the GM station reads *GM ONLY*. Nothing is fetched in full and hidden client-side.

## Files

```
labs-core.js            shell: bar (data class, health, source switch), state chips, panels, inspector, boot()
module-facade.js        FutureModuleFacade + MODULE_IDENTITY + data-source selection (NOT the Provider SDK)
labs-adapters.js        per-module default source (all 'api')
labs-bridge.js          same-origin bridge client (allowlist, classify) — the only network code
labs-live-adapters.js   MODULE API adapters: Scout (from Kimi 287a103), Forge (normalization from Deep 73a047f), RE Lab, War Room (per-seat)
fixtures/*.js           recorded / authored fixtures (FIXTURE mode only)
forge.js · forge-live.js · re-lab.js · scout.js · war-room.js · war-room-live.js · landing.js
```

## Fixtures (FIXTURE mode)

| Module | Kind | Source |
|---|---|---|
| Nation Scout | RECORDED OFFLINE RUN | captured once from an earlier standalone build with its bundled offline providers; one INFERRED card is marked ILLUSTRATIVE · NOT MODULE OUTPUT; extended with provider-mode, no-hit, timeout and nonzero-exit mock cases |
| War Room | RECORDED FIXTURE SCENARIO | captured once from an earlier build's scripted demo (seed `meridiana-1962`, one fork at T4); the page applies visibility to the recording |
| Model Forge | AUTHORED FIXTURE | hand-written; thirteen line states incl. REAL worker dry-run, REAL worker failure, WORKER UNAVAILABLE, QUEUED/RUNNING/CANCELLED/REQUIRES_APPROVAL; `fx:` digests; QUALITY defaults NOT EVALUATED |
| RE Lab | AUTHORED FIXTURE | hand-written; DERIVED / UNAVAILABLE / null confidence / UNKNOWN ledger; call graph labelled AUTHORED ILLUSTRATION (fixture mode only) |

## Tests

```
node --test control-center/tests/future_modules_r0.test.mjs              # facade, data source, transport scan, identities, fixture renderers
node --test control-center/tests/labs_r0_live_adapters.test.mjs          # MODULE API adapters against the mocked bridge (state mapping, refusals, per-seat routes)
node --test control-center/tests/labs_bay_entry_r0.test.mjs              # mounted Control Center (jsdom): Bay entry, Classic unaffected
node --test control-center/tests/labs_r0_module_api_browser.test.mjs     # Chromium: four MODULE API pages via mocked same-origin bridge
node --test control-center/tests/future_modules_r0_browser.test.mjs      # Chromium: explicit FIXTURE mode
LABS_MODULES_DIR=… node --test control-center/tests/labs_r0_real_modules_browser.test.mjs   # optional: real module copies on ephemeral ports behind the real bridge
```

Design notes: `control-center/docs/FUTURE-MODULES-UI-R0.md`.
