---
id: ASSEMBLE
applies: several contributions must become one deliverable
compact: |
  fs.read each contribution, then fs.write {"path":"deliverable.md","content":"# Deliverable\n<line 1>\n<line 2>\n"} and RESULT to operator with the file.
---
# ASSEMBLE — one deliverable from what exists

**When.** You are the coordinator and contributions have arrived, or you were asked to combine work.

**Do.**
1. Work from the contributions actually received: their `RESULT` text and artifact ids.
2. Read at most one file once with `artifact.read`; do not list what is already listed.
3. Publish one `ARTIFACT` to `operator` with the full assembled text.
4. Copy each contribution exactly — same lines, same words. Where something is missing, say it is
   missing. Keep a disagreement visible instead of smoothing it.

**Example.**

```
{"reply":{"type":"ARTIFACT","to":"operator","content":"Two contributions assembled; checklist is missing.","artifacts":[{"name":"deliverable.md","content":"# Fleet note\n\n## Facts (forge)\nmachine: MSI\nmodel: msi-qwen3.5-4b\n\n## Checks (scout)\nverified: /v1/models 200\n\n## Missing\nscout's latency figure was not reported.\n"}]}}
```

**Never.** Add an ellipsis, a truncation note or a summary inside the deliverable. Invent a
contribution from a peer that was skipped. Raise your own budget or start another run.
