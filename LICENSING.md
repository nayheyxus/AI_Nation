# Licensing — recommendation and dependency inventory

## Recommendation: MIT

Ship this distribution under the **MIT licence** (`LICENSE` in this directory).

Why MIT is the right fit here:

* **The dependency surface is zero**, so there is no licence compatibility problem to solve — an
  AGPL-style copyleft would protect nothing that a permissive licence does not already protect.
* **It maximises the chance a stranger can actually use it.** The whole point of the Public
  Edition is that one person on one computer can pick it up; MIT adds no obligations beyond keeping
  the copyright notice.
* **It is honest about scope.** This release is a small, readable program. A patent grant
  (Apache-2.0's advantage) defends against a risk that a stdlib-only console client does not carry.

**The copyright holder is settled for this release:** `LICENSE` reads
`Copyright (c) 2026 Chris Nation (AI NATION)`, confirmed by the project owner. No placeholder
remains, so the licence is final as published.

**If a patent grant or a trademark clause is required**, use **Apache-2.0** instead. It is equally
compatible with everything here; it is simply longer and adds a `NOTICE` obligation. Either choice
can be made without touching the code.

---

## Runtime dependency inventory

**Third-party runtime dependencies: none.**

Everything the program imports is part of the Python standard library:

| Module | Used for |
|---|---|
| `argparse` | command line |
| `json` | configuration, transcripts, HTTP bodies |
| `os`, `pathlib`, `tempfile` | state directory, atomic config write |
| `re` | identifier validation |
| `time`, `datetime` | timestamps, latency |
| `urllib.request`, `urllib.error` | the two HTTP calls (`GET /models`, `POST /chat/completions`) |
| `http.server` | **tests only** — the loopback stub endpoint |

| Component | Licence | Redistributed here? |
|---|---|---|
| Python interpreter (3.10+) | PSF-2.0 | **No.** The user's own Python is used; nothing is bundled. |
| This distribution's source | MIT | Yes, by this licence. |
| Model weights | — | **No.** Never bundled. The operator obtains and licenses their own model. |
| Inference runtime (`llama.cpp`, MLX, Ollama, …) | — | **No.** Not shipped, not downloaded, not invoked as a subprocess. The user runs it. |
| Containers, base images, package registries | — | **No.** There is no build step. |

There is no `requirements.txt`, `package.json`, lockfile or vendored library, because there is
nothing to install.

### Consequence for the model and the runtime

The software talks to whatever endpoint the operator supplies. The licence of the model served by
that endpoint, and of the runtime serving it, is entirely the operator's. This distribution
redistributes neither, which is what keeps it clean: **no third-party model weights or runtimes are
redistributed, and no permission is assumed.**

---

## Attribution requirements

| Item | Obligation |
|---|---|
| Python standard library | None for redistribution (not redistributed); PSF licence applies to Python itself. |
| This distribution | Retain the MIT copyright and permission notice in copies. |
| Models and runtimes | Operator's own obligation. Do not add them to this repository. |

Frontier is distributed under MIT. Its copyright and permission notice are in [LICENSE](LICENSE).

---

## What must never enter the repository

Recorded here so a future contributor does not have to rediscover it:

* model weights (`*.gguf`, `*.safetensors`, `*.onnx`, `*.bin`) — see `.gitignore`;
* databases, logs, transcripts and test evidence;
* credentials, API keys, tokens, CA bundles and the paths of any of them;
* machine names, private addresses, ports and hardware inventories of any real installation;
* screenshots or documents containing operator details.

Only the variable **name** of an API key (`apiKeyEnv`) is ever stored; the value stays in the
operator's environment.

## Artwork and optional workshop tools

The [artwork terms](Art/README.md) cover the original AI NATION images. The [Blackfrost Collection](Blackfrost/README.md) links to optional third-party tools and models with separate upstream terms. Frontier itself retains its standard-library footprint.

---

## Applications in this distribution

The applications under `apps/` are part of AI NATION and are covered by the same
MIT licence as the rest of this repository.

* **Control Center** — the dashboard and its FastAPI backend, including the
  adapters it imports. No third-party source is vendored.
* **Aero** — the loopback harness and its pages. Plain Node standard library; no
  npm packages, no bundled binaries. The .NET/WebView2 native frame from the
  private tree is not included.
* **Collective** — backend and frontend. Attribution for the interface work is
  recorded in `apps/collective/frontend/PROVENANCE.md` and
  `apps/collective/docs/PROVENANCE.md`, and is preserved here.
* **Network Nation** — Python standard library only.
* **Aero Mobile** — the PWA and its gateway, plain Node standard library.

No model weights, runtimes, installers or third-party binaries are bundled. The
applications launch inference software that **you** installed and licensed
(for example `llama.cpp`, which is MIT-licensed upstream); nothing here
redistributes it.
