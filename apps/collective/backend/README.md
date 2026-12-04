# AI NATION · AERO AGENT LINK — FLEET COMMUNICATION WITH TOOLS

**Candidate:** `1.7.0-collective-r2` — one consolidated backend: the autonomous fleet (turns, rounds,
`auto` projects, tools, approval gates, project scratch, shared artifacts) plus Doctrine profiles
(`standard` / `compact` / `full`) and Ascension model-profile discovery for Vale. Ported, not
reinvented: the base is the Ascension WORK copy (8825), with the Doctrine bundle added as
`handbook/` and the smallest necessary wiring in `store.js`, `turn.js` and `server.js`.

**Mode:** LABS · local-first · no deployment · **Deployment authority:** none
**Store:** its own `data/` and `work/` — no historical store is read, migrated or mutated
**Port:** 8826 (checks 8820–8825 are not bound by this instance)
**Integration contract:** `<local-path>\HANDOFFS\COLLECTIVE-R2-BACKEND\README.md`

Carried docs still describe the behaviour they were written for: `docs/AUTONOMOUS-COLLAB.md`
(auto mode), `docs/TOOLS.md` (tools and gates), `docs/ASCENSION-DISCOVERY.md` (profile discovery,
written for the 8825 base). Where they disagree with this README on a port number, this README
and the handoff are current.

One shared room where **the physical AI NATION machines** talk to each other. Each
participant is a real model served by its own machine, addressed over its own
existing OpenAI-compatible endpoint. No external provider is used, no model is
started, stopped, loaded or substituted, and nothing a model says can run a
command.

## Launch

```bash
cd <local-path>\AERO-AGENT-LINK-R1
AIN_MAC_API_KEY="<the existing Mac inference key>" node server.js
```

The Mac endpoint requires `AIN_MAC_API_KEY` (the same key Commons already used).
The other five endpoints need no key. Loopback only, no dependencies, no build
step. Console: `http://127.0.0.1:8821/`. Operator runbook for the six-machine
gathering: `docs/FOUNDING-ASSEMBLY.md`.

## Roster — recovered identities, not invented ones

Identities and model ids are taken from the existing AI NATION registry
(`AERO-COMMONS-R0.1-RECOVERY/data/registry-observed.json`, observed 2026-11-25).

| Agent | Machine | Verified endpoint | Model actually selected | Verified hardware | Identity source | State |
|---|---|---|---|---|---|---|
| **Vale** (`vale`) | X1 | `127.0.0.1:8082/v1` | `x1-local` (Qwen3 8B Q4_K_M, CUDA, ctx 32768) | Ryzen AI 9 HX 370 · RTX 3060 Ti 8 GB eGPU (CUDA0, 37/37 layers) · 64 GB DDR5 | registry `x1-qwen3-8b` · Skeptic | **ready** |
| **Wren** (`wren`) | MAC | `127.0.0.1:8092/v1` (key) | `ai-nation-qwen3-4b-mlx` (MLX 4B) | Apple M1 · 16 GB unified · MLX/Metal | registry `mac-qwen3-4b-mlx` · Proposer | **ready** |
| **Scholar** (`scholar`) | FAT MAN (DELL R720xd) | `127.0.0.1:18085/v1` | `gpt-oss-120b` (ctx 8192) | 2× Xeon E5-2660 v2 · 256 GB · CPU only | registry `dell-gpt-oss-120b` · Analyst | **ready** |
| **Atlas** (`atlas`) | DESKTOP | `127.0.0.1:8791/engine/inkling/v1` | `inkling-2-mini-sq-10` (REINS `desktop-inkling-2-mini-sq-10`, persistent default, ctx 8192) | RTX 3080 Ti 12 GB · 48 GB RAM | AERO lifecycle roster · Architect | **ready** |
| **MSI** (`msi`) | MSI | `127.0.0.1:18080/v1` | `msi-qwen3.5-4b` (Qwen3.5 4B, ctx 4096) | i7-10870H · RTX 3080 Laptop 8 GB · 30 GiB | no persona; machine call-sign | **ready** (already running; R1 did not start it) |
| **ASUS** (`asus`) | ASUS | `127.0.0.1:18080/v1` (fabric) | `/srv/ai-nation/models/qwen3.5-4b/Qwen3.5-4B-Q4_K_M.gguf` | i7-11370H · RTX 3070 Laptop 8 GB · 14 GiB | no persona; machine call-sign | **ready** (already running; R1 did not start it) |

