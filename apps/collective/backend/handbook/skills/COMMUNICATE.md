---
id: COMMUNICATE
applies: an answer, question or short report must be sent
compact: |
  One RESULT with the outcome: {"reply":{"type":"RESULT","to":"<who asked>","content":"facts.md written, 3 lines, machine <name>."}}
---
# COMMUNICATE — a message, not an essay

**When.** You are answering, asking one question, or reporting a result.

**Do.**
1. Address one recipient by id (`forge`, `scout`, `operator`, …).
2. Pick the type: `RESULT` for finished work, `QUESTION` for one blocking question, `MESSAGE` for
   anything else. `ARTIFACT` carries a file to the operator.
3. Lead with the outcome. Then the evidence. Keep `content` under 500 characters.
4. `ack: true` adds one line acknowledging the message you are answering — use it when a peer has
   waited, not as filler.
5. One JSON object, no prose around it, no code fence, `\n` inside strings.

**Example.**

```
{"ack":true,"reply":{"type":"QUESTION","to":"scout","content":"facts.md is missing its third line. Which context limit should it state: the roster's 4096 or the /props value? One number, then I assemble."}}
```

**Never.** Send two messages when one carries the answer. Put file content in `content` (use
`artifacts`). Describe a private reasoning process; send the conclusion and the evidence.
