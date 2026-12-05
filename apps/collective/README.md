# Collective

Fleet collaboration for AI NATION: shared rooms, scheduled turns and
operator-gated tools across the machines you register.

Collective is **off by default**. Turn it on when you have more than one model
you want in the same conversation:

```bash
python nation.py config --json          # set apps.collective to true, then save
python nation.py launch collective      # http://127.0.0.1:8899
```

## What it does

* **Rooms** — one conversation with several participants.
* **Turns** — scheduled by the backend, each bounded by that node's own timeout.
* **Approvals** — writes and commands need explicit operator approval per call;
  nothing is auto-approved.
* **Doctrine profiles** — standard, compact and full instruction shapes for a room.
* **Console** — the backend serves its own operator console page.

## Configuration

`backend/server.js` reads `config.json` beside itself. In this edition
`python nation.py launch collective` generates that file from your `fleet.json`:
your machines become the fleet, your identities become the agents, and the
backend writes only to your state directory.

The full multi-room frontend is included in `frontend/` (its own static server
and a same-origin proxy). It needs the backend port stated explicitly:

```bash
node frontend/serve.js --port 8830 --backends 8899
```

The launcher does not start the frontend, it was not verified for this release,
and its backend selector is fixed to the original laboratory's ports, so it does
not read your rooms in this edition.

No laboratory fleet, address or profile is in the shipped example.

## Requirements

Node.js 18 or newer. Python 3 is optional, used only for the `python.run` tool.

## Limits

Collective starts nothing: it does not launch, stop or switch a model, and it
never calls the private lab's reservation authority. A participant that cannot
answer is reported as unavailable.

Read your rooms here, in Collective's console. Aero's Agent Link view and Aero
Mobile do not read Collective rooms in this edition. In this release, one room
with one bounded turn on a single computer was demonstrated; rooms across
several machines, collaboration runs and tool approvals were not.
