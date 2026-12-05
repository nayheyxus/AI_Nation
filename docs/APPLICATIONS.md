# Applications — what is in this distribution

This page is the honest inventory. It separates what was demonstrated in this
release, what is included but not verified in this release, the known
limitations, and what is **not here** with the specific reason.

Nothing on this page is a promise of a future feature. Where an application is
absent, the blocker is named.

---

## Demonstrated in this release, on one computer

| Application | Where | Runtime | What it does |
|---|---|---|---|
| **Frontier console** | `run.py`, `nation.py chat` | Python 3.10+ | Configure endpoints and machines, create identities, one bounded local turn, transcripts that survive restart. |
| **Control Center** | `apps/control-center` | Python 3.10+, FastAPI + uvicorn | The operator dashboard: your machines, endpoint health, the live model, your identities, and "Ask the Lab" — a streamed turn answered by your own model. |
| **Aero** | `apps/aero` | Node 18+ | The intelligence interaction workspace: sessions, streamed replies, artifacts, the Commons room and Agent Link status. |
| **Nation setup and launcher** | `nation.py` | Python 3.10+ | `setup` names the nation and finds the model; `launch` starts an application on a loopback port; `status` and `apps` report what you actually have. |

These four are exercised on this release: a fresh state directory, a single
machine, an operator-named endpoint, a real model turn in Control Center and in
Aero, an operator-created intelligence, and a restart that keeps configuration,
identities and transcripts. See `docs/PUBLIC-EDITION.md` for the exact steps.

**Collective** was exercised in the same demonstration, on the same single computer:
one room created and one bounded turn answered by the operator's own model through
Collective's API. Everything else about Collective is in the next section.

### What Control Center is not

The private laboratory's Control Center also manages engine lifecycle through
REINS, runs the Superbrain fabric, training jobs, model molding and the REINS
Companion states. **Those routes are not part of this edition.** The application
starts, displays your fleet and answers questions with your model; it does not
start, stop or switch a model on any machine, and it does not call a reservation
authority.

The chat path is one explicit addition for this edition: the `LOCAL` mode in
Control Center calls your own endpoint directly (`local_direct` in
`adapters/ask.py`), because a single operator has no fleet workload to arbitrate.
The laboratory's own modes are untouched in the source.

---

## Included, not verified in this release

These ship, and they have a history of use inside the original laboratory on its
own configuration. None of them was exercised on a public install for this
release, so none of them is claimed as demonstrated here.

| Application | Where | Status |
|---|---|---|
| **Aero Mobile** | `apps/aero/mobile` | The installable PWA and its loopback gateway. Serves the same Aero sessions. The gateway is loopback-only and allows no tailnet logins until an operator adds them. Desktop browsers should use Aero itself. |
| **Collective** (beyond one computer) | `apps/collective` | Fleet collaboration backend (rooms, turns, collaboration runs, operator-gated tools) with its console page. Off by default. Generated configuration binds it to your own machines and identities. Several machines in one room, collaboration runs and tool approvals were not exercised for this release. The full multi-room frontend (`frontend/serve.js`) is included but is not started by the launcher and needs its backend port stated explicitly (`--backends 8899`). |
| **Network Nation** | `apps/network-nation` | Offline LAN measurement of the machines you name: latency, throughput, a local dashboard. Python standard library only. |
| **Agent Link view** | `apps/aero/agent-link` | The read-only Agent Link surface inside Aero. It lists no service until you configure one; nothing is invented. |
| **Blackfrost Collection** | `Blackfrost/` | Standalone lab guides and scripts for running Zero-Cool-Mini locally. Bring your own runtime and model files. |

## Known limitations

* **Collective room reader.** Collective rooms are read in Collective itself, at its
  own console (`http://127.0.0.1:8899/` by default). Aero's Agent Link view and the
  Agent Link tab in Aero Mobile do not read your Collective rooms in this edition:
  `python nation.py launch` writes `agentLink.services` as an empty list, so they
  show no service. Adding a service there by hand has not been verified. The
  separate multi-room frontend is not started by the launcher; started by hand,
  its built-in default backends are the laboratory's ports, so pass
  `--backends <your Collective port>`.
