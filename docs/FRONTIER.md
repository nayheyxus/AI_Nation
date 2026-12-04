# AI NATION — Frontier Foundation Alpha

**Version v0.1.0-alpha** — the first public distribution of AI NATION.

A small, self-contained way to run one AI NATION intelligence on your own computer against
**your own local model**. One configuration file describes the whole installation; one command
configures it; one command talks to the model.

* **No cloud, no account, no internet at runtime.** The only network peer is the inference
  endpoint you name, and it is normally on `127.0.0.1`.
* **No dependencies to install.** Python 3.10+ standard library only. No `pip install`, no build
  step, no Node, no container.
* **Nothing machine-specific is compiled in.** Machine names, addresses, ports, models and
  identities all live in `fleet.json` and in plain-text identity files that you own.

This is the first functional release. It is deliberately small: it proves the configuration and
the local-inference path, and the larger applications are described — not shipped — in
[`ROADMAP.md`](../ROADMAP.md).

---

## Requirements

| | |
|---|---|
| Python | 3.10 or newer (`python --version`). Nothing else is installed. |
| Inference | One **OpenAI-compatible** endpoint you already run, for example `llama.cpp`'s `llama-server`, an MLX server, or Ollama's OpenAI-compatible API (`http://127.0.0.1:11434/v1`). |
| Disk | Under 1 MB for the program. Model weights are yours and are never bundled. |
| Network | None. Everything works with the network disconnected, as long as the endpoint is local. |
| Platform | **Verified on Windows 11 with Python 3.12.** Windows 10 was not exercised for this release. The Linux/macOS state path is implemented and documented below, but it has **not been verified** for this release. |

Supported here means: it answers `GET /models` and `POST /chat/completions`. That is the whole
compatibility surface.

---

## Install

Copy or unzip this directory anywhere, or clone the repository and enter it. There is nothing to
build.

```bash
cd AI_Nation
python run.py --version
```

```
Frontier Foundation Alpha 0.1.0-alpha
```

If that prints the edition and version, you are ready.

---

## First run

```bash
python run.py init
```

It asks four questions and writes your configuration:

```
Local inference endpoint [http://127.0.0.1:8080/v1]:
Name for this computer [This computer]:
First intelligence identity id [assistant]:
Model id (blank: discover from the endpoint):
```

Leave the model blank to have the endpoint asked what it is serving. If the endpoint is not
answering yet, the configuration is still written — correct the address in `fleet.json` later and
nothing else needs to change.

Non-interactive, for a script or a repeatable setup:

```bash
python run.py init --endpoint http://127.0.0.1:8080/v1 --model my-model --identity assistant --yes
```

Then check it:

```bash
python run.py status
```

```
config       : …/AI-NATION-FRONTIER/fleet.json
edition      : Frontier Foundation Alpha 0.1.0-alpha
mode         : single
coordinator  : coordinator — This computer
machines     : 1 registered, 1 present
identities   : assistant
apps enabled : console

machine coordinator [coordinator, present]
  endpoint   : http://127.0.0.1:8080/v1
  model      : my-model
  context    : 8192
  api key    : none
  reachable  : yes — 1 model(s), context 8192
```

---

## Talk to your model

```bash
python run.py chat "In one line, what are you?"
```

```
identity  : assistant (Assistant)
machine   : coordinator — http://127.0.0.1:8080/v1
model     : my-model
--- reply ---
I am a language model running on this computer.
--- end ---
latency   : 940 ms, 42 tokens
transcript: …/AI-NATION-FRONTIER/transcripts/assistant.jsonl
```

Replies are capped (default 512 tokens, `--max-tokens` to change) so a small machine is never
asked for more than it can give. Each turn is appended to a transcript file so you can read what
was said after the program exits.

**If a reasoning model answers with an empty completion**, it spent the whole budget thinking.
Raise `--max-tokens` (1024 usually settles it) — the program says so instead of pretending it
got an answer.

---

## Your own intelligence

An identity is one plain Markdown file. The first `# heading` is the name; the rest is the
instruction sent as the system prompt.

```bash
python run.py identity add researcher --name Researcher
python run.py identity list
```

