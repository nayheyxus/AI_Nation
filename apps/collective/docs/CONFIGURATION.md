# Configuration

Collective is configured by files and launch arguments only; nothing is read from
a shell profile. `backend/config.json` is read **once at boot** (`server.js`), so
an edit needs a restart of that process. The frontend takes its port and backend
allowlist from its command line.

## Generated, committed and runtime files

| File | Committed | Meaning |
|---|---|---|
| `backend/config.example.json` | yes | The template: limits, collaborative envelope, approvals, tools. No fleet, no agents. |
| `backend/config.json` | **no** (ignored) | Written by `python nation.py launch collective` from your `fleet.json`. There is no overlay or merge mechanism. |
| `backend/data/`, `backend/work/` | **no** (ignored) | Runtime store and agent workspaces. The launcher places them in your state directory. |

## Application behaviour (same everywhere)

These fields define behaviour. Changing them changes the product:

| Location | Meaning |
|---|---|
| `limits` | context policy (`per-agent`, `sharedContextTokens`, `charsPerToken`, overhead, transcript window/clip), turn budgets (`maxToolSteps`, `maxToolCallsPerStep`), message/turn/artifact/byte limits, timeouts |
| `collaborative.auto` | run envelope: turns per run and per agent, task depth, queue, concurrency, coordinator assemblies, retries, objective/brief sizes, wall-clock limit |
| `approvals` | `externalAgentFirstTurn`, `artifactExecution` — both gated |
| `adapters` | adapter settings such as the local-openai temperature and timeout and the default reply reserve |
| `tools` | tool enablement, per-conversation scratch policy, labs policy (new files only) |
| `capabilities`, `identityPolicy` | what the instance advertises and the identity/assignment rule |
| `ascensionProfiles` | optional model-profile catalog (empty in the generated configuration) |
| `backend/handbook/` | Doctrine profiles and identity/skill text used in prompts |
| `frontend/serve.js` arguments | `--port` (default 8830), `--backends`, `--open` |

## Per-installation values

The launcher fills these from your `fleet.json`. Review them if you edit
`config.json` by hand:

| Field | Meaning |
|---|---|
| `bind`, `port` | loopback address and port this instance owns (`127.0.0.1`, `ports.collective`, default 8899) |
| `dataDir`, `workDir` | the store and agent workspaces |
| `tools.scratchRoot` | resolved under `workDir`; project scratch per conversation/agent |
| `fleet[]` | your machines and where each inference endpoint answers |
| `agents[].endpoint`, `model`, `contextLimit` | the machine and model each intelligence uses |
| `agents[].maxTokens`, `requestTimeoutMs` | reply reserve and per-turn time limit, set by the machine's speed |
| `agents[].apiKeyEnv` / `apiKeyFile` | name of an environment variable or path of a file holding that endpoint's bearer; the value is never stored |
| `execution.python` | interpreter used by `python.run` and artifact execution (`null` → local `python`) |

## Frontend coupling

The multi-room frontend's backend selector (`frontend/js/workspace-live.js`) is a
fixed list of the original laboratory's backend ports, so it does not offer your
Collective's port in this edition. Read your rooms in the backend console page.

## Environment

| Variable | Used by | Notes |
|---|---|---|
| the name in `apiKeyEnv` | that agent's endpoint | bearer value supplied by you at launch; never written to disk by the app |
| `PATH` / `execution.python` | `python.run`, artifact execution | standard Python 3 |
| `PORT` | not used | the backend binds `config.port` |

## Runtime state

| Path | Content |
|---|---|
| `data/` | `conversations/`, `artifacts.jsonl`, `approvals.jsonl`, activity, `.instance.json` store lock |
| `work/<agent>/` | each agent's workspace |
| `work/scratch/<conversation>/<agent>/` | per-project private scratch |

A second process on the same store refuses to start while `.instance.json` names a
live PID. Deleting `data/` discards every room, artifact and approval.
