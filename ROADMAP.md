# Roadmap

Frontier is the public console. The Blackfrost Collection publishes experiments that can be run independently.

## Released — supported in Frontier Foundation Alpha (v0.1.0-alpha)

| Capability | Command | State |
|---|---|---|
| One canonical configuration for the whole installation | `init`, `config` | working |
| Single coordinator on the local machine | `status` | working |
| Register your own endpoint, model, context and machine name | `init`, `machine add` | working |
| Register machines that do not exist yet | `machine add` | working |
| Read-only endpoint discovery (`GET /models`, context length) | `probe` | working |
| Create your own intelligence identities as editable files | `identity add`, `identity list` | working |
| One bounded turn against the configured local model | `chat` | working |
| Configuration, identities and transcripts survive restart | all | working |
| Works with no internet access and no cloud service | all | working |

Verified by `python tests/smoke.py` — see the [Frontier guide](docs/FRONTIER.md).

## Next — the smallest useful additions, in order

Each of these reuses the same `fleet.json`; none of them changes the shape of the configuration.

1. **Multi-turn conversation** — keep the last N turns per identity in the request, still bounded by
   the smallest participating context. The transcript file already holds the history.
2. **Streaming replies** — print tokens as they arrive, for slow local models. One code path, opt-in.
3. **`machine present` / `machine remove`** — finish the machine lifecycle already recorded.
4. **A `doctor` command** — one read-only summary of endpoint reachability, context and refusal
   reasons, for support.
5. **Packaging** — a launcher that opens the console in a terminal window, following the pattern
   already proven for the single-machine desktop build. No frozen binary until the bundler's
   licence exception is confirmed in writing.

## Experimental — not in this release

These are real components from the larger AI NATION work. They are named here so expectations stay
accurate: **none of them ships, and the console does not depend on any of them.**

| Application | What it is | Why it is not released |
|---|---|---|
| **Monitor** (Ansel R2) | Passive telemetry collection, deterministic incident grouping, advisory assessment, simulated responses | Requires platform-specific log collectors and a station/routing model; needs its own hardening and a clean separation from multi-machine dispatch. |
| **Rooms** (Agent Link R1) | Shared multi-agent conversations, turn scheduling, bounded collaboration | Depends on several endpoints being concurrently available; the single-machine case degenerates to one model talking to itself. |
| **World** (Faktranet) | Synthetic-internet browser with a persistent generated world | A separate application with its own web stack (FastAPI + React) and its own packaging; it is a candidate for a second published distribution, not a component of this one. |
| **Admission / reservation authority** | Authorises which workload may use which machine | Only meaningful once there is more than one machine and more than one workload. A single-machine install has nothing to arbitrate. |
| **Superbrain / declaration harness** | Engine-scope measurement and declaration records | Built against a specific inference engine's internal tables. Meaningless — and unsafe to imply works — without that engine. Not public. |

## Deliberately excluded, permanently

* Cloud inference of any kind, and any provider API key.
* Model downloads, model management, and bundled runtimes.
* Telemetry, analytics or any outbound call the operator did not configure.

## A note on what "released" means here

Released means: the code path exists in this directory, is covered by the smoke test, and is
described accurately in the README. It does not mean feature-complete, and it does not mean
published — publication is a separate operator decision.

## Private applications and research

REINS and Control Center handle lifecycle operations in the private lab. Collective, Aero, Studio and GenLab cover collaboration, operator access and creative work. Their public release scope and dates are open. Research such as UltraBrain and Plato continues through separately documented experiments. The [Blackfrost Collection](Blackfrost/README.md) is the public path for reproducing Project Zero Cool.
