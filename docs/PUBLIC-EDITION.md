# Install AI NATION on your own computer

This is the full public edition: the console, Control Center, Aero and the
optional applications, all running against **your** model on **your** machine.
Nothing is uploaded, and no laboratory machine, address or identity is involved.

## What you need

| | |
|---|---|
| Python | 3.10 or newer. Control Center needs `fastapi` and `uvicorn`. |
| Node.js | 18 or newer, for Aero and Collective. Not needed for the console or Control Center. |
| Inference | One OpenAI-compatible endpoint you already run (`llama.cpp` server, MLX server, Ollama's OpenAI API, or similar). |
| Disk | About 15 MB for the program. Model weights are yours and are never bundled. |
| Network | None at runtime. The only peer is the endpoint you name, normally on `127.0.0.1`. |

Install the two Python packages for Control Center:

```bash
python -m pip install fastapi "uvicorn[standard]"
```

Nothing else is installed, and there is no build step.

## First run

```bash
git clone https://github.com/nayheyxus/AI_Nation.git
cd AI_Nation
python nation.py setup
```

The wizard asks five things and then writes one file in your own state directory:

```
Name your nation            My Nation
Name this computer          This computer
Machine id                  this-computer
Your endpoint               http://127.0.0.1:8080/v1
Model                       (discovered from your endpoint)
First intelligence id       operator
```

It checks the endpoint, lists the models it actually serves, and records the
context length the server reports. If your server is not running yet, leave the
default and fix it later — the wizard never invents a model.

State lives outside the program:

| Platform | Directory |
|---|---|
| Windows | `%LOCALAPPDATA%\AI-NATION-FRONTIER` |
| Linux / macOS | `$XDG_DATA_HOME/ai-nation-frontier` (`~/.local/share/ai-nation-frontier`) |

Use `--state <dir>` on any command, or `FRONTIER_STATE_DIR`, to keep several
nations side by side.

## Launch the applications

```bash
python nation.py launch control-center     # http://127.0.0.1:8787
python nation.py launch aero               # http://127.0.0.1:8860
python nation.py launch all                # both
```

Each command writes the configuration that application already reads, starts it
on a loopback port, waits until it answers, and opens your browser. Logs are in
`<state>/apps/<application>/app.log`. Use `--foreground` to watch it in the
terminal, `--no-browser` to keep the browser closed.

Ask a question without a browser:

```bash
python nation.py chat "In one line, what are you?"
python nation.py status
python nation.py apps
```

## Your intelligences

An identity is a plain Markdown file you own:

```bash
python nation.py identity add --id atlas --name Atlas
```

```
<state>/identities/atlas.md
```

The Aero and Control Center pick identities up from your configuration. They are
editable text — no code, no database.

## A second machine

```bash
python nation.py machine add --id workshop --name "Workshop PC" \
    --endpoint http://192.0.2.10:8080/v1 --model your-model --context 8192
```

A registered machine is **optional**: it appears in the fleet, is probed for
health, and can answer when it is reachable. Startup never waits for it, and an
unreachable machine is reported as unreachable rather than substituted. Remove
the registration by editing `fleet.json`, or set `present` to `false`.

## Configuration you own

```bash
python nation.py config --json
```

One file, `fleet.json`, holds the nation name, the machines, the endpoints, the
models, the identity bindings, the application ports and which applications are
on. Frontier's console (`python run.py ...`) reads the same file, so the console
and the graphical applications always agree.

Ports can be changed there:

```json
"ports": { "controlCenter": 8787, "aero": 8860, "collective": 8899 }
```

## Optional applications

```bash
python nation.py config --json      # set apps.collective to true
python nation.py launch collective
python nation.py launch aero-mobile # PWA gateway on 127.0.0.1:8870
```

Aero Mobile starts with `localPreview` enabled for loopback testing and no
allowed logins; it is not reachable from a phone until you configure that
yourself, deliberately. Aero Mobile and Network Nation are included but were not
verified on a public install for this release.

Read Collective rooms in Collective's own console (`http://127.0.0.1:8899/`).
Aero's Agent Link view does not show them in this edition; see
[Known limitations](APPLICATIONS.md#known-limitations).

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `port 8787 is already in use` | Another service is listening. Stop it, or change `ports.controlCenter` in `fleet.json`. |
| Control Center exits with `Missing FastAPI/uvicorn` | Install them for the same Python: `python -m pip install fastapi "uvicorn[standard]"`. |
| `Node.js 18 or newer is required` | Install Node, or use the console and Control Center, which are Python only. |
| `the endpoint returned no answer text` | A reasoning model spent its output budget on reasoning. Raise the limit, or use a model that answers directly. |
| Endpoint shows `not answering` | Start your local model server. Nothing in this distribution starts it. |
| Aero says `NO DATA YET` | The placeholder is showing; the harness has not answered yet. Check `<state>/apps/aero/app.log`. |

## What stays private

Your `fleet.json`, identities, transcripts, sessions and logs live in your state
directory. They are never in the repository, never uploaded, and no telemetry or
outbound call exists that you did not configure.
