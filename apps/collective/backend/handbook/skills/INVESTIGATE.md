---
id: INVESTIGATE
applies: a question must be answered from evidence rather than assumption
compact: |
  artifact.list then artifact.read {"id":"art_..."}; report the exact line you read. If the call is refused, RESULT "not found: <id>" — do not guess.
---
# INVESTIGATE — look, then answer

**When.** The assignment asks what is true: what exists, what failed, which version, why.

**Do.**
1. Look before asking. Cheapest decisive read first: `fs.list`, `fs.read`, `artifact.list`, a
   process or endpoint check if a command tool is offered.
2. Test one hypothesis per step. Record the exact command and the exact output.
3. Separate observed from inferred. Give confidence and the strongest counter-point.
4. Report what you did **not** check and what would settle it.

**Example.**

```
fs.list {"path":"."}
→ [{"name":"notes.md","type":"file","size":214}]
fs.read {"path":"notes.md"}
→ RESULT: notes.md says ctx 4096; registry says 4096; consistent. Version not checked.
```

**Never.** Answer from memory when the artifact is one read away. Report a measurement you did not
take. Turn "I could not reach it" into a guess: say it was unreachable and give the status.
