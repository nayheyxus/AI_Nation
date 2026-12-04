# AI NATION — AERO MOBILE R0

**Mode:** APPLICATION · capability first · WORK candidate · **remote access NOT enabled** (separate HUMAN GO)
**Owner:** Claude (app + gateway) · **Network:** Grok (Tailscale activation, see `GROK-TAILSCALE-PROMPT.md`)
**Base:** the current `AERO-NATIVE-R4-COLLECTIVE` files (four Agent Link services, LABS rooms, autonomous collaboration,
Forge/Scout identities). R4, its exe, its harness and every Agent Link service are untouched.

## What it is

An installable Android PWA plus one small loopback gateway on X1. The phone talks only to the gateway; the gateway
forwards an explicit allowlist of routes to the **same backends the desktop Aero uses**, so desktop and mobile see the
same chats, rooms, artifacts and approvals. There is no second conversation store.

```
Android (Aero Mobile PWA) ──HTTPS, tailnet only──▶ tailscale serve on X1 ──▶ 127.0.0.1:8870  gateway (this folder)
                                                                              ├─ /h/...        → 127.0.0.1:8860  Aero R4 harness
                                                                              └─ /svc/<id>/... → 127.0.0.1:8822 / 8821 / 8820 / 8823
                                                                                                 (read from R4's app\config.json)
```

| Section | What the operator can do |
|---|---|
| **Chat** | Agent Workspace chats (Operator / Builder / Inspector + a model). Only loaded models are selectable. Approve/deny a gated tool step once. Stop a run. |
| **Fleet** | Vale (X1), Atlas (Desktop), Wren (Mac), Scholar (Fat Man), Forge (MSI GP66), Scout (ASUS TUF F15) with operator art, readiness, model, context, engine state. Read-only. "Chat on this machine" / "Room with …". |
| **Agent Link** | Pick any of the four services. Rooms list, new room (LABS where offered), transcript with honest labels (Generated text / Requested action / Execution result), operator messages, "Let X speak" turns, cancel turn, close room. **Collaborate** tab: Introductions / Peer rounds, and on Fleet Autonomous (8823) Auto collaborate with objective + coordinator, Pause / Resume / Stop, now running / scheduled / contributions / silent / refused, deliverable vs "finished without a deliverable". **Artifacts** tab + viewer with provenance and sha256 check. **Tools** tab. **Approvals** tab. |
| **Tools** | Collective Tools activity of the selected service: tool calls, turns, collaboration events. |
| **Approvals** | Everything pending across all four services and running chats, with arguments, workspace and reason. Approve = exactly that request, once. |

## Run it on X1

1. The desktop backends must be running as usual: Aero R4 (`bin\AINation.exe` or `node app\server.js`, harness on **8860**) and the
   Agent Link services you use (8822, 8823, 8821, 8820).
2. Double-click **`Start-AeroMobile.cmd`** → `http://127.0.0.1:8870/` (loopback only). Ctrl+C stops it; nothing else is started.
3. Try it on X1 before any remote access: **`Start-AeroMobile-LocalPreview.cmd`** accepts loopback requests without a tailnet
   identity. Open `http://127.0.0.1:8870/` in Chrome, F12 → device toolbar → a Pixel. Close it before remote activation.

If AINation.exe picked another harness port (it scans 8860–8869), set `harnessUrl` in `gateway\config.json` to match.

## Remote access (after HUMAN GO only)

Grok follows `GROK-TAILSCALE-PROMPT.md`: `tailscale serve` (tailnet HTTPS, **no Funnel**, no port forwarding) → `127.0.0.1:8870`,
and the operator's tailnet login goes into `gateway\config.json` → `allowedLogins`. Until both happen, the gateway refuses
everyone who is not on loopback, and refuses loopback requests without an authorized identity.
On the phone: Chrome → `https://<x1>.<tailnet>.ts.net/` → ⋮ → **Install app**. Opens standalone with the AI NATION icon.

Offline principle: AI NATION itself keeps working with no internet — the gateway adds no dependency. Using it *from
cellular* necessarily rides Tailscale; with no internet the phone simply cannot reach X1, and nothing else changes.

## Boundary (enforced in `gateway\`)

