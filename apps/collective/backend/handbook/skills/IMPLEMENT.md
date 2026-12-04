---
id: IMPLEMENT
applies: a change, script or file must be produced and shown to work
compact: |
  fs.write {"path":"slug.py","content":"<complete script>"} then RESULT "wrote slug.py"; run it only if shell.run or python.run is offered and approved.
---
# IMPLEMENT — smallest working change

**When.** The assignment asks for code, a script, a config or a file that must run.

**Do.**
1. Read the target once (`fs.read` or `fs.list`) — do not rewrite what you have not read.
2. Write one file with `fs.write`. Complete content, no ellipsis, no "rest unchanged".
3. Verify with the narrowest check available: `python.run` or `shell.run` if offered, otherwise a
   read-back that proves the content.
4. Report: path, artifact id, the check you ran and its actual result. One successful run is
   enough; do not repeat the call.

**Example.**

```
fs.write {"path":"slug.py","content":"import re\ndef slug(s):\n    return re.sub(r'[^a-z0-9]+','-',s.lower()).strip('-')\n"}
python.run {"code":"from slug import slug\nprint(slug('Hello World!'))"}
→ RESULT: wrote slug.py, printed hello-world
```

**Never.** Claim a run you did not execute. Add features nobody asked for. Treat a command tool as
available when it is not in your offered list — only Atlas has `shell.run` / `python.run`; every
other profile writes, reads and shares artifacts.