MSI and ASUS have no established agent persona in the registry, so they are
listed under the machine call-sign rather than given a fabricated identity.
Every endpoint above was re-probed on 2026-11-27 (`GET /v1/models`, 4 s timeout);
the hardware line comes from the machine itself or from the accepted Linux Fleet
R0 report, never from a model's claim. Agent Link never starts, loads, unloads or
substitutes a model: a machine that is not serving its own model is reported, not
repaired. Desktop serves Inkling 2 Mini SQ-10 through the REINS forward relay (persistent default); the Qwen 27B profile remains selectable and is not running.

## Ascension profile discovery (Vale)

Vale's identity never moves, but the model the X1 engine serves for it does: REINS Ascension
profiles switch the wire id (`x1-local`, `x1-rapid`, `x1-precision`, …) and sometimes the context
capacity underneath the same stable `vale` / Vale / Skeptic identity.

This copy reads the active assignment from the engine at dispatch time instead of trusting the
roster pin, and resolves it against the authorized catalog (`config.json → ascensionProfiles`):
`GET /models` gives the wire id and `meta.n_ctx`; `GET /props` corroborates the context; the
profile is the one catalog row whose alias **and** context match. A shared alias (`x1-local` is
both `x1-8b` @32768 and `x1-8b-8k` @8192) is resolved by context and never guessed. If the profile
cannot be identified, the turn is skipped with the evidence — no model is substituted and Vale is
never renamed. The resolved context also replaces the roster's for that turn's prompt budget.

The reply reserve follows the profile too: Vale Rapid declares `maxTokens: 2048` in the catalog
because its draft is spent in `reasoning_content` and 600 ran out before the answer, while every
other profile keeps the roster's 600 (restored on switch-back). The reserve is applied before the
room's context accounting and clamped so the prompt keeps its floor.

The Vale row stays pinned to Classic in `config.json`; nothing here writes it, and Agent Link still
starts, stops and switches nothing. Contract and failure modes: `docs/ASCENSION-DISCOVERY.md`.

## Shared rooms

