# Roadmap

AI NATION is a whole ecosystem, and this public edition ships the part that is
portable today. The categories below are kept apart on purpose: what this release
does, what comes next, what is experimental, and what is deliberately refused.

Nothing in "next" or "experimental" is installed, imported, depended on, or
required to start.

## Released — supported in this edition

| Capability | Where |
|---|---|
| One portable configuration for the whole installation | `nation.py`, `fleet.json` |
| First-run setup: nation, computer, endpoint, model, identity | `python nation.py setup` |
| Read-only endpoint discovery (`GET /models`, context length) | `setup`, `probe` |
| Operator-created intelligences as editable files | `nation.py identity`, `<state>/identities/` |
| One bounded local turn, streamed, from the console | `python nation.py chat` |
| Control Center dashboard with your own fleet and model | `apps/control-center` |
| Aero sessions, streamed replies, artifacts, Commons | `apps/aero` |
| Optional machines, reported honestly when unreachable | `nation.py machine add` |
| Configuration, identities and transcripts survive restart | all |
| Works with no internet access and no cloud service | all |

Verified by `python tests/smoke.py` (console, 25 checks) and by the first-run
demonstration in [docs/PUBLIC-EDITION.md](docs/PUBLIC-EDITION.md).

## Next — the smallest useful additions, in order

1. **Model management in the graphical applications.** Register model files and
   the runtime that serves them, per machine, and see what is resident versus
   merely present. This is a legitimate AI NATION capability, not an exclusion:
   the private lab already does it through REINS, and the public edition should
   reach it without requiring the lab's service topology.
2. **Model acquisition, explicitly operator-controlled.** A guided, visible
   download of a GGUF or MLX model from a source the operator names, with the
   licence shown before anything is fetched. Never automatic, never bundled.
3. **Runtime management.** Start, stop and switch a local runtime on the
   operator's own machine — the capability REINS provides inside the lab — with a
   configuration that is portable by default.
4. **Multi-turn conversation** in Aero and Control Center; the session store
   already holds the history.
5. **Multi-agent operation**: several intelligences answering in one room, with
   the bounded turn scheduling Collective already implements.
6. **Distributed inference across several of your own machines** — the honest
   version of the Superbrain idea, gated on machines you actually registered.
7. **Packaging**: a launcher that opens the console in a terminal window, and
   signed installers once the signing identity exists.

## Experimental — research, not a product claim

These are real lines of work. None of them is claimed as working in this edition.

| Line | State |
|---|---|
| **Superbrain fabric** | Cooperative multi-machine reasoning in the private tree. Requires a reservation authority and several live endpoints; its current realization has not completed physical acceptance. |
| **UltraBrain** | Distributed single-model execution research. Planning and evidence review only. |
| **Plato** | Cross-model activation transfer, a WORK-only research line with no recoverable implementation in the canonical tree. |
| **Ansel** | Defensive monitoring with a Windows-only collector; replay-only elsewhere. |
| **Semantic Recall** | A retrieval library with an evaluation harness, not an application. |
| **GenLab / Studio** | Generation engine held behind an authority and a sealed harness whose redistribution terms are unconfirmed. |

## Capabilities this edition does not have yet — but will not exclude

Earlier documentation listed cloud-free model management, model downloads,
runtime management, multi-agent operation and distributed inference as
"permanently excluded". That was wrong. They are core AI NATION capabilities
that the public edition has simply not reached yet, and they are on the roadmap
above.

What remains permanently out of scope is narrower, and it is a matter of
principle rather than of missing code:

* **Cloud inference as a required path**, and provider API keys as a dependency.
  A local endpoint is the only inference peer this project configures.
* **Telemetry, analytics, or any outbound call the operator did not configure.**
* **Bundled model weights and bundled runtimes.** Models are obtained by the
  operator, under their own licence, and stay on the operator's disk.
* **Accounts, subscriptions or a hosted control plane.** A nation is yours.

## How "released" is used here

Released means: the code path exists in this repository, is exercised in the
first-run demonstration or the smoke test, and is described accurately. It does
not mean feature-complete, and it does not mean every application in the private
tree has been ported.
