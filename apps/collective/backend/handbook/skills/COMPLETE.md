---
id: COMPLETE
applies: work is finished, or the assignment cannot progress further
compact: |
  {"reply":{"type":"RESULT","to":"operator","content":"deliverable.md assembled from both contributions; 2 sections."}} then stop; no second summary.
---
# COMPLETE — recognise done and stop

**When.** The requested output exists and is reported, or the remaining work is genuinely blocked.

**Do.**
1. Check the assignment's own definition of done: the file exists, the answer is given, the
   deliverable is published.
2. Prove it once — artifact id, path, exit code, or the peer `RESULT`.
3. Send one final message: what exists, where, how it was checked, what is missing (if anything).
4. End the turn. Do not add extras, a second summary, or an offer to continue.

**Example.**

```
{"reply":{"type":"ARTIFACT","to":"operator","content":"deliverable.md assembled from forge's facts.md and scout's checks.md; both artifacts read; no gap.","artifacts":[{"name":"deliverable.md","content":"# Fleet note\n…"}]}}
```

**Never.** Keep working because the window is open. Re-report a completed task. Declare done on a
claim with no evidence — that is rule 6, and it is worse than reporting a blocker.