Then edit the file it prints — no restart, no code change:

```markdown
# Researcher

You read evidence and report what it supports and what it does not.
Answer in under six lines. Say "not established" rather than guessing.
```

```bash
python run.py chat "Summarise why correlation is not causation." --identity researcher
```

Use `--from somefile.md` to import instructions you already wrote, or `--text "…"` for a one-line
prompt.

---

## Add a machine later

A registered machine does **not** have to exist yet. Register it now, switch it on when you are
ready; nothing at installation time depends on it.

```bash
python run.py machine add --id workshop --name "Workshop PC" \
    --endpoint http://192.0.2.10:8080/v1 --model my-model --context 4096
```

```
registered : workshop — Workshop PC
status     : registered, not contacted (the machine does not have to exist yet)
mode       : multi
```

`status` lists it as *registered, not contacted* instead of inventing a result, and
`probe --machine workshop` reports it honestly as unreachable until it is running. When it is,
`--present` marks it live. If it needs an API key, keep the key in an environment variable and
record only the variable's name with `--api-key-env NAME` — never the key.

To send a turn to that machine instead of the coordinator:

```bash
python run.py chat "hello" --identity researcher --machine workshop
```

---

## Where your configuration lives

| Platform | State directory |
|---|---|
| Windows | `%LOCALAPPDATA%\AI-NATION-FRONTIER` |
| Linux / macOS | `$XDG_DATA_HOME/ai-nation-frontier` (usually `~/.local/share/ai-nation-frontier`) |

Override it with `--state DIR` on any command, or the `FRONTIER_STATE_DIR` environment variable.

```
<state>/fleet.json              the whole environment (one file)
<state>/identities/<id>.md      one file per intelligence
<state>/transcripts/<id>.jsonl  one line per turn
```

Stop the program and start it again: everything is read back from these files. Deleting the state
directory is the complete uninstall.

---

## Commands

| Command | What it does |
|---|---|
| `init` | First-run configuration. `--yes` for non-interactive, `--force` to replace. |
| `status` | Configuration, machines, identities, and whether each present endpoint answers. |
| `probe [--machine ID \| --all]` | Read-only discovery: what the endpoint is serving, its context length. |
| `chat "…" [--identity ID] [--machine ID] [--max-tokens N]` | One bounded turn. |
| `machine add …` / `machine list` | Register a machine that may not exist yet / list them. |
| `identity add ID` / `identity list` | Create an identity file / list identities. |
| `apps` | Which applications this release ships, and which are experimental. |
| `config` | Print the configuration path. |

Exit codes: `0` success, `2` configuration problem, `3` the endpoint could not answer.

Configuration field reference: [`docs/FLEET-FORMAT.md`](FLEET-FORMAT.md).
A ready-made file: [`examples/fleet.single.json`](../examples/fleet.single.json).

---

## Test it

```bash
python tests/smoke.py
```

The test starts a throwaway OpenAI-compatible endpoint on loopback, runs the real commands in a
temporary state directory, and checks the whole path: first run, discovery, identity creation, one
real turn, the transcript, a restart in a new process, and registering a machine that does not
exist. It contacts nothing outside `127.0.0.1` and removes everything it created.

---

## What this release does not do

* One machine at a time, one turn at a time. No parallel dispatch, no scheduling, no admission.
* No streaming, no tools, no function calling, no retrieval. The model answers from its own
  weights and the instruction you gave it.
* No model management. It never downloads, loads, unloads or switches a model; if your endpoint is
  not serving, the answer is an honest error, not a workaround.
* No web interface. The console is the interface.
* No bundled model, weights, runtime or container image.

Everything else in the larger AI NATION work — Monitor, Rooms, World, the admission authority and
the Superbrain declaration harness — is **experimental and absent from this distribution**:
described in [`ROADMAP.md`](../ROADMAP.md), not installed, not imported, not required to start.

---

## Licence

MIT © 2026 Chris Nation (AI NATION) — see [`LICENSE`](../LICENSE). The reasoning and the complete
dependency inventory are in [`LICENSING.md`](../LICENSING.md).