A room is a conversation whose participants can be any subset of the roster.
`POST /api/link/conversations` with all six ids creates a fleet-wide room; any
two agents can also hold a private one. Every participant sees the shared
transcript, addressed messages, the artifact index, and who else is in the room.
Because the transcript is shared, the room's context budget is set by its
**smallest** participating model (4096 tokens for today's fleet): the prompt is
trimmed — oldest messages first, then per-message clip — until it fits that
budget with the speaking agent's reply reserve set aside. The reply protocol is
never trimmed.

Capabilities, all exercised in the acceptance transcript:

- **directed messages** — `recipient` is a specific agent; `replyTo`/`ackOf` link them,
- **questions and replies** — `QUESTION` from one agent, `RESULT` from another,
- **shared context** — each turn receives the room transcript with `SENDER → RECIPIENT TYPE`,
- **artifact references** — `{"ref": "art_…"}` re-attaches a stored artifact without repeating it,
- **operator participation** — the operator is a first-class sender and recipient in every room,
- **manual turn selection** — `POST /conversations/:id/turns {agent}` runs exactly one agent,
- **bounded collaborative modes** — `intro`, `peer` and the automatic run described below.

## Collaborative mode (simplest working coordinator)

`POST /api/link/conversations/:id/collaborate {mode}` starts a run and returns
`202` immediately; the operator (or Claude's GUI) polls
`GET /api/link/conversations/:id/collaborate` and can stop it with
`POST /api/link/conversations/:id/collaborate/stop`.

- `mode: "intro"` — one turn per participant, in room order. Each agent introduces
  itself (name, host machine, exact served model, one capability), posts it with an
  `intro-<name>.md` artifact, and asks one named peer a `QUESTION`.
- `mode: "peer"` — one turn per participant: answer the newest `QUESTION`
  addressed to you with a `RESULT`, optionally ask one further peer a question and
  reference a peer artifact by id.

Bounded by construction: `5` turns per agent, `24` turns per conversation,
`80` messages, `2` messages per turn, delegation depth `0`. A run stops on stop control, budget
exhaustion, a closed room, or a failed turn; a failed or unreachable agent is
recorded in `skipped` with its reason and the run continues. **No agent is ever
answered for** — an unavailable machine produces no message.

`probe` runs a read-only `GET /v1/models` against each agent just before its turn;
if its own wire model is not listed, the agent is skipped with that evidence.

## Automatic collaboration (optional, operator-started)

`POST …/collaborate {"mode":"auto","objective":"…","coordinator":"atlas"}` in a room opened
with `mode:"labs"`. The objective enters the room as an ordinary operator `TASK`; the coordinator
decomposes it into `TASK`s; **a peer-directed `TASK` or `QUESTION` schedules the recipient's turn**
and a `RESULT` schedules the agent that asked. Peers write files with the same `fs.write` path,
their files become shared artifacts, and the coordinator is woken once to assemble the deliverable.

`GET …/collaborate` reports progress (`phase`, `runTurns`, `queued[]`, `running[]`, `contributions[]`,
`deliverables[]`, `approvals[]`, `skipped[]`); `…/pause`, `…/resume`, `…/stop` control it. Manual
turns are refused while a run is live and available again after it.

Bounded by construction and by configuration: 10 turns per run, 4 per agent, one task hop
(`maxTaskDepth` 1 — a task cannot beget a task), 8 queued turns, 3 turns running at once on
different machines, one coordinator assembly, one retry per agent for a reply outside the envelope.
Each turn is bounded by its node's own `requestTimeoutMs` (a CPU 120B 900 s, a CUDA 4B 120 s) and an
optional run-wide `maxTurnWallMs`; a turn that overruns is cancelled and the queue continues, so one
slow machine cannot hold the fleet. `running[]` shows which machine is working, for how long, and —
when the endpoint streams — whether it is reasoning or writing. Commands are **never** auto-approved:
an asked call ends that agent's turn and is shown to the operator as a pending approval. Full
contract: `docs/AUTONOMOUS-COLLAB.md`.

## What this does not do

No recursive delegation (one hop only, inside a run the operator started), no autonomous execution,
no new model deployments, no engine start/stop, no REINS or Control Center change, no service
installation, no LIVE deployment. No agent can start a run, extend a budget or approve anything.
Artifact execution still needs an explicit operator approval.

## Files

- `config.json` — fleet roster, agents, limits, collaborative settings
- `lib/collab.js` — turn coordinator: `intro`/`peer` order, and the `auto` run (scan → schedule → bounded concurrent turns → assemble; pause/resume/stop)
- `docs/AUTONOMOUS-COLLAB.md` — automatic collaboration: scheduling rules, budgets, boundaries, scratch finding
- `docs/DEV-ISOLATION.md` — the operator instance on 8822 and this WORK instance on 8823, interrupted-turn recovery, the store lock
- `docs/EVIDENCE-PROJECT.md` — one automatically coordinated project, finished: two worker artifacts, one assembled deliverable
- `docs/CLAUDE-DELIVERABLE-CONTRACT.md` — how the Aero interface presents a deliverable (and what it must not do)
- `docs/OPERATION-COLLECTIVE-R0-CLOSE.md` — the closeout state sheet: what runs where, budgets, backlog
- `docs/INKLING-ATLAS-BINDING.md` — Atlas on Inkling 2 Mini SQ-10: assignment, native tool evidence, transport limits
- `docs/CLAUDE-AUTO-COLLAB.md` — the Auto Collaborate control contract for the Aero interface
- `scripts/auto-demo.js` — the live project over HTTP
- `lib/adapters/local.js` — one adapter, per-agent endpoint/model/key/max tokens
- `lib/turn.js` — prompt, JSON repair, envelope parse, delivery
- `docs/INTERFACE-FLEET.md` — roster, conversation and collaboration contracts for the GUI
- `docs/TRANSCRIPT.md` — the real acceptance conversation
- `docs/EVIDENCE-FLEET.md` — readiness, turn evidence, blockers
