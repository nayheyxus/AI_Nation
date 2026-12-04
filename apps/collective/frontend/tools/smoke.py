"""Focused browser smoke test for the Collective live frontend (R2.1 on 8826, R3 on 8827, R4 on 8828).

Runs against a backend you point it at (default http://127.0.0.1:8830 = serve.js in front of 8826).
In Claude's workspace this was a SANDBOX COPY of the backend (code + a read-only snapshot of its store,
no reachable models), so readiness is 'unavailable' there and no model turn is attempted. Nothing here
is presented in the product; the product has no fixture or mock path.

  python tools/smoke.py [--url http://127.0.0.1:8830] [--shots DIR] [--expect-offline-after]
"""
import json, pathlib, sys, time, urllib.request
from playwright.sync_api import sync_playwright
URL = sys.argv[sys.argv.index("--url") + 1] if "--url" in sys.argv else "http://127.0.0.1:8830"
SHOTS = pathlib.Path(sys.argv[sys.argv.index("--shots") + 1]) if "--shots" in sys.argv else None
res = []
def ok(n, c): res.append((n, bool(c))); print(("PASS " if c else "FAIL ") + n)
api = lambda p, be=8826: json.load(urllib.request.urlopen(URL + f"/b/{be}/api/link" + p))
convs = api("/conversations")["conversations"]
demo = next((c for c in convs if c.get("autoCollab") and c["autoCollab"].get("status") == "done" and c["counters"]["messages"] > 10), None)
full4k = next((c for c in convs if c.get("autoCollab") and c["counters"]["messages"] <= 2), None)
pend = [a for a in api("/approvals")["approvals"] if a["decision"] == "pending"]
with sync_playwright() as pw:
    kw = {"executable_path": "/usr/bin/google-chrome"} if pathlib.Path("/usr/bin/google-chrome").exists() else {}
    b = pw.chromium.launch(**kw)
    reqs, errs = [], []
    def page(q=""):
        p = b.new_page(viewport={"width": 1680, "height": 1000})
        p.on("request", lambda r: reqs.append((r.method, r.url)))
        p.on("pageerror", lambda e: errs.append(str(e)))
        p.goto(URL + "/" + q); time.sleep(7); return p
    p = page("?be=8826")
    top = p.inner_text("#top")
    ok("live badge names the real backend and version", "LIVE" in top and api("/health")["version"] in top)
    ok("no mock / prototype wording anywhere", "MOCK" not in p.inner_text("body").upper() and "PROTOTYPE" not in p.inner_text("body").upper())
    roster = [a for a in api("/agents")["agents"] if a["kind"] == "agent"]
    ok(f"all {len(roster)} intelligences shown with backend readiness text", p.locator(".mini").count() == len(roster))
    ok("every room in the store is listed", p.locator(".roomcard").count() == len(convs))
    if SHOTS: p.screenshot(path=str(SHOTS / "s1-home.png"))
    p.close()
    if demo:
        p = page(f"?view=room&room={demo['id']}" + "&be=8826")
        t = p.inner_text("body")
        ok("demonstration room: run ended and deliverable marked operator-assisted (not autonomous completion)", "Run ended" in t and "operator assistance" in t.lower() and "OPERATOR-ASSISTED" in t)
        dl = [m for m in api(f"/conversations/{demo['id']}")["messages"] if m["recipient"] == "operator" and m["artifacts"]][-1]["artifacts"][0]
        p.click(f"[data-file='{dl['id']}'] >> nth=0"); time.sleep(1.5)
        raw = urllib.request.urlopen(URL + "/b/8826/api/link/artifacts/" + dl["id"]).read().decode()
        ok("artifact preview shows the backend's exact bytes", raw.splitlines()[0] in p.inner_text(".artview") and p.locator(".artview a[download]").count() == 1)
        ok("messages tagged from structured fields (malformed raw replies visible as such)", p.locator(".nature.bad").count() >= 1 and p.locator(".nature.del").count() >= 1)
        p.close()
    if full4k:
        p = page(f"?view=room&room={full4k['id']}" + "&be=8826")
        ok("Full doctrine in a 4K room: incomplete, with the backend's refusal reason", "Incomplete" in p.inner_text("body") and "budget" in p.inner_text("body"))
        p.close()
    if pend:
        a = pend[0]; before = len([r for r in reqs if r[0] == "POST"])
        p = page(f"?view=room&room={a['conversation']}&tab=approvals" + "&be=8826")
        t = p.inner_text(".tabbody")
        ok("pending approval shows the exact requested call", a["tool"] in t and json.dumps(a["args"]["path"]) in t if a.get("args", {}).get("path") else a["subject"] in t)
        p.click("[data-ask=approve]"); time.sleep(0.4)
        ok("approve needs an explicit confirm step; nothing was sent", p.locator("[data-confirm]").count() == 1 and len([r for r in reqs if r[0] == "POST"]) == before)
        p.click("[data-act=unconfirm]"); time.sleep(0.3)
        if SHOTS: p.screenshot(path=str(SHOTS / "s2-approval.png"))
        p.close()
    p = page("?view=fleet" + "&be=8826")
    ok("intelligences view lists every agent", p.locator(".fcard").count() == len(roster)); p.close()
    p = page("?be=8826"); p.evaluate("(() => { const c = window.__collective; c.st.draft = { title:'t', objective:'', crew:['atlas','wren'], operation:'manual', round:'intro', coordinator:'atlas', labs:false, doctrine:'full', fullOk:false, firstTo:'' }; })()")
    f1 = p.evaluate("window.__collective.fitOf(window.__collective.st.draft, 'atlas', 'full').state")
    f2 = p.evaluate("(() => { const d = Object.assign({}, window.__collective.st.draft, {crew:['atlas','scholar']}); return window.__collective.fitOf(d, 'atlas', 'full').state; })()")
    pr = p.evaluate("window.__collective.problems(window.__collective.st.draft).join(' | ')")
    ok("R2.1 (shared policy): Full refused for Atlas in a 4K room, fits in an 8K room; creation blocked until confirmed", f1 == "no" and f2 in ("ok", "tight") and "Full doctrine will be refused" in pr)
    p.close()

    # ---------------- R3 on 8827: per-agent context, isolation, routing
    r3convs = api("/conversations", 8827)["conversations"]
    p = page("?be=8826"); n26 = p.locator(".roomcard").count()
    reqs.clear(); p.click("[data-be='8827']"); time.sleep(7)
    t = p.inner_text("body")
    ok("selector switches to R3: only R3's rooms are listed, badge names 8827 and per-agent context",
       n26 == len(convs) and p.locator(".roomcard").count() == len(r3convs) and "127.0.0.1:8827" in p.inner_text("#top") and "PER-AGENT CONTEXT" in p.inner_text("#top"))
    ok("after the switch every API request went to /b/8827 only", reqs and all("/b/8827/api/link" in u for _, u in reqs if "/api/link" in u))
    p.close()
    rr = next(c for c in r3convs if len(c["participants"]) >= 3); ctx = api(f"/conversations/{rr['id']}", 8827)["context"]
    p = page(f"?be=8827&view=room&room={rr['id']}")
    crew = p.inner_text(".crew") + p.inner_text(".rhead")
    big = max(ctx["participants"], key=lambda x: x["contextLimit"]); small = min(ctx["participants"], key=lambda x: x["contextLimit"])
    ok("R3 room: per-agent context with each speaker's own window and reply reserve (backend-reported)",
       "per-agent context" in crew and f"{big['contextLimit'] // 1024}K own ctx" in crew and f"{small['contextLimit'] // 1024}K own ctx" in crew and f"reply {big['outputTokens']}" in crew)
    p.click(".tabs [data-tab=diag]"); time.sleep(0.4); d = p.inner_text(".tabbody")
    ok("R3 diagnostics: per-speaker table from the backend's context report, smallest no longer limits others",
       "per-agent policy" in d.lower() and "agent-context" in d and f"{big['promptChars']:,}" in d and "no longer limits the others" in d)
    before = len([r for r in reqs if r[0] == "POST"])
    if p.locator("[data-act=autoform]").count():
        p.click("[data-act=autoform]"); time.sleep(0.5)
        val = p.input_value("[data-f2=obj]")
        ok("autonomous objective prefilled from the room; nothing sent until Start run", len(val) >= 12 and "Prefilled" in p.inner_text(".autoform") and len([r for r in reqs if r[0] == "POST"]) == before)
        p.click("[data-act=autocancel]")
    p.close()
    mixed = next((c for c in r3convs if c["counters"]["messages"] > 18), None)
    if mixed:
        p = page(f"?be=8827&view=room&room={mixed['id']}"); h = p.inner_text(".room > .glass:nth-child(2) .rhead")
        ok("run's own deliverable and a later operator-assisted version are both reported (not 'ended without one')",
           "The run published" in h and "operator assistance" in h and "ended without one" not in h and p.locator(".chip:has-text('DELIVERABLE · BY RUN')").count() >= 1)
        p.close()
    p = page("?be=8827"); p.evaluate("(() => { const c = window.__collective; c.st.draft = { title:'t', objective:'', crew:['atlas','wren'], operation:'manual', round:'intro', coordinator:'atlas', labs:false, doctrine:'full', fullOk:false, firstTo:'' }; })()")
    g1 = p.evaluate("window.__collective.fitOf(window.__collective.st.draft, 'atlas', 'full')")
    g2 = p.evaluate("window.__collective.fitOf(window.__collective.st.draft, 'wren', 'full')")
    ok("R3 (per-agent): Atlas keeps its own 8K window beside a 4K peer, so Full fits for it", g1["ctx"] == 8192 and g1["state"] in ("ok", "tight") and g2["ctx"] == 4096)
    p.close()
    p = page(f"?be=8826&view=room&room={demo['id']}") if demo else None
    if p:
        ok("R2.1 room keeps the shared-window presentation", "shared window" in p.inner_text(".rhead") and "own ctx" not in p.inner_text(".crew")); p.close()
    # ---------------- R4 on 8828: plan (assignments + assembly style) and the recorded demonstration room
    r4convs = api("/conversations", 8828)["conversations"]
    demo4 = next((c for c in r4convs if c["counters"]["messages"] >= 10), None)
    if demo4:
        reqs.clear(); p = page(f"?be=8828&view=room&room={demo4['id']}")
        o = p.inner_text(".tabbody"); h = p.inner_text(".room > .glass:nth-child(2) .rhead")
        asg = [m for m in api(f"/conversations/{demo4['id']}", 8828)["messages"] if m["sender"] == "operator" and m["type"] == "TASK"][1:]
        ok(f"R4 demo room: {len(asg)} recorded assignments shown with their tasks, contributed/outstanding per worker",
           f"{len(asg)} assignments" in o.lower() and f"of {len(asg)} assigned workers contributed" in o and all(m["content"][:40] in o for m in asg))
        ok("R4 demo room: creative assembly style and the coordinator's single assembly turn (ASSEMBLED deliverable.md)",
           "ASSEMBLY CREATIVE" in h and "ASSEMBLED" in o and "deliverable.md" in o and "1 assembly turn" in o)
        ok("R4: worker sections to the operator are contributions, not deliverables; the coordinator's ARTIFACT is",
           p.locator(".ev .chip:has-text('DELIVERABLE')").count() == 1 and "Deliverable published by the run" in h)
        ok("R4 room requests went to /b/8828 only", reqs and all("/b/8828/api/link" in u for _, u in reqs if "/api/link" in u))
        p.close()
    # plan submission through the creation sheet (sandbox copy of R4: the backend validates and echoes it)
    p = page("?be=8828"); bodies = []
    p.on("request", lambda r: r.method == "POST" and "/collaborate" in r.url and bodies.append(json.loads(r.post_data)))
    p.evaluate("""(() => { const c = window.__collective; c.st.draft = { title:'smoke R4 plan', objective:'Write a two-part note on colony water: supply and rationing.', crew:['vale','atlas','wren'], operation:'autonomous', round:'intro', coordinator:'vale', labs:true, doctrine:'compact', fullOk:false, firstTo:'', plan:{ mode:'assign', tasks:{ atlas:'Write supply.md: where the water comes from, 80 words.', wren:'' }, style:'summary', instructions:'Under 200 words.' } }; document.querySelector('#sheet').classList.add('on'); })()""")
    p.evaluate("document.querySelector('[data-act=new]').click()"); time.sleep(0.5)
    sheet = p.inner_text("#sheet")
    ok("R4 creation sheet: per-worker assignment fields, coordinator-decides option, three documented assembly styles",
       p.locator("[data-pf='pt:atlas']").count() == 1 and p.locator("[data-pf='pt:wren']").count() == 1 and p.locator("[data-pf='pt:vale']").count() == 0
       and all(x in sheet for x in ["I assign responsibilities", "Coordinator decides", "Creative", "Summary", "Verbatim"]) and "Create room and start run" in sheet)
    p.fill("[data-pf='pt:wren']", "Write rationing.md: how water is shared, 80 words."); time.sleep(0.2)
    p.click("[data-pstyle=verbatim]"); time.sleep(0.2); p.click("[data-pstyle=summary]"); time.sleep(0.2)
    p.click("[data-act=create]"); time.sleep(3)
    want = {"mode": "auto", "coordinator": "vale", "objective": "Write a two-part note on colony water: supply and rationing.",
            "assignments": [{"agent": "atlas", "task": "Write supply.md: where the water comes from, 80 words."}, {"agent": "wren", "task": "Write rationing.md: how water is shared, 80 words."}],
            "assembly": {"style": "summary", "instructions": "Under 200 words."}}
    mine = [c for c in api("/conversations", 8828)["conversations"] if (c.get("topic") or c.get("title")) == "smoke R4 plan"][-1]
    got = [(m["recipient"] if "recipient" in m else m.get("to"), m["content"]) for m in api(f"/conversations/{mine['id']}", 8828)["messages"] if m["sender"] == "operator"][:3]
    ok("assignment submission: the R4 backend recorded the objective to the coordinator and each worker's exact task",
       got == [("vale", want["objective"])] + [(a["agent"], a["task"]) for a in want["assignments"]])
    ok("the backend echoed the plan (assignments + summary style) and the room opened", "confirmed by the backend" in p.inner_text("#toast") and "summary assembly" in p.inner_text("#toast"))
    p.close()
    p = page("?be=8827")
    pb3 = p.evaluate("(() => { const c = window.__collective; return JSON.stringify(c.planBody ? c.planBody({mode:'assign',tasks:{atlas:'Write a section here'},style:'summary',instructions:''},['vale','atlas'],'vale') : null); })()")
    p.evaluate("(() => { const c = window.__collective; c.st.draft = { title:'t', objective:'x'.repeat(20), crew:['vale','atlas'], operation:'autonomous', round:'intro', coordinator:'vale', labs:true, doctrine:'compact', fullOk:false, firstTo:'', plan:{mode:'assign',tasks:{},style:'creative',instructions:''} }; document.querySelector('[data-act=new]').click(); })()"); time.sleep(0.4)
    ok("R3: no assignment fields are offered or sent (the older backends would ignore them)", pb3 == "{}" and p.locator("[data-pf^='pt:']").count() == 0 and "available on R4" in p.inner_text("#sheet"))
    p.close()

    hosts = {u.split("/")[2] for _, u in reqs}
    ok("no request used an unlisted backend path", all(("/b/8826/" in u or "/b/8827/" in u or "/b/8828/" in u) for _, u in reqs if "/api/link" in u))
    ok("every request stayed on this page's own origin", hosts == {URL.split("/")[2]})
    ok("only the deliberate plan submission POSTed (create room + start run on the R4 sandbox copy)", [u.split("/api/link")[1] for m, u in reqs if m == "POST"] in ([], ["/conversations"]) or all("/b/8828/" in u for m, u in reqs if m == "POST"))
    ok("no page errors", not errs); [print("  ", e) for e in errs[:5]]
    b.close()
print(f"\n{sum(c for _, c in res)}/{len(res)} passed"); sys.exit(0 if all(c for _, c in res) else 1)
