# Quick Start assets — provenance

These are byte-identical copies, not redrawn. They were copied read-only from the latest Quick Start WORK candidate:
`<local-path>\QUICK-START-R0-GROK-SECOND-CORRECTION-20261017\control-center\static\`
(worktree of `QUICK-START-R0-GROK-CORRECTION-20261016\repo`, the 66e32d0 correction line). The source tree was not modified.

| File here | Copied from | SHA-256 | Used for |
|---|---|---|---|
| `brand/app-128.png` | `equipment-bay/brand/app-128.png` | `1677164acc0b4057db3234155f93b93feb9d4c9d8a877a2eca3081b59edc51fe` (matches its BRAND.md) | Workspace crest |
| `art/orchestrator-96.png` | `art/orchestrator-96.png` | `c7bf9056c75bae4fcc382b1812e986a8733b85db85bdee7b87d4f2348be58d01` | X1 machine card |
| `art/deer1-96.png` | `art/deer1-96.png` | `edfc60900756e2185df863c1689db3162f6de217a50681fa675e701bbb0c7acb` | DESKTOP machine card |
| `art/deer2-96.png` | `art/deer2-96.png` | `6b71499f2ada612b37b67214dbe7b5bd193b716a95524540e1f72e8a29914e97` | MSI machine card |
| `art/deer3-96.png` | `art/deer3-96.png` | `481a1e85f167c91ea9d05bee662697f952c3916173c569ded224fc16cb24008e` | MAC machine card |
| `art/deer4-96.png` | `art/deer4-96.png` | `af73cfd3e9093c045dd786ed4d11d4b2dd2499e5bbfc127c1133321c00dc192c` | DELL / ASUS (production fallback) |
| `art/mode-auto-96.png` | `art/mode-auto-96.png` | `4f96c50090ec3e65dc7f2a07afe7b39382bcb54fe599068d4f8c3d49e0c8d5db` | Operator portrait |
| `art/mode-coding-96.png` | `art/mode-coding-96.png` | `7f93561116711ade385fbba4ea97a3a0accf1d8d2d649e8b8495e2a9ec596bc6` | Builder portrait |
| `art/mode-research-96.png` | `art/mode-research-96.png` | `89890078a918ff8ae39e786b3c4d7ac20211d3f7ddda4b0aeb60998e20226409` | Inspector portrait |
| `art/mode-quality-96.png` | `art/mode-quality-96.png` | `f19c2bd96b2fb47b7e47c8a07860807b26f8bc96029ed99063bd5309e329bdd0` | Media Studio (Inkling) |

The machine-to-portrait mapping follows the production `MACHINE_ART` recorded in Quick Start's `BRAND.md`: X1 → orchestrator, DESKTOP → deer1, MSI → deer2, MAC → deer3, fallback → deer4.
The X1/DESKTOP/MSI/MAC foil themes (frost/gold/copper/amethyst) come from `qs-model.js`. **Steel** (DELL) and **jade** (ASUS) are new in this prototype.
The inline antler sigil in `js/aero-art.js` is Quick Start's `qs.js` SIGIL, copied verbatim.

## R4 · Forge and Scout (operator-approved identities, 2026-11-27)

Cropped and resized — not redrawn, not generated — from the operator's own artwork
`<local-path>-SOURCE\ai-nation\Art\worker2.png` ("MSI / ASUS · Construction crew", sha256 `14fb0a8ef24d58024027aaad5520ffe5ba2282a959c8af9bb30bc94a51ab24b6`), read-only.
That file has one deer in an MSI helmet and one in an ASUS helmet; no separate per-machine file exists.
Crop boxes on the 640×638 original: Forge (60,70)-(330,340), Scout (320,70)-(590,340).

| File here | Made from | SHA-256 | Used for |
|---|---|---|---|
| `art/forge-48.png` | crop of `worker2.png` (left deer, MSI helmet), 48 px | `4a87d880d8a4841418b8fb6b4113d75a00d4dde27b6b8451c6d6f1e4b09e08ae` | Forge (MSI GP66) |
| `art/forge-96.png` | crop of `worker2.png` (left deer, MSI helmet), 96 px | `dcf2973024640a25e42864ecdd5f571135b36b8bbe4eb2203ea066e6777a76d1` | Forge (MSI GP66) |
| `art/forge-192.png` | crop of `worker2.png` (left deer, MSI helmet), 192 px | `3cd5e9c464d51d46a1bfffb1f7ade9a79d8dddac07377b675acc3ae3156963c5` | Forge (MSI GP66) |
| `art/scout-48.png` | crop of `worker2.png` (right deer, ASUS helmet), 48 px | `6174876f790f9097a36df45d1e5c7452834ad06c50f43d9444d6859ac1ab9ada` | Scout (ASUS TUF F15) |
| `art/scout-96.png` | crop of `worker2.png` (right deer, ASUS helmet), 96 px | `b44d4767d65da2a4b372113efc77494d40776ad0ede73dd0abf5a7de8195f7a8` | Scout (ASUS TUF F15) |
| `art/scout-192.png` | crop of `worker2.png` (right deer, ASUS helmet), 192 px | `69aab9deeef5a3067dd4bc6e2eec87d40c8f7bd242e380953ff66bcf6d172c3a` | Scout (ASUS TUF F15) |