* **Equipment Bay sessions.** In Control Center's Equipment Bay, the `LOCAL` Ask
  strategy is one bounded single-prompt turn against your own endpoint. The model
  sees no earlier turns. The Bay keeps the latest completed `LOCAL` answer in its
  thread until you start a New conversation; it is not a multi-turn conversation
  history. Multi-turn conversation is on the [roadmap](../ROADMAP.md). The Bay
  presents the Ask strategies your configuration declares; laboratory strategies
  are not offered unless a configuration declares them.

---

## Not in this distribution, and why

| Application | Actual blocker |
|---|---|
| **REINS** (per-node engine lifecycle) | It is an authenticated per-node service that starts, stops and switches a specific engine with site paths, tokens and a reservation authority. A public install would need its own service configuration and a supported engine per machine. Not published rather than half-wired. |
| **REINS Companion** | A Windows tray application built with .NET and WinForms against site packaging. There is no portable build, and it manages services this edition does not run. |
| **Studio / GenLab** | GenLab needs the RA-1 reservation authority, SSH worker lifecycle and a sealed harness whose redistribution terms are not confirmed in writing. |
| **Ascension profiles** | Profile rows are the laboratory's engine recipes (specific GGUF files on specific machines). They are model bindings, not portable defaults. |
| **Superbrain / UltraBrain** | Cooperative multi-machine inference fabric. It needs several endpoints under one reservation authority and has not completed physical acceptance in its current realization. The Control Center source still contains the fabric modules, but nothing in this edition configures or claims them. |
| **Plato** | A WORK-only research line (cross-model activation transfer). No recoverable implementation exists in the canonical tree. |
| **Residents, Continuity, Semantic Recall, Canon, Loom / Chronicle, Genesis, Muster, Worldseed** | Named as applications, but no recoverable, separable implementation of most of them exists in the canonical tree. Continuity, Canon, Loom and Chronicle appear only as prose in the private roadmap; Genesis and Residents appear only as incidental identifiers. Semantic Recall exists as a standalone research library, not an application. Nothing here is invented to fill a name. |
| **Ansel** | A defensive-monitoring dashboard in the WORK tree. It runs replay-only without the Windows event-log collector; it is research, not a shipped application. |
| **Faktranet / World** | A separate application with a FastAPI backend and a prebuilt frontend, but it depends on a vendored third-party bundle and a laboratory node table whose redistribution rights are not confirmed. |
| **Bridges** (Chrome, Blender, billing, forge) | Each bridge talks to a third-party application or account and needs credentials and software this distribution cannot supply. |
| **Vision audition scripts** | PowerShell scripts pinned to laboratory model paths and a specific GPU server. |

---

## Portability limits of what *is* included

* **Windows 11 is the verified platform** (Python 3.12). The Linux/macOS state
  path is implemented but not verified for this release.
* **Ports are loopback only when you use the launcher.** Aero and the Aero Mobile
  gateway refuse a non-loopback bind. Control Center binds `127.0.0.1` when started
  with `python nation.py launch`; started directly with the `config.json` in its
  folder, it binds `0.0.0.0` and prints a warning, so use the launcher. Nothing is
  exposed to your network unless you deliberately put a proxy in front of it.
* **Node.js is required for Aero and Collective.** Control Center and the console
  are Python only. There is no bundled runtime.
* **The Aero native window is not included as a binary.** The .NET/WebView2 shell
  is Windows-only chrome around the same pages; this edition runs those pages in
  your browser, which is the same application.
* **Some component documents are laboratory history.** Several READMEs and docs
  under `apps/` are the original laboratory's working notes. They name laboratory
  machines, ports and model profiles as a record, not as settings you need. The
  install guide for your own nation is [PUBLIC-EDITION.md](PUBLIC-EDITION.md).
