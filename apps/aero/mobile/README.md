# Aero Mobile

An installable PWA and one small loopback gateway. The gateway serves the PWA and
forwards an explicit allowlist of routes to the **same Aero harness the desktop
uses**, so the phone and the desktop see the same sessions. There is no second
conversation store.

**Status in this release:** included, not verified on a public install. The
gateway and PWA were used inside the original laboratory on its own configuration.

## Start it

```bash
python nation.py launch aero-mobile     # http://127.0.0.1:8870
```

The launcher writes the gateway configuration into your state directory with
`localPreview` on and **no allowed logins**. Open the address in a desktop browser
with a phone-sized viewport to try it on the same computer. Desktop browsers
should otherwise use Aero itself.

## Boundary (enforced in `gateway/`)

* **Loopback only.** The configuration refuses any bind or upstream that is not
  loopback.
* **Who.** Outside local preview, every request needs a `Tailscale-User-Login`
  header whose value is in `allowedLogins`, which is empty by default, so nobody
  is allowed until you add yourself.
* **What.** `gateway/routes.js` is the entire remote surface. Everything else is
  refused before any upstream is contacted, including engine lifecycle, agent
  edits, write grants, Control Center and any inference endpoint.
* **Bodies are rebuilt**, not passed through; one approval is one call.
* **Phone storage.** The service worker caches the app shell only. localStorage
  holds two UI preferences. No conversations, approvals, artifacts or credentials
  are stored on the phone.

## Reaching it from your phone

That is your decision and your configuration. The pattern used in the original
laboratory is a private tailnet: `tailscale serve` (HTTPS inside your tailnet, no
Funnel, no port forwarding) in front of `127.0.0.1:8870`, with your own tailnet
login added to `allowedLogins`. Nothing in this distribution enables it.

## Limits

* The Agent Link tab lists no service in this edition (see
  [Known limitations](../../../docs/APPLICATIONS.md#known-limitations)); read
  Collective rooms in Collective's own console.
* The Fleet view's names, roles and portraits come from the original laboratory's
  presentation. Identities with other ids are shown under their own names; this
  view was not verified against an operator-named nation.

Artwork sources are recorded in [docs/ART.md](docs/ART.md).
