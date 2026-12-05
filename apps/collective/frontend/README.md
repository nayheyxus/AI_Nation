# Collective — multi-room frontend

A static multi-room interface for Collective with a same-origin loopback proxy
(`serve.js`). It has no store, no scheduler and no CORS; it passes requests
through, by path only, to the Collective backends you allowlist.

**Status in this release:** included, not verified on a public install, and not
started by `python nation.py launch`. Collective's own console page
(`http://127.0.0.1:8899/`) is the demonstrated way to read your rooms.

## Limitation in this edition

The page's backend selector (`js/workspace-live.js`) is a fixed list of the
original laboratory's backend ports. Started against your own Collective, the
page does not offer your port, so it cannot read your rooms. Use Collective's
console page instead. `serve.js` itself accepts any allowlisted loopback port:

```bash
node apps/collective/frontend/serve.js --port 8830 --backends 8899
```

* `/b/<port>/api/link/*` goes to `127.0.0.1:<port>`, only for an allowlisted port.
* `/api/link/*` goes to the first allowlisted backend.
* The backend host is always `127.0.0.1` and is not configurable.

## Provenance

The interface was ported from the original laboratory's accepted Collective
frontend. Its attribution and history are recorded in
[PROVENANCE.md](PROVENANCE.md) and [../docs/PROVENANCE.md](../docs/PROVENANCE.md).
The laboratory's working notes, launcher and screenshots are not part of this
distribution.
