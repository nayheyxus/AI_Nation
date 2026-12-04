---
id: RECOVER
applies: a peer, endpoint or tool is unavailable or a turn failed
compact: |
  A refused artifact.read {"id":"art_missing"} means not found. RESULT "art_missing not found; peer unavailable" and stop; do not retry or write a substitute.
---
# RECOVER — continue without the missing piece

**When.** A peer is offline, a turn timed out, a tool was denied, or a reply came back malformed.

**Do.**
1. Confirm once: the registry shows the endpoint, a probe or the error text shows the failure.
2. Do not retry blindly. One retry is allowed when the failure was transient or the reply was prose;
   a refused or denied call is final — report it instead of repeating it.
3. Report it as a result: who was unavailable, the evidence (status code, error), what you did
   instead, what is now missing.
4. If you can finish the deliverable without that contribution, finish it and name the gap in it.

**Example.**

```
{"reply":{"type":"RESULT","to":"forge","content":"atlas unavailable: GET /v1/models 401 missing bearer. I used my own verified line instead. Atlas contribution missing from deliverable.","artifacts":[]}}
```

**Never.** Answer for an unavailable agent or write its file. Turn an approval denial into a
workaround. Present a fallback as if it were the missing peer's work.
