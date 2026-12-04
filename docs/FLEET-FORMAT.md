# `fleet.json` — the configuration format

One file describes the entire installation. Every command reads it and nothing else. It is written
by `run.py init` and is safe to edit by hand; the program validates it on every load and explains
what is wrong rather than guessing.

Location: the state directory (see README), e.g. `%LOCALAPPDATA%\AI-NATION-FRONTIER\fleet.json`.

---

## Complete example — one machine

```json
{
  "version": 1,
  "mode": "single",
  "coordinator": "coordinator",
  "machines": [
    {
      "id": "coordinator",
      "name": "This computer",
      "role": "coordinator",
      "endpoint": "http://127.0.0.1:8080/v1",
      "model": "qwen3-8b",
      "contextLimit": 8192,
      "apiKeyEnv": null,
      "present": true,
      "addedAt": "2026-01-01"
    }
  ],
  "identities": [{ "id": "assistant", "machine": "coordinator" }],
  "apps": { "console": true }
}
```

## Complete example — coordinator plus a machine that is switched off

```json
{
  "version": 1,
  "mode": "multi",
  "coordinator": "coordinator",
  "machines": [
    {
      "id": "coordinator",
      "name": "This computer",
      "role": "coordinator",
      "endpoint": "http://127.0.0.1:8080/v1",
      "model": "qwen3-8b",
      "contextLimit": 8192,
      "apiKeyEnv": null,
      "present": true,
      "addedAt": "2026-01-01"
    },
    {
      "id": "workshop",
      "name": "Workshop PC",
      "role": "worker",
      "endpoint": "http://192.0.2.10:8080/v1",
      "model": "auto",
      "contextLimit": 4096,
      "apiKeyEnv": "WORKSHOP_KEY",
      "present": false,
      "addedAt": "2026-01-02"
    }
  ],
  "identities": [
    { "id": "assistant", "machine": "coordinator" },
    { "id": "researcher", "machine": "workshop" }
  ],
  "apps": { "console": true }
}
```

---

## Fields

### Top level

| Field | Type | Meaning |
|---|---|---|
| `version` | `1` | Format version. Only `1` is accepted. |
| `mode` | `"single"` \| `"multi"` | `single`: one machine does everything. `multi`: at least one additional machine is registered. Set automatically when a machine is added. |
| `coordinator` | string | The `id` of the machine that acts for the installation. Must exist in `machines`. |
| `machines` | list | At least one entry. |
| `identities` | list | Identity ids bound to a machine. May be empty. |
| `apps` | object | Enabled applications. `console` is the only released one. |

### `machines[]`

| Field | Type | Meaning |
|---|---|---|
| `id` | string | 1–32 characters: lowercase letters, digits, dashes. Used on the command line. |
| `name` | string | Display name, free text. Never sent to the endpoint. |
| `role` | `"coordinator"` \| `"worker"` | Informational; the coordinator is chosen by the top-level field. |
| `endpoint` | string | OpenAI-compatible base URL, **including** `/v1`. `http://` or `https://`. |
| `model` | string | Model id sent to the endpoint. Empty or `auto` means: ask the endpoint (`GET /models`) and use the first id it reports. |
| `contextLimit` | integer | Context the machine can serve. Written from discovery when available, else 8192. Used as the honest ceiling for a request. |
| `apiKeyEnv` | string \| null | **Name** of an environment variable holding the key, not the key itself. `null` for a local endpoint that needs none. |
| `present` | boolean | Whether the machine is expected to be running now. `false` means "registered, do not contact at startup" — this is how a future machine is added without it existing. |
| `addedAt` | string | Date the entry was created. Informational. |

### `identities[]`

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Must match `<state>/identities/<id>.md`. |
| `machine` | string | Which machine runs this intelligence. Must exist in `machines`. |

The instructions themselves are **not** in this file. They live in
`<state>/identities/<id>.md`: the first `# heading` is the display name, the rest is the system
prompt. Editing that file changes the intelligence; no restart is needed.

---

## Rules the validator enforces

* `version` is `1`; `mode` is `single` or `multi`.
* `machines` is a non-empty list; ids are unique and match `[a-z0-9][a-z0-9-]{0,31}`.
* Every machine has an `endpoint` starting with `http://` or `https://`.
* `contextLimit` is a positive integer.
* `coordinator` names a registered machine.
* Every identity is bound to a registered machine, with a unique id.

A failure is reported as one sentence and exit code `2`; the file is never rewritten silently. The
write path is atomic (temporary file, then replace), so an interrupted run cannot leave a half
written configuration.

---

## Portability rules

A `fleet.json` that breaks any of these is not portable and should be rejected in review:

* no drive letters (`C:\…`), no `/home/<user>`, no `%APPDATA%` paths;
* no credentials, tokens, CA bundles or the paths of any of them;
* no comment or note naming a real person, organisation or private network;
* addresses belong to the operator who wrote the file, never to the project.

The program never writes an absolute path into this file, which `tests/smoke.py` checks.
