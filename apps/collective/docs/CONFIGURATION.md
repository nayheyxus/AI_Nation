# Configuration

Both roots are configured by files and launch arguments only; nothing is read from a shell profile.
`collective/backend/config.json` is read **once at boot** (`server.js`), so an edit needs a restart of
that process. The frontend takes its port and backend allowlist from `process.argv`.

## What is committed, what is site-local

| File | Committed | Meaning |
|---|---|---|
| `collective/backend/config.example.json` | yes | The reference R4 deployment: the accepted roster, limits, collaborative envelope, tools and Ascension catalog. Copy it to `config.json` and edit the site fields below. |
| `collective/backend/config.json` | **no** (ignored) | The active deployment file for one host. There is no overlay or merge mechanism; a site edits its own copy. |
| `collective/backend/data/`, `collective/backend/work/` | **no** (ignored) | Runtime store and agent workspaces, created at first run. |

The example differs from the exact accepted file in two informational pointers only — both are
provenance text, are not read by the turn path, and cannot be shared between hosts:

- `endpointHandoff.path` → `FLEET-ENDPOINTS.json`
- `ascensionProfiles.source` → `ASCENSION-PROFILES-NOTICE.md`

The accepted file is preserved byte-for-byte outside the repository at
`<local-path>\20261128-operation-canonical-phase3a\outputs\site\x1\config.json`, with its SHA-256 in
the Phase 3A handoff. Every other value in the example is the accepted value, including the Atlas
`apiKeyFile` path, which the accepted `tests/identity.test.js` asserts.

## Reusable application configuration (keep as accepted)

These fields define behaviour and are the same everywhere. Changing them changes the product:

| Location | Meaning |
|---|---|
| `config.json → limits` | context policy (`per-agent`, `sharedContextTokens` 4096, `charsPerToken` 3, overhead, transcript window/clip), turn budgets (`maxToolSteps` 4, `maxToolCallsPerStep` 3), message/turn/artifact/byte limits, timeouts |
| `config.json → collaborative.auto` | run envelope: 10 turns per run, 4 per agent, task depth 1, queue 8, concurrency 3, one coordinator assembly, one retry, objective/brief sizes, wall-clock limit |
| `config.json → approvals` | `externalAgentFirstTurn`, `artifactExecution` — both gated |
| `config.json → adapters` | local-openai temperature/timeout, default 600-token roster reserve, cc-task and grok-cli adapter settings |
| `config.json → tools` | tool enablement, per-conversation scratch policy, labs policy (new files only) |
| `config.json → capabilities`, `identityPolicy` | what the instance advertises and the identity/assignment rule |
| `config.json → ascensionProfiles.rows` | the accepted profile catalog, including `maxTokens: 2048` on Classic (`x1-8b`), Rapid (`x1-vale-rapid`) and Precision (`x1-vale-precision`) |
| `config.json → agents[].role/instructions/tools/authority` | the six agent identities |
| `backend/handbook/` | Doctrine profiles and identity/skill text used in prompts |
| `frontend/serve.js` arguments | `--port` (default 8830), `--backends` (default `8826,8827,8828`), `--open` |

## Machine-specific configuration (review before running elsewhere)

No credential **value** is present, but these fields assume the AI NATION machines. A deployer must
review or replace them in its own `config.json`:

| Field | Current value kind | Why it is machine-specific |
|---|---|---|
| `bind`, `port` | `127.0.0.1`, `8828` | which loopback port this instance owns (8828 is the R4 lab instance; `serve.js` expects that port in its allowlist) |
| `dataDir`, `workDir` | `data`, `work` | resolved next to `server.js`; the store and agent workspaces |
| `tools.scratchRoot` | `scratch` | resolved under `workDir`; project scratch per conversation/agent |
| `fleet[].addr` | six LAN/cluster addresses with ports | where each machine's inference engine answers |
| `agents[].endpoint` | one OpenAI-compatible `/v1` URL per agent | machine and engine placement |
| `agents[].workDir` | `work/<agent>` | per-agent workspace under the backend root |
| `agents[].profileId`, `model`, `wire`, `contextLimit` | e.g. `desktop-inkling-2-mini-sq-10`, `x1-local` | which model that machine currently serves |
| `agents[].maxTokens` | 400–2048 per agent | reply reserve per roster row (the profile catalog overrides Vale) |
| `agents[].requestTimeoutMs` | 120 s–900 s | set by the machine's speed (CPU 120B vs CUDA 4B) |
| `agents[].apiKeyEnv` | `AIN_MAC_API_KEY` (Wren), else `null` | name of the environment variable holding that endpoint's bearer |
| `agents[].apiKeyFile` | `<local-path>\reins.token` (Atlas), else absent | path of the file the adapter reads the bearer from at call time; the value is never stored in config, logs, messages or API output; it is **not** included in this repository |
| `execution.python` | `null` → local `python` | interpreter used by `python.run` and artifact execution |
| `instance.note`, `workInstance` | text | lab description; replace with the deployment's own |
| `config.json` existence | one file per instance | there is no overlay/merge mechanism; a deployment edits a copy |

The frontend keeps one machine-specific string set in code: the backend selector labels in
`frontend/js/workspace-live.js` name the X1 WORK paths (`<local-path>\COLLECTIVE-…\src\agent-link`).
They are display text only and select nothing; the addressable backend is always the port in the request
path. Making them configurable would be a change to the accepted application, so the landing keeps them
and records the coupling here.

The X1 convenience launcher `Launch Collective R2.cmd` (fixed Node path, port 8830, `Start-Process`) is
not committed; start the frontend with `node serve.js` instead.

## Environment

| Variable | Used by | Notes |
|---|---|---|
| `AIN_MAC_API_KEY` | Wren's endpoint | bearer value supplied by the operator at launch; never written to disk by the app |
| `PATH` / `execution.python` | `python.run`, artifact execution | standard Python 3 |
| `PORT` | not used | the backend binds `config.port`; do not set `PORT` to move it |

## Runtime state created outside version control

| Path | Content |
|---|---|
| `collective/backend/data/` | `conversations/`, `artifacts.jsonl`, `approvals.jsonl`, activity, `.instance.json` store lock |
| `collective/backend/work/<agent>/` | each agent's workspace |
| `collective/backend/work/scratch/<conversation>/<agent>/` | per-project private scratch |

A second process on the same store refuses to start while `.instance.json` names a live PID. Deleting
`data/` discards every room, artifact and approval. The live R4 workspace outside this repository
(`COLLECTIVE-R4-COLLAB`) is preserved in place and was not touched by the landing.