- **Who:** listener bound to 127.0.0.1 only (config refuses anything else). Every request needs the `Tailscale-User-Login`
  header that `tailscale serve` adds, matching `allowedLogins` (empty by default = nobody). Denials and every write are
  logged to `gateway\aero-mobile-audit.jsonl` with the login.
- **What:** `gateway\routes.js` is the entire remote surface — 11 harness routes and 18 Agent Link routes, each with
  its method. Everything else is 404/405 before any upstream is contacted, including proxied paths. Not reachable:
  REINS Start/Stop/Switch, agent edits, registry refresh, session write grants (`PATCH authorizeWrites`), Commons
  exclusion, `/api/stream`, `/api/link/adapters`, service consoles, Control Center, any inference endpoint, any
  filesystem or shell route.
- **Bodies are rebuilt**, not passed through: only listed keys survive. Operator messages are always `sender: operator`.
  Approval decisions are `approve|deny` only. `grantWrites` (a standing write grant) is never forwarded, so one
  approval = one call.
- **Execution** — `execute` only ever *requests* an approval, and the gateway refuses it on any service whose
  `/health` does not report `approvals.artifactExecution: true`.
- **Writes** must be POST + JSON + `x-aero-mobile: 1` + not cross-site (CSRF from another site in the phone browser fails).
- **Artifacts** are served as `text/plain` (or image/octet-stream) with `CSP: sandbox` and `nosniff` — upstream content
  can never run on the app origin. App pages carry a strict self-only CSP. All API responses are `no-store`.
- **Phone storage:** the service worker caches the app shell (HTML/CSS/JS/icons/art) only and never touches `/h/`, `/svc/`,
  `/m/`. localStorage holds two UI preferences (selected service, last tab). No conversations, approvals, artifacts or
  credentials are stored on the phone.
- Existing approval rules are the backends' own and are unchanged; the phone is just another operator client.

## Tests

| Suite | Where | Result |
|---|---|---|
| `tests\gateway-boundary.test.js` — identity, allowlist incl. 22 refused admin/lifecycle/raw routes never reaching upstream, write guard, body rebuilding, no grantWrites, execution gate, artifact content-type, query filtering, CSP/no-store, SW scope, loopback-only config, audit (`node --test tests\gateway-boundary.test.js`) | cloud sandbox | **14/14** |
| `tests\mobile-e2e.py` — 412×915 Android viewport, touch, against **real code**: R4 harness, Agent Link 8822 + 8823 with copies of today's data, gateway with tailnet identity; TEST-ONLY OpenAI stand-in replaces the models | cloud sandbox | **36/36** |

The e2e covered: rooms from 8822; four services, down ones disabled; six machines with Forge/Scout names and art, Scout
unavailable honestly; machine sheet has no lifecycle buttons; real pending approvals approved and denied and recorded by
the service; transcript labels; artifacts with provenance and sha256 match; operator message; a manual Vale turn through
real Agent Link code; a LABS room on 8823 with an auto run (status, phase, run turns, "finished without a deliverable"
with the service's note); manual turns back after the run; Collective Tools activity; a chat on the X1 model through the
R4 harness, visible in the harness's session list; manifest installability; SW controls the page and caches no backend
route; localStorage holds only UI preferences; no page errors. Screenshots: `evidence\m01–m18`.

**Not tested here:** real fleet models (the stand-in only proves the wiring), real `tailscale serve`, a physical Android
phone, cellular. Those are the remote-access GO checks.

## Restore path

Nothing outside this folder is changed. Stop `Start-AeroMobile.cmd`; for remote access, `tailscale serve --https=443 off`.
Deleting `AERO-MOBILE-R0` returns X1 to its prior state. On the phone, uninstall the app.

## Files

`gateway\server.js` (gateway) · `gateway\routes.js` (allowlist) · `gateway\config.json` · `public\` (PWA: `index.html`,
`app.js`, `app.css`, `sw.js`, `manifest.webmanifest`, `icons\`, `art\`) · `tests\` · `evidence\` · `docs\ART.md` ·
`GROK-TAILSCALE-PROMPT.md` · `BACKLOG.md` · `scratch\` (working files, safe to delete).
