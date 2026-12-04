# Provenance and exclusions

## Sources (copied byte-for-byte, then pruned as listed)

| Root | Source path | Version / identity |
|---|---|---|
| `backend/` | `<local-path>\COLLECTIVE-R4-COLLAB\src\agent-link` | `1.7.0-collective-r2` (R4 changes applied in `lib/collab.js`, `lib/turn.js`, `lib/store.js`, `lib/link.js`, `server.js`, tests); accepted report `COLLECTIVE-R4-COLLAB\outputs\R04-COLLAB.md` |
| `frontend/` | `<local-path>\COLLECTIVE-R2-FRONTEND` | Claude's completed frontend, R4-aware (`serve.js` allowlists 8826/8827/8828), README last written 2026-11-28 18:04 |

Neither source tree is a Git repository. Identity is by path, version string and the SHA-256 manifest of every
file in this package (`MANIFEST.sha256`).

The accepted 2048-token correction is present in the copied `config.json`: `x1-8b` (Classic), `x1-vale-rapid`
and `x1-vale-precision` each declare `"maxTokens": 2048`; all other rows and the roster default remain 600.
Nothing else in the catalog was changed.

## Excluded from the backend

| Excluded | Reason |
|---|---|
| `data/` (conversations, messages, artifacts, approvals, activity, `.instance.json`) | conversation store and pending approval state |
| `work/` (`work/<agent>`, `work/scratch/<conversation>/…`) | private agent workspaces and project scratch |
| `logs/`, `r4-demo.log` | private runtime logs |
| `evidence/` (`genesis-before/` etc.) | historical run record; the accepted summary is reproduced as `docs/ACCEPTANCE-R04.md` |
| `config.json.bak-20261129-before-precision-reserve` | pre-correction config backup |
| `tests/fleet.test.js.pre-vale-cuda-20261128` | superseded test backup, not part of the suite |

## Excluded from the frontend

| Excluded | Reason |
|---|---|
| `scratch/backend-snapshot-readonly.tar`, `r3-…tar`, `r4-…tar` | snapshots of backend stores (conversation/approval data); not used by the product |

## Kept deliberately

- `frontend/screens/live/*.jpg` — the 16 physical-demonstration captures referenced by the frontend README.
  They are acceptance evidence, not product input, and nothing loads them at runtime.
- `frontend/assets/` — the byte-identical R4 artwork; per-file SHA-256 is in `frontend/PROVENANCE.md`.
- `backend/scripts/` — the operator/demonstration scripts that belong to the accepted implementation.
- `backend/tests/` — the accepted suite that verifies the candidate (96/96 pass).

## Credentials

No credential, private key, token or password value exists anywhere in this package. `config.json` refers to
a bearer only by environment-variable name (`AIN_MAC_API_KEY`) or by file path (`<local-path>\reins.token`).
The live workspaces were read and copied; they were not edited, restarted or cleaned.

## Canonical Git candidate (Operation Canonical Phase 3A, 2026-11-29)

The canonical landing at `collective/` is this package with three omissions and no change to either root.

| Omitted from the Git candidate | Where it remains |
|---|---|
| `frontend/screens/live/*.jpg` — the 16 physical-demonstration captures | the WORK package, `outputs\collective\frontend\screens\live\` |
| `frontend/Launch Collective R2.cmd` — the X1 launcher (fixed Node path, port 8830) | the WORK package, `outputs\collective\frontend\` |
| `frontend/tools/__pycache__/smoke.cpython-312.pyc` — a build artifact | not preserved; regenerate when needed |

`backend/config.json` is also not committed: that file is the site deployment, preserved at
`outputs\site\x1\config.json`. `collective/backend/config.example.json` is the same document with two
informational absolute pointers replaced; the difference is enumerated in `CONFIGURATION.md`.

The package-level `README.md`, `INTEGRATION.md` and `MANIFEST.sha256` are not carried into the module. The
module `README.md` replaces the first, the advisory slot-in table of the second is now executed, and the
manifest describes the WORK package rather than the repository tree.

The accepted suite was re-run from the canonical layout: 96 tests, 96 pass, 0 fail. The frontend was also
booted from the canonical layout, where the allowlist answered 200 for an allowlisted backend and 403 for
one outside it. No screen was clicked through, and no model turn was made.
