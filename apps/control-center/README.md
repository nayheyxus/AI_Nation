# Control Center

The AI NATION operator dashboard and API. Your browser talks only to this service;
it never talks to a model endpoint directly.

```bash
python nation.py launch control-center     # http://127.0.0.1:8787
```

## What it shows

* **Your fleet** — every machine in `fleet.json`, with live endpoint health. A
  machine that does not answer is shown as offline; it is never substituted.
* **The model** — what your endpoint actually serves, read from `GET /models`.
* **Your intelligences** — the identities in your state directory.
* **Ask the Lab** — a streamed turn answered by your own model, with the worker,
  model, latency and finish reason recorded on the job.
* **Runs and conversations** — the transcripts this installation has produced.

## How it is wired in this edition

`nation_boot.py` binds the application to your configuration before it starts:

1. reads your `fleet.json`;
2. writes the `config.json` this application already understands, into your own
   state directory;
3. fills `coordinator.WORKERS` and `coordinator.X1_LOCAL` from your machines;
4. serves on `127.0.0.1` only.

No laboratory roster ships in this tree. The `WORKERS` list starts empty and
every profile comes from your file.

The chat strategy is `local_direct`: one bounded streamed turn against the
coordinator's own endpoint. It exists because a single operator has no fleet
workload to arbitrate; the fleet admission path used by the private deployment
is untouched and unused here.

## What it does not do

It does not start, stop or switch a model, does not ask a reservation authority
for a lease, and does not run the Superbrain fabric, training jobs, model molding
or REINS Companion states. Those routes exist in the private deployment only.
See [docs/APPLICATIONS.md](../../docs/APPLICATIONS.md).

## Requirements

Python 3.10+ with `fastapi` and `uvicorn`:

```bash
python -m pip install fastapi "uvicorn[standard]"
```

The interface itself is a single self-contained page served from `static/` — no
CDN, no build step, and it works with the network disconnected.

## Network access

`python nation.py launch control-center` always binds `127.0.0.1`. The
`config.json` in this folder is a neutral example used only when you start the
service directly (`python server.py` from this folder); it also binds
`127.0.0.1`. To reach Control Center from your own network, start it directly and
set `server.host` in that file to this computer's LAN address (or `0.0.0.0`)
deliberately. Control Center prints a warning whenever it binds beyond loopback;
scope your firewall accordingly.

## Privacy

By default the service binds loopback, has no shell or command endpoints, and writes only
its own runs directory inside your state directory. Your configuration, identities
and transcripts stay on your computer.
