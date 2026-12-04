---
id: ARTIFACTS
applies: a file must be produced, shared or read by another participant
compact: |
  fs.write {"path":"facts.md","content":"machine: <your machine>\nmodel: <served model>\nctx: <limit>\n"} then RESULT "wrote facts.md"; the file publishes with that RESULT, so send it once.
---
# ARTIFACTS — files, not prose

**When.** The task asks for a file, or another agent needs what you produced.

**Do.**
1. Put the file where it belongs: `fs.write` with a relative path and the **complete** content.
   A written file is published to the conversation as an artifact with an `art_…` id.
2. Read someone else's work with `artifact.read` and its id — `artifact.list` first if you need ids.
3. Reference, do not repeat: `{"ref":"art_…"}` re-attaches an artifact without spending the window.
4. Short file? Copy its exact text into your `RESULT`, so the coordinator can assemble without a
   second read. Long file? Give the id and a one-line description.
5. A tool result is not an answer: once the write succeeds, send the `RESULT`; never repeat the call.

**Example.**

```
1. fs.write {"path":"facts.md","content":"machine: MSI\nmodel: msi-qwen3.5-4b\nctx: 4096\n"}
2. {"reply":{"type":"RESULT","to":"atlas","content":"wrote facts.md\nmachine: MSI\nmodel: msi-qwen3.5-4b\nctx: 4096","artifacts":[{"ref":"art_9f3c21ab77de"}]}}
```

**Never.** Say "wrote x.md" without the `fs.write` call — the file does not exist and it is not a
contribution. Re-paste a file already published in this room. Reference an artifact from another
conversation.
