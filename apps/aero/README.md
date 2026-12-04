# Aero

The AI NATION intelligence interaction workspace: sessions, streamed replies,
artifacts, the Commons room and Agent Link status. Plain Node, standard library
only — no `npm install`, no build step.

```bash
python nation.py launch aero        # http://127.0.0.1:8860
```

## What it does

* **Sessions** — one task at a time per session, with the full event history kept
  on disk in your own state directory.
* **Streaming** — replies arrive as the model produces them.
* **Agents** — each identity in your nation becomes an agent with its own
  instructions; the model is chosen from the providers in your configuration.
* **Commons** — one shared room where the participants you configure can be asked
  together. No execution path.
* **Agent Link** — a pass-through view of Agent Link services you configure.
  Empty by default: it lists nothing rather than inventing a room.
* **Artifacts** — files a session writes into its own workspace, served back to
  the page.

## Configuration

`server.js` reads `config.json` beside itself. In this edition that file is
**generated for you** from `fleet.json` by `python nation.py launch aero`, and it
is git-ignored. `config.example.json` is a neutral example of the same shape.

| Key | Meaning |
|---|---|
| `bind`, `port` | Loopback address and port. A non-loopback bind is refused. |
| `dataDir` | Sessions, agents and artifact workspaces. |
| `providers[]` | `endpoint`, `apiKeyEnv`, and the models you actually serve. `wire` must equal the id the server reports. |
| `agents[]` | Your intelligences, each bound to one model. |
| `commons` | Room sizing and the endpoints it may address. |
| `controlCenter.url` | Where the dashboard is, for lifecycle views. Empty means don't ask. |
| `agentLink.services` | Optional Agent Link services. Empty means none. |

## The native window

The .NET/WebView2 shell in the private tree is a Windows-only frame around these
same pages. This edition runs them in your browser, which is the same
application: identical HTML, CSS, JavaScript and API.

## Requirements

Node.js 18 or newer (tested on 24). Nothing else.

## Privacy

The harness binds loopback only, keeps its state in the `dataDir` you configure,
and makes no outbound call except to the inference endpoints you named. The
prototype fixtures shipped in `js/fixtures.js` contain no fleet data.
