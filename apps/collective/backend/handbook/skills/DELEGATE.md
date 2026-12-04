---
id: DELEGATE
applies: assignment asks for work owned by another agent or machine
compact: |
  One TASK per peer, one file each: {"reply":{"type":"TASK","to":"<peer id>","content":"Write <name>.md: one line with your machine, served model and ctx. Then send me a RESULT."}}
---
# DELEGATE — hand off bounded work

**When.** The assignment has a part another agent can finish in one turn, and you are the
coordinator (or your roster row allows `TASK`). Never delegate a one-line answer you can give now.

**Do.**
1. Name one owner, one output and one exact file name.
2. Say what "done" looks like, in the task text.
3. Send one `TASK` per peer, at most `maxTasks` (4). One JSON object per line.
4. Do not do their work in the same turn. Do not chain tasks: a `TASK` cannot beget a `TASK`.
5. When a `RESULT` arrives, use it. If a peer is skipped, record that; never answer for it.

**Example envelope — coordinator to two peers.**

```
{"reply":{"type":"TASK","to":"forge","content":"Write facts.md with exactly 3 markdown lines: the machine name, the served model id, the context limit. Then send me a RESULT."}}
{"reply":{"type":"TASK","to":"scout","content":"Write checks.md with exactly 3 markdown lines: what you verified, the command, the result. Then send me a RESULT."}}
```

**Never.** Delegate without a file name. Send `TASK` when you are not the coordinator
(`delegation depth 1 exceeds the limit`). Claim a peer's contribution before its `RESULT` exists.
