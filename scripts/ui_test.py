"""Headless interaction test of LagLens. Serves src/ locally, loads the page in Chromium,
exercises every view's interactions, asserts the shared state reacts, and fails on any console
error. Output is also written to docs/ui_test_output.txt.

  LD_LIBRARY_PATH=~/chromelibs/root/usr/lib/x86_64-linux-gnu ~/infovis-venv/bin/python scripts/ui_test.py
"""
import functools, http.server, socketserver, sys, threading
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent


def expected_frames(csv_path):
    """Independent recomputation of A's frames: per start state, successes over the three runs of each
    schedule (0-3); exact two-sided sign-flip test on the 30 differences over the comparable pairs,
    Benjamini-Hochberg at 5 %; returns the number of framed pairs and of compared pairs."""
    import csv, itertools
    k = {}
    for r in csv.DictReader(open(csv_path)):
        base = r["schedule"].split("_r")[0] if "_r" in r["schedule"] else r["schedule"]
        k.setdefault(base, {}).setdefault(r["seed"], 0)
        k[base][r["seed"]] += int(float(r["success"]))
    P = lambda i: (i.split("_")[0], int(i.split("_")[1][1:]), int(i.split("_")[2][1:]))
    def comp(a, b):
        A, B = P(a), P(b)
        if A[1] == B[1]: return True
        if A[2] != B[2]: return False
        return A[0] == B[0] or A[1] == 0 or B[1] == 0
    def signflip(diffs):
        dist = {0: 1}
        for d in diffs:
            if not d: continue
            nd = {}
            for s_, c in dist.items():
                for v in (s_ + d, s_ - d): nd[v] = nd.get(v, 0) + c
            dist = nd
        obs = abs(sum(diffs))
        return sum(c for s_, c in dist.items() if abs(s_) >= obs) / sum(dist.values())
    tests = []
    for a, b in itertools.combinations(sorted(k), 2):
        if not comp(a, b): continue
        tests.append(((a, b), signflip([k[b][s] - k[a][s] for s in k[a]])))
    tests.sort(key=lambda t: t[1]); m = len(tests); q = [0.0] * m; run = 1.0
    for i in range(m - 1, -1, -1): run = min(run, tests[i][1] * m / (i + 1)); q[i] = run
    return {frozenset(tests[i][0]) for i in range(m) if q[i] < 0.05}, m

SIG, NCMP = expected_frames(ROOT / "src" / "data" / "episodes.csv")
# A at my latency d shows the pairs at d (36) and each schedule at d against sync d0 at the same h (9)
SHOWN = lambda d: {frozenset((f"{c}_d{d}_h{h}", f"{e}_d{d}_h{g}")) for c in ("sync", "naive", "inpaint") for e in ("sync", "naive", "inpaint") for h in (4, 8, 11) for g in (4, 8, 11) if (c, h) != (e, g)} | {frozenset((f"sync_d0_h{h}", f"{c}_d{d}_h{h}")) for c in ("sync", "naive", "inpaint") for h in (4, 8, 11)}
NFR = len(SIG & SHOWN(4))
import json as _json
_SCH = [x for x in _json.load(open(ROOT / "src" / "data" / "schedules.json")) if not x["replicate"]]
N_P = len(_SCH)  # PushT schedules
N_C = sum(1 for x in _json.load(open(ROOT / "src" / "data" / "catch" / "schedules.json")) if not x["replicate"])
FRAMES = "[...document.querySelectorAll('#pairs rect.pc')].filter(r=>r.getAttribute('stroke')==='#1d1d1f').length"


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


srv = socketserver.TCPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT / "src")))
port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

log, errors, fails = [], [], []
ok = lambda name, cond: (log.append(f"{'PASS' if cond else 'FAIL'}  {name}"), None if cond else fails.append(name))

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1600, "height": 940})
    pg.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type in ("error", "warning") else None)
    pg.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    pg.goto(f"http://127.0.0.1:{port}/index.html")
    pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000)
    S = lambda k: pg.evaluate(f"window.LagLens.state[{k!r}]")

    ok("guide does not open by itself", not pg.is_visible("#guide"))
    pg.click("#helpBtn")
    ok("? Guide opens the tour", pg.is_visible("#guide"))
    steps = 1
    while pg.inner_text("#guideNext") != "Start exploring" and steps < 20:
        pg.click("#guideNext"); steps += 1
    ok("guide is a step-by-step tour that highlights each view (7 steps)", steps == 7 and pg.locator(".tour-focus").count() == 1
       and pg.evaluate("document.querySelector('.tour-focus').id") == "pE")
    pg.click("#guideNext")
    ok("guide closes", not pg.is_visible("#guide") and pg.locator(".tour-focus").count() == 0)
    ok("the header names the compared pair with role and strategy", "baseline" in pg.inner_text("#pairChip") and "candidate" in pg.inner_text("#pairChip"))
    # A pair overview and B latency response are both on screen, side by side
    ok("A pair overview and B latency response are shown together (side by side, or stacked on laptop widths)", pg.is_visible("#pairs") and pg.is_visible("#response")
       and (pg.locator("#pA").bounding_box()["x"] < pg.locator("#pB").bounding_box()["x"] or pg.locator("#pA").bounding_box()["y"] < pg.locator("#pB").bounding_box()["y"]))
    over = pg.evaluate("[...document.querySelectorAll('.panel .body')].filter(b=>{const s=b.querySelector('svg'); return s && s.getBoundingClientRect().bottom > b.getBoundingClientRect().bottom + 1}).map(b=>b.id)")
    ok("no view draws past its panel body (e.g. D's board never covers the player)", over == [])
    npc = pg.locator("#pairs rect.pc").count()
    uniq = pg.evaluate("new Set([...document.querySelectorAll('#pairs rect.pc')].map(r=>{const q=d3.select(r).datum(); return [q.r,q.c].sort().join('|')})).size")
    selfp = pg.evaluate("[...document.querySelectorAll('#pairs rect.pc')].filter(r=>{const q=d3.select(r).datum(); return q.r===q.c}).length")
    shown = pg.evaluate("[...document.querySelectorAll('#pairs rect.pc')].map(r=>{const q=d3.select(r).datum(); return [q.r,q.c]})")
    ok("A shows only my latency (d = 4): its 45 pairs, each exactly once, no diagonal, no mirrored cells, no hatched pairs",
       npc == 45 and uniq == 45 and selfp == 0 and {frozenset(x) for x in shown} == SHOWN(4) and pg.locator("#pairs rect.pc[fill^='url']").count() == 0)
    blocks = pg.evaluate("[...document.querySelectorAll('#pairs rect.pc')].reduce((a,r)=>{const b=d3.select(r).datum().block; a[b]=(a[b]||0)+1; return a},{})")
    ok("A is the triangle at d = 4 (36) and the column against no latency (9)", blocks == {"tri": 36, "vs0": 9})
    ok("pair overview frames pairs whose paired difference is unlikely to be chance", pg.evaluate(FRAMES) > 0)
    cell = pg.evaluate("""(()=>{const c=[...document.querySelectorAll('#pairs rect.pc')].map(r=>d3.select(r).datum())
      .findIndex(q=>q.r==='sync_d4_h8' && q.c==='naive_d4_h8'); return c;})()""")
    pg.locator("#pairs rect.pc").nth(cell).hover(force=True)
    ok("pair overview tooltip gives rescued / lost start states and the chance level",
       pg.is_visible("#tooltip") and "rescued" in pg.inner_text("#tooltip") and "chance" in pg.inner_text("#tooltip"))
    pg.locator("#pairs rect.pc").nth(cell).click(force=True)
    ok("clicking a cell sets baseline (column) and candidate (row)", S("ref") == "sync_d4_h8" and S("cand") == "naive_d4_h8")
    ok("the selected pair is marked in the overview", pg.locator("#pairs rect.cur").count() == 1)
    pg.set_viewport_size({"width": 1920, "height": 1080}); pg.wait_for_timeout(500)
    ok("A prints the difference in every cell when the cells are large enough, else in none", pg.locator("#pairs text.pv").count() in (0, 45))
    pg.set_viewport_size({"width": 1600, "height": 940}); pg.wait_for_timeout(500)
    ok("B names my latency on its axis, without a shaded band", pg.locator("#response rect.dband").count() == 0 and "my latency" in pg.inner_text("#response"))
    nfr = pg.evaluate(FRAMES)
    log.append(f"framed cells: {nfr}")
    ok(f"A frames are corrected over all {NCMP} compared pairs (FDR): {NFR} of the shown pairs at d = 4 framed in PushT, recomputed independently", nfr == NFR)
    pg.click("#pairControls .dseg button:has-text('d = 2')"); pg.wait_for_timeout(300)
    shown2 = pg.evaluate("[...document.querySelectorAll('#pairs rect.pc')].map(r=>{const q=d3.select(r).datum(); return [q.r,q.c]})")
    ok("choosing d = 2 shows only d = 2 (its 45 pairs), with its frames", {frozenset(x) for x in shown2} == SHOWN(2) and pg.evaluate(FRAMES) == len(SIG & SHOWN(2)))
    ok("choosing d = 2 carries the pair over (same strategies and h) and marks it, without a notice",
       S("ref").split("_")[1] in ("d0", "d2") and S("cand").split("_")[1] == "d2" and pg.locator("#pairs rect.cur").count() == 1 and "spans two latencies" not in pg.inner_text("#pairNote"))
    pg.evaluate("window.LagLens.update({ref:'sync_d0_h8', cand:'naive_d4_h8'})"); pg.wait_for_timeout(200)
    ok("a pair at another latency (here d0 → d4) moves A to that latency", S("dfocus") == 4 and pg.locator("#pairs rect.cur").count() == 1)
    pg.evaluate("window.LagLens.update({ref:'sync_d2_h8', cand:'sync_d4_h8'})"); pg.wait_for_timeout(200)
    ok("a pair across two latencies (d2 → d4) has no cell in A, and A says so", pg.locator("#pairs rect.cur").count() == 0 and "spans two latencies" in pg.inner_text("#pairNote"))
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h8', cand:'naive_d4_h8'})"); pg.wait_for_timeout(200)
    pg.click("#pairControls .dseg button:has-text('d = 4')"); pg.wait_for_timeout(300)
    ok("a pair across latencies keeps strategy and h, and d = 0 is compared only at the same h", pg.evaluate("""(()=>{const c=[...document.querySelectorAll('#pairs rect.pc')].map(r=>d3.select(r).datum());
      const P=(i)=>i.split('_'); return c.every(q=>{const a=P(q.r), b=P(q.c); return a[1]===b[1] || (a[2]===b[2] && (a[0]===b[0] || a[1]==='d0'))});})()"""))
    pg.evaluate("window.LagLens.update({ref:'sync_d2_h4', cand:'inpaint_d2_h4'})"); pg.evaluate("window.LagLens.update({cand:'inpaint_d4_h8'})"); pg.wait_for_timeout(200)
    ok("a candidate that would mix two causes is not refused: the baseline moves to its latency (same strategy and h), A follows and says so",
       S("cand") == "inpaint_d4_h8" and S("ref") == "sync_d4_h4" and S("dfocus") == 4 and "baseline moved to" in pg.inner_text("#pairNote")
       and pg.locator("#pairs rect.cur").count() == 1)
    ok("the header has no pair controls: no menus, no name chips, no swap (the pair is chosen in A)", pg.locator("#topbar select, #candName, #refName, #swapBtn").count() == 0)
    pg.evaluate("window.LagLens.update({seed:1003})"); pg.wait_for_timeout(200)
    ok("the notice is cleared by the next deliberate change (here: another start state)", "baseline moved to" not in pg.inner_text("#pairNote"))
    pg.evaluate("window.LagLens.update({cand:'inpaint_d4_h8'})"); pg.wait_for_timeout(200)
    pg.evaluate("window.LagLens.update({cand:'naive_d2_h8'})"); pg.wait_for_timeout(200)
    ok("a comparable choice clears the notice", S("cand") == "naive_d2_h8" and "not compared with the current" not in pg.inner_text("#pairNote"))
    pg.evaluate("window.LagLens.update({ref:'sync_d2_h4', cand:'inpaint_d2_h4'})"); pg.wait_for_timeout(300)
    keys = pg.evaluate("[...document.querySelectorAll('#response g.pm')].map(g=>{const p=d3.select(g).datum(); return p.strat+p.h})")
    ok("B draws only the baseline's and the candidate's series (their strategy and h), no other schedules and no dashed outlines",
       set(keys) == {"sync4", "inpaint4"} and pg.evaluate("[...document.querySelectorAll('#response g.pm path.sym')].filter(p=>p.getAttribute('stroke-dasharray')).length") == 0
       and pg.locator("#response circle.start").count() == 0)
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h8', cand:'naive_d4_h8'})"); pg.wait_for_timeout(200)
    pg.wait_for_timeout(300)
    # B follows A: 0 = the chosen baseline, every schedule re-compared against it
    zero = lambda: pg.evaluate("[...document.querySelectorAll('#response g.pm')].map(g=>d3.select(g).datum()).find(p=>p.id===window.LagLens.state.ref).v")
    ok("B puts the baseline chosen in A on the zero line", zero() == 0)
    v_before = pg.evaluate("d3.select([...document.querySelectorAll('#response g.pm')].find(g=>d3.select(g).datum().id==='naive_d4_h8')).datum().v")
    pg.evaluate("""[...document.querySelectorAll('#pairs rect.pc')].find(r=>{const q=d3.select(r).datum(); return q.r==='sync_d0_h8' && q.c==='naive_d4_h8'}).dispatchEvent(new MouseEvent('click',{bubbles:true}))"""); pg.wait_for_timeout(200)
    v_after = pg.evaluate("d3.select([...document.querySelectorAll('#response g.pm')].find(g=>d3.select(g).datum().id==='naive_d4_h8')).datum().v")
    ok("a latency-cost cell sets the lower latency as baseline, and B's values change with it", S("cand") == "naive_d4_h8" and S("ref") == "sync_d0_h8" and v_before != v_after)
    pg.locator("#pairs rect.pc").nth(cell).click(force=True)
    iv = pg.evaluate("""(()=>{const L=window.LagLens, ids=L.DATA.schedules.filter(s=>!s.replicate).map(s=>s.schedule); let n=0, bad=0;
      for(let i=0;i<ids.length;i++)for(let j=i+1;j<ids.length;j++){const r=L.adjustedInterval(ids[i],ids[j],null); if(!r) continue; n++; if((r.lo>0||r.hi<0)!==L.flips(ids[i],ids[j],null).sig) bad++;} return [n,bad];})()""")
    ok(f"the plausible range agrees with the frames for all {iv[0]} compared pairs (it misses 0 exactly when the pair is framed)", iv[0] == NCMP and iv[1] == 0)
    ok("B marks the candidate's distance to the baseline, with its 95 % interval as a band", pg.locator("#response g.rg").count() >= 1
       and pg.evaluate("[...document.querySelectorAll('#response rect.ci')].filter(r=>r.getAttribute('display')!=='none' && +r.getAttribute('height')>1).length") == 1)
    n = {sel: pg.locator(sel).count() for sel in ["#response g.pm", "#seedtable rect.c", "#seedtable g.db, #seedtable text.dconst", "#workspace g.wp", "#pairs rect.pc", "#timeline .bars rect", "#timeline .think rect"]}
    log.append(f"rendered marks: {n}")
    ok("all five views rendered (A matrix, B curves, C cells + dumbbells, D board, E tracks)", all(v > 0 for v in n.values()))

    # B: click = candidate, shift-click = baseline, tooltip with Δ vs baseline, legend hover
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h8', cand:'naive_d4_h8'})"); pg.wait_for_timeout(200)  # a d = 4 baseline, so the d = 4 target is comparable
    idx_of = lambda sid: pg.evaluate(f"[...document.querySelectorAll('#response g.pm')].findIndex(g=>d3.select(g).datum().id==={sid!r})")
    target = "sync_d0_h8"  # in the baseline's series, comparable with it (same strategy and h)
    marks = pg.locator("#response g.pm")
    # dispatched on the mark itself: dodged marks at one latency can overlap
    pg.evaluate(f"[...document.querySelectorAll('#response g.pm')][{idx_of(target)}].dispatchEvent(new MouseEvent('click',{{bubbles:true}}))"); pg.wait_for_timeout(200)
    ok("B click sets candidate", S("cand") == target)
    pg.evaluate(f"[...document.querySelectorAll('#response g.pm')][{idx_of('sync_d2_h8')}].dispatchEvent(new MouseEvent('click',{{bubbles:true, shiftKey:true}}))"); pg.wait_for_timeout(200)
    ok("B shift-click sets reference", S("ref") == "sync_d2_h8")
    ok("B shows each of the three runs of every drawn schedule as a small hollow mark (symbol = their mean)", pg.locator("#response g.pm g.re circle").count() == 3 * pg.locator("#response g.pm").count() > 0)
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h8', cand:'naive_d4_h8'})"); pg.wait_for_timeout(200)
    marks.nth(idx_of("naive_d4_h8")).locator("circle.hit").hover(force=True)
    ok("B tooltip gives the paired difference to the baseline", pg.is_visible("#tooltip") and "vs baseline:" in pg.inner_text("#tooltip"))
    pg.mouse.move(5, 5)
    ok("B's legend names only the pair's strategies and horizons",
       "Inpaint" not in pg.inner_text("#responseControls") and "Naive" in pg.inner_text("#responseControls") and "h4" not in pg.inner_text("#responseControls"))
    pg.evaluate("window.LagLens.update({ref:'naive_d4_h4', cand:'inpaint_d4_h4'})"); pg.wait_for_timeout(200)
    ok("without a sync series, B's async series start at d = 0 from one grey point (no latency: every strategy is the same)",
       pg.locator("#response circle.start").count() == 1 and pg.locator("#response g.pm").count() == 4)
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h8', cand:'naive_d4_h8'})"); pg.wait_for_timeout(200)

    # C: the chosen pair only; cell click opens a start state; dumbbells = largest jump; brush -> A, B
    pg.click("#seedControls .cseg button:has-text('Jump')"); pg.wait_for_timeout(250)
    ok("C names the cost it shows as a control, and with Success in the header it can be switched (here: Jump)", S("ccost") == "jump" and "mean per switch" in pg.inner_text("#seedtable")
       and pg.locator("#seedControls .cseg button.on").inner_text() == "Jump")
    ok("C shows the cost by outcome with an effect size (T4)", "paid more in" in pg.inner_text("#seedtable"))
    pg.click("#seedControls .cseg button:has-text('Outdated plan')"); pg.wait_for_timeout(250)
    ok("C shows a cost that varies per start state when the question is success (sync vs. async: outdated plan, not sync's fixed idle share)", "moved while a plan was computed" in pg.inner_text("#seedtable") and pg.locator("#seedControls .cseg button.on").inner_text() == "Outdated plan")
    v0 = pg.evaluate("d3.select(document.querySelector('#pairs rect.cur')).datum().v")
    pg.click("#metricSeg button:has-text('Jump')"); pg.wait_for_timeout(300)
    ok("the question in the header (Jump) changes A, B and C together", S("metric") == "jump_mean" and "mean per switch" in pg.inner_text("#seedtable")
       and "jump" in pg.inner_text("#responseNote") and "pays" in pg.inner_text("#pairNote")
       and pg.evaluate("d3.select(document.querySelector('#pairs rect.cur')).datum().v") != v0)
    ok("costs are described, not tested: no frames in A", pg.evaluate(FRAMES) == 0)
    # async d4 h11 runs every chunk to its end: its jump is undefined and must read n/a, never 0
    ref0, cand0 = S("ref"), S("cand")
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h11', cand:'naive_d4_h11'})"); pg.wait_for_timeout(400)
    ok("undefined jump (async d4 h11) reads n/a in A's cell and ranking, B's note and C, with no 0 drawn",
       pg.evaluate("d3.select(document.querySelector('#pairs rect.cur')).datum().v") is None
       and "n/a" in pg.inner_text("#responseNote") and "n/a" in pg.inner_text("#seedtable")
       and pg.evaluate("[...document.querySelectorAll('#pairs g.rank text.na')].length") == 2)
    pg.evaluate("window.LagLens.update({ref:'naive_d4_h11', cand:'inpaint_d4_h11'})"); pg.wait_for_timeout(400)
    ok("an undefined baseline jump: B says n/a instead of drawing against a zero line", "n/a for the baseline" in pg.inner_text("#responseNote"))
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h8', cand:'naive_d4_h8', metric:'success_rate'})"); pg.wait_for_timeout(250)
    ok("B's n/a message does not stay behind once the baseline has a value again", pg.locator("#response text.nabase").count() == 0)
    pg.evaluate(f"window.LagLens.update({{ref:'{ref0}', cand:'{cand0}'}})"); pg.wait_for_timeout(300)
    pg.click("#metricSeg button:has-text('Success')"); pg.wait_for_timeout(300)
    ok("back to success: frames return", pg.evaluate(FRAMES) == NFR)
    ok("C re-run cells: two narrow cells per schedule and start state", pg.locator("#seedtable rect.cr").count() == 2 * 2 * 30)
    ok("C shows two outcome cells (baseline, candidate) per start state", pg.locator("#seedtable rect.c").count() == 2 * 30)
    ok("C groups rows by baseline→candidate change", pg.locator("#seedtable g.band").count() >= 2)
    nz = pg.locator("#seedtable text.nz").count(); log.append(f"≈ marks: {nz}")
    ok("C marks the start states whose outcome is not the same in all runs (≈) and counts the flips that come back", nz > 0 and "come back in all 3 runs" in pg.inner_text("#seedNote"))

    pg.locator("#seedtable rect.c").nth(20).click()
    ok("C cell click selects seed", S("seed") is not None)
    pg.wait_for_timeout(400)
    ok("D opens the new start state at t = 0", S("t") == 0)
    pg.locator("#workspace text.split").click(); pg.wait_for_timeout(200)
    ok("the link beside D jumps to the moment that explains the pair", S("t") > 0)
    start = pg.evaluate("""(()=>{
      const ov=document.querySelector('#seedtable .brush .overlay'); const r=ov.getBoundingClientRect();
      for (const fy of [0.3, 0.2, 0.4, 0.5, 0.6]) for (let fx=0.05; fx<0.95; fx+=0.05) { const x=r.x+r.width*fx, y0=r.y+r.height*fy, y1=y0+r.height*0.25;
        const el=document.elementFromPoint(x,y0); if (el===ov || (el && el.classList.contains('hit') && el.closest('#seedtable'))) return [x,y0,x,y1]; }
      return null;})()""")
    pg.mouse.move(start[0], start[1]); pg.mouse.down(); pg.mouse.move(start[2], start[3], steps=6); pg.mouse.up()
    br = pg.evaluate("window.LagLens.state.brushed ? window.LagLens.state.brushed.size : 0")
    ok("C brush selects seeds (a drag over the dumbbell rows, which also show tooltips)", br > 0)
    ok("A and B recompute on the selected seeds (cross-filter)", "selected in C" in pg.inner_text("#responseNote") and "selected" in pg.inner_text("#pairNote"))
    ok("no significance frames on a selection made in C (circular)", pg.evaluate(FRAMES) == 0)
    dimmed = pg.evaluate("[...document.querySelectorAll('#seedtable rect.c')].filter(r=>+r.getAttribute('opacity')<0.5).length")
    ok("C rows outside the selection are dimmed", dimmed > 0 or br == 30)
    pg.keyboard.press("Escape"); ok("Esc clears seed selection", S("brushed") is None)
    pg.locator("#seedtable g.band").first.click(force=True)
    ok("C band header click selects its seeds", S("brushed") is not None)
    pg.keyboard.press("Escape"); pg.wait_for_timeout(200)
    bb = pg.locator("#seedtable g.band").first.bounding_box(); x, y = bb["x"] + bb["width"] * 0.03, bb["y"] + bb["height"] / 2
    pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(x + 5, y + 60, steps=8); pg.mouse.move(x + 5, y + 120, steps=8); pg.mouse.up(); pg.wait_for_timeout(300)
    ok("a drag that starts on a band header (even on its name) selects start states, without selecting page text",
       (pg.evaluate("window.LagLens.state.brushed ? window.LagLens.state.brushed.size : 0") > 0) and pg.evaluate("String(getSelection())") == "")
    pg.keyboard.press("Escape")
    pg.wait_for_timeout(500)
    saved = pg.evaluate("[window.LagLens.state.ref, window.LagLens.state.cand, window.LagLens.state.seed]")
    hb = pg.locator("#seedtable g.db rect.hit").nth(3).bounding_box()
    if hb: pg.mouse.move(hb["x"] + hb["width"] * 0.5, hb["y"] + hb["height"] / 2); pg.wait_for_timeout(150)
    ok("C's dumbbell rows show their tooltip", hb is not None and pg.is_visible("#tooltip") and "start state" in pg.inner_text("#tooltip"))
    pg.mouse.move(5, 5)
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h8', cand:'sync_d4_h11', metric:'success_rate', brushed:null})"); pg.wait_for_timeout(250)
    st_ = pg.evaluate("[...document.querySelectorAll('#response g.chk')].map(g=>[g.getAttribute('transform'), g.querySelector('text').textContent])")
    ok("B: the check-run stars of two horizons are nudged apart and share one label", len(st_) == 2 and st_[0][0] != st_[1][0] and sum(1 for x in st_ if x[1]) == 1)
    pg.evaluate(f"window.LagLens.update({{ref:'{saved[0]}', cand:'{saved[1]}', seed:{saved[2]}}})"); pg.wait_for_timeout(400)

    # D: player
    pg.click("#player button:has-text('▶ play')"); pg.wait_for_timeout(700); pg.click("#player button:has-text('pause')")
    ok("D play advances time", S("t") > 0)
    pg.keyboard.press("ArrowRight"); t1 = S("t"); pg.keyboard.press("ArrowLeft")
    ok("D keyboard stepping", S("t") == t1 - 1)
    pg.locator("#workspace .fan circle").first.hover(force=True)
    ok("D fan tooltip", pg.is_visible("#tooltip"))
    ok("D shows what the policy saw (outline at the picture time)", pg.locator("#workspace g.sn path.sb").count() >= 1)
    ok("D side cards say how outdated each plan is", "moved" in pg.inner_text("#workspace") or "idle" in pg.inner_text("#workspace"))
    ok("D overlays baseline and candidate on one board", pg.locator("#workspace g.board").count() == 1 and pg.locator("#workspace g.board g.wp").count() == 2)
    pg.locator("#workspace g.card").nth(1).hover()
    ok("D card hover shows that run alone", pg.evaluate("+document.querySelectorAll('#workspace g.wp')[0].getAttribute('opacity')") < 0.5
       or pg.evaluate("+document.querySelectorAll('#workspace g.wp')[1].getAttribute('opacity')") < 0.5)
    pg.mouse.move(5, 5)
    ok("E shows ordinary motion under the jumps and the final value of each run", pg.locator("#timeline path.mot").count() == 2 and pg.locator("#timeline text.fin").count() == 2)
    ok("D says why it opened where it did", pg.locator("#workspace text.split").count() == 1 and "t =" in pg.locator("#workspace text.split").text_content())

    # E: hover a chunk -> hoverChunk, brush window
    pg.locator("#timeline .bars rect").nth(3).hover()
    ok("E chunk hover links to D", S("hoverChunk") is not None)
    box = pg.locator("#timeline svg").bounding_box()
    y = box["y"] + box["height"] * 0.7
    pg.mouse.move(box["x"] + box["width"] * 0.35, y); pg.mouse.down()
    pg.mouse.move(box["x"] + box["width"] * 0.55, y, steps=6); pg.mouse.up()
    ok("E brush sets window", S("win") is not None)
    pg.keyboard.press("Escape"); pg.wait_for_timeout(200)
    lb = pg.locator("#timeline .bars rect").nth(5).bounding_box(); ly = lb["y"] + lb["height"] / 2
    pg.mouse.move(lb["x"] + 2, ly); pg.mouse.down(); pg.mouse.move(lb["x"] + box["width"] * 0.2, ly, steps=6); pg.mouse.up(); pg.wait_for_timeout(200)
    ok("a drag that starts on E's think/act lanes selects a time window too", S("win") is not None)
    ok("D draws brushed window path", pg.evaluate("document.querySelector('#workspace .pathWin').getAttribute('d')") is not None)
    pg.keyboard.press("Escape"); ok("Esc clears window", S("win") is None)

    # A's ranking strip, reset, resize, URL state
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h4', cand:'inpaint_d4_h4', dfocus:null, metric:'success_rate'})"); pg.wait_for_timeout(300)
    rk = pg.evaluate("""[...document.querySelectorAll('#pairs g.rr')].map(g=>{const r=d3.select(g).datum(); return [r.id, r.mean, r.runs.length, g.querySelector('text.db')?.textContent]})""")
    best = max(rk, key=lambda x: x[1])
    ok("A's ranking column shows the 9 schedules at the pair's latency (d = 4) on the matrix rows, each with its 3 runs, and names the best by the mean",
       len(rk) == 9 and all(x[0].split("_")[1] == "d4" and x[2] == 3 for x in rk) and best[3] == "best" and sum(x[3] == "best" for x in rk) == 1)
    pg.locator("#pairs g.rr").nth(1).click(force=True); pg.wait_for_timeout(200)
    ok("a row of the ranking sets the candidate", S("cand") == rk[1][0] and S("ref") == "sync_d4_h4")
    pg.evaluate("[...document.querySelectorAll('#pairs g.rr')].find(g=>d3.select(g).datum().id==='sync_d4_h4').dispatchEvent(new MouseEvent('click',{bubbles:true}))"); pg.wait_for_timeout(200)
    ok("the baseline's own ranking row swaps the pair instead of comparing a schedule with itself", S("ref") == rk[1][0] and S("cand") == "sync_d4_h4")
    pg.evaluate("window.LagLens.update({ref:'sync_d0_h8', cand:'sync_d4_h8'})"); pg.wait_for_timeout(200)
    pg.evaluate("[...document.querySelectorAll('#pairs g.rr')].find(g=>d3.select(g).datum().id==='naive_d4_h4').dispatchEvent(new MouseEvent('click',{bubbles:true}))"); pg.wait_for_timeout(200)
    ok("a ranking row never dead-ends: with a baseline it cannot be compared with, the baseline moves to its latency", S("cand") == "naive_d4_h4" and S("ref") == "sync_d4_h8")
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h4', cand:'inpaint_d4_h4'})"); pg.wait_for_timeout(200)
    pg.evaluate("[...document.querySelectorAll('#response g.pm')].find(g=>d3.select(g).datum().id==='inpaint_d2_h4').dispatchEvent(new MouseEvent('click',{bubbles:true}))"); pg.wait_for_timeout(200)
    ok("a point in B at another latency becomes the candidate, the baseline follows to that latency", S("cand") == "inpaint_d2_h4" and S("ref") == "sync_d2_h4")
    pg.evaluate("window.LagLens.update({dfocus:2})"); pg.wait_for_timeout(200)
    ok("the ranking follows 'my latency'", all("_d2_" in pg.evaluate("[...document.querySelectorAll('#pairs g.rr')].map(g=>d3.select(g).datum().id)")[i] for i in range(9)))
    pg.evaluate("window.LagLens.update({dfocus:null})")
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h8', cand:'naive_d4_h8'})")
    pg.click("#pairControls button.swap"); pg.wait_for_timeout(200)
    ok("⇄ swap exchanges baseline and candidate; A marks the same cell, dashed, and says it is seen the other way round",
       S("ref") == "naive_d4_h8" and S("cand") == "sync_d4_h8" and pg.locator("#pairs rect.cur[stroke-dasharray]").count() == 1 and "swapped" in pg.inner_text("#pairNote"))
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h4', cand:'inpaint_d4_h4', dfocus:2})"); pg.wait_for_timeout(300)
    vis = pg.evaluate("[...document.querySelectorAll('#response g.sl')].filter(g=>+g.getAttribute('opacity')>0).map(g=>d3.select(g).datum().k)")
    ok("B draws lines only for the baseline's and the candidate's series", sorted(vis) == ["inpaint4", "sync4"])
    pg.evaluate("window.LagLens.update({brushed: new Set([1000,1001,1002,1003,1004])})"); pg.wait_for_timeout(300)
    ok("A's ranking follows a selection made in C (and is not tested on it)", "5 selected" in pg.inner_text("#pairs") and pg.locator("#pairs g.rr rect.tie").count() == 0)
    pg.evaluate("window.LagLens.update({brushed: null})"); pg.wait_for_timeout(200)
    ok("A's note never covers the matrix (d = 2 with the pair at d = 4)", pg.evaluate("document.querySelector('#pairs svg').getBoundingClientRect().bottom <= document.querySelector('#pairNote').getBoundingClientRect().top + 1"))
    pg.click("#resetBtn"); ok("reset", S("ref") == "sync_d4_h4" and S("cand") == "inpaint_d4_h4" and S("metric") == "success_rate")
    pg.set_viewport_size({"width": 1366, "height": 800}); pg.wait_for_timeout(500)
    ok("survives resize", pg.locator("#seedtable rect.c").count() > 0)
    pg.goto(f"http://127.0.0.1:{port}/index.html?noguide&ref=naive_d4_h4&cand=inpaint_d4_h4&seed=1017&t=160&sel=1000,1001")
    pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000)
    ok("URL state restores R, C, seed, t and selection", S("ref") == "naive_d4_h4" and S("seed") == 1017 and S("t") == 160
       and pg.evaluate("window.LagLens.state.brushed.size") == 2)

    # every run is replayable: a narrow (re-run) cell in C replays that run in D and E
    # seed 1017: naive d4 h4 fails in run 0 but succeeds in re-run 1 (episodes.csv)
    pg.evaluate("""(()=>{const el=[...document.querySelectorAll('#seedtable rect.cr')].find(r=>{const d=d3.select(r).datum(); return d.seed===1017 && d.i===0 && d.q===0}); el.dispatchEvent(new MouseEvent('click',{bubbles:true}))})()""")
    pg.wait_for_function("window.LagLens.state.run === 1", timeout=5000); pg.wait_for_timeout(500)
    ok("a re-run cell in C replays that run in D and E", "run 1" in pg.inner_text("#seedLabel")
       and pg.locator("#runSeg button.on").inner_text() == "1"
       and pg.evaluate("window.LagLens.DATA.runs.has('naive_d4_h4_r1') && window.LagLens.DATA.runs.has('inpaint_d4_h4_r1')")
       and pg.locator("#seedtable rect.runsel").count() == 2)
    ok("D's card shows the replayed run's outcome (naive d4 h4, seed 1017: ✗ in run 0, ✓ in re-run 1)",
       pg.evaluate("[...document.querySelectorAll('#timeline text')].some(t=>t.textContent.startsWith('baseline ✓'))"))
    pg.click("#runSeg button:has-text('0')"); pg.wait_for_timeout(500)
    ok("D's run switch goes back to run 0", S("run") == 0 and pg.evaluate("[...document.querySelectorAll('#timeline text')].some(t=>t.textContent.startsWith('baseline ✗'))"))

    # regressions from the bug hunt
    errs_before = len(console_errs) if "console_errs" in dir() else 0
    for q in ["seed=99999", "seed=abc", "t=-5", "win=abc", "win=200,100", "sel=99999", "ref=sync_d4_h4&cand=sync_d4_h4", "ref=sync_d4_h11_r1&cand=naive_d4_h11"]:
        pe = []
        pg.on("pageerror", lambda e: pe.append(str(e)))
        pg.goto(f"http://127.0.0.1:{port}/index.html?noguide&{q}")
        pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000); pg.wait_for_timeout(300)
        okq = not pe and S("ref") != S("cand") and "_r" not in S("ref") and "n/a for the baseline" not in pg.inner_text("#responseNote")
        ok(f"odd URL value is ignored safely: {q}", okq)
    pg.goto(f"http://127.0.0.1:{port}/index.html?noguide&ref=sync_d4_h4&cand=sync_d4_h8")
    pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000); pg.wait_for_timeout(300)
    pg.evaluate("[...document.querySelectorAll('#response g.pm')].find(g=>d3.select(g).datum().id==='sync_d0_h8').dispatchEvent(new MouseEvent('click',{bubbles:true}))"); pg.wait_for_timeout(250)
    ok("a d = 0 point in B becomes the no-latency baseline of a schedule A can show (never a d0–d0 pair)", S("ref") == "sync_d0_h8" and "_d0_" not in S("cand") and pg.locator("#pairs rect.cur").count() == 1)
    pg.locator("#pairControls button.swap").focus(); r0 = S("ref"); pg.keyboard.press(" "); pg.wait_for_timeout(250)
    ok("Space on a focused button presses it and does not start the replay", S("ref") != r0 and pg.locator("#player button:has-text('pause')").count() == 0)
    pg.evaluate("window.LagLens.update({win:[200, 299]})"); pg.wait_for_timeout(200)
    pg.click("#player button:has-text('▶ play')"); pg.wait_for_timeout(3000)
    ok("playing a window that reaches the end stops at the episode's last step", S("t") <= pg.evaluate("+document.querySelector('#player input').max"))
    if pg.locator("#player button:has-text('pause')").count(): pg.click("#player button:has-text('pause')")
    pg.keyboard.press("Escape")
    pg.set_viewport_size({"width": 1280, "height": 720}); pg.wait_for_timeout(500)
    ok("at 1280 px D's run switch is inside the window", pg.evaluate("document.querySelector('#runSeg').getBoundingClientRect().right <= innerWidth"))
    pg.set_viewport_size({"width": 1600, "height": 940}); pg.wait_for_timeout(400)
    # a slow replay file must not overwrite a pair chosen after it was requested
    import time as _t
    def _slow(route):
        _t.sleep(1.2); route.continue_()
    pg.route("**/runs/naive_d4_h11.json", _slow)
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h11', cand:'naive_d4_h11'})"); pg.wait_for_timeout(60)
    pg.evaluate("window.LagLens.update({ref:'sync_d4_h4', cand:'inpaint_d4_h4'})"); pg.wait_for_timeout(2500)
    n_ok = pg.evaluate("""(async()=>{const L=window.LagLens, s=L.state.seed; const [a,b]=await Promise.all([L.DATA.runs.get('sync_d4_h4'), L.DATA.runs.get('inpaint_d4_h4')]);
      return Math.max(a.bySeed.get(s).n, b.bySeed.get(s).n) - 1 === +document.querySelector('#player input').max;})()""")
    ok("a replay file that arrives late does not overwrite the newer pair in D and E", n_ok)
    pg.unroute("**/runs/naive_d4_h11.json")
    pg.goto(f"http://127.0.0.1:{port}/index.html?noguide&ref=naive_d4_h4&cand=inpaint_d4_h4&seed=1017&t=160&sel=1000,1001")
    pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000); pg.wait_for_timeout(300)

    # task switch: Catch the ball reloads all four views with its own data (same schedules and seeds)
    pg.click("#taskSeg button:has-text('Catch the ball')")
    pg.wait_for_function("window.LagLens.state.task === 'catch' && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000)
    pg.wait_for_timeout(600)
    ok("task switch loads Catch the ball", pg.evaluate("window.LagLens.DATA.task") == "catch" and S("ref") == "naive_d4_h4")
    ok("Catch: D draws the ball and no T", pg.locator("#workspace g.block circle").count() == 2 and pg.locator("#workspace g.block path.bl").count() == 0 and pg.locator("#workspace path.gl").count() == 0)
    ok("Catch: E shows the pusher–ball distance", "pusher–ball distance" in pg.inner_text("#timeline"))
    ok("Catch: D cards give the distance to the ball", "distance to ball" in pg.inner_text("#workspace"))
    ok("Catch: B shows the three runs of every drawn schedule as small hollow marks", pg.locator("#response g.pm g.re circle").count() == 3 * pg.locator("#response g.pm").count() > 0)
    ok("Catch: C shows two narrow re-run cells per schedule and start state", pg.locator("#seedtable rect.cr").count() == 2 * 2 * 30)
    ok("Catch: C marks start states whose outcome is not the same in all runs (≈) and counts the flips that come back",
       pg.locator("#seedtable text.nz").count() > 0 and "come back in all 3 runs" in pg.inner_text("#seedNote"))
    pg.click("#taskSeg button:has-text('PushT')")
    pg.wait_for_function("window.LagLens.state.task === 'pusht' && document.querySelectorAll('#workspace g.block path.bl').length == 2", timeout=30000)
    ok("task switch back to PushT (T-goal and T-block again, no ball)", pg.evaluate("window.LagLens.DATA.task") == "pusht"
       and pg.locator("#workspace path.gl").count() == 1 and pg.locator("#workspace g.block circle").count() == 0)
    pg.goto(f"http://127.0.0.1:{port}/index.html?noguide&task=catch&ref=sync_d4_h4&cand=inpaint_d4_h4")
    pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000)
    ok("URL ?task=catch opens the Catch data", pg.evaluate("window.LagLens.DATA.task") == "catch")
    # the address bar follows the state, and reloading it restores the same view
    pg.evaluate("window.LagLens.update({seed: 1012, metric: 'jump_mean', run: 2, brushed: new Set([1003, 1001])})")
    pg.wait_for_timeout(700)
    u = pg.url
    ok("the address bar follows the state (task, pair, show, start state, run, selection)",
       all(x in u for x in ("task=catch", "ref=sync_d4_h4", "cand=inpaint_d4_h4", "show=jump_mean", "seed=1012", "run=2", "sel=1001,1003")))
    pg.goto(u); pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000)
    ok("reloading that address restores the view", S("seed") == 1012 and S("metric") == "jump_mean" and S("run") == 2
       and pg.evaluate("[...window.LagLens.state.brushed].sort().join()") == "1001,1003")
    # closing the guide after its last step returns the page to where it was (laptop layout scrolls)
    pg.set_viewport_size({"width": 1366, "height": 768})
    pg.goto(f"http://127.0.0.1:{port}/index.html?noguide"); pg.wait_for_function("window.LagLens", timeout=30000); pg.wait_for_timeout(500)
    pg.evaluate("window.scrollTo(0, 0)"); pg.click("#helpBtn")
    for _ in range(12):
        if pg.locator("#guide").is_hidden(): break
        pg.click("#guideNext"); pg.wait_for_timeout(120)
    ok("closing the guide scrolls the page back to where it was", pg.evaluate("scrollY") == 0 and pg.locator("#guide").is_hidden())
    # laptop layout: header, D and E stay on screen while C is scrolled into view and a row is clicked
    pg.locator("#pC").scroll_into_view_if_needed(); pg.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)"); pg.wait_for_timeout(300)
    row = pg.locator("#seedtable rect.c").nth(5); row.click(); pg.wait_for_timeout(400)
    box = lambda sel: pg.evaluate(f"(() => {{ const r = document.querySelector('{sel}').getBoundingClientRect(); return [r.top, r.bottom]; }})()")
    ok("1366×768, scrolled to C: the header, D and E are all inside the window",
       pg.evaluate("scrollY") > 400 and box("#topbar")[0] == 0 and all(0 <= box(s)[0] and box(s)[1] <= 768 for s in ("#pD", "#pE")))
    pg.set_viewport_size({"width": 1600, "height": 940})
    # choosing a pair opens D and E on a start state that shows the pair's difference
    pg.goto(f"http://127.0.0.1:{port}/index.html?noguide&ref=naive_d4_h4&cand=inpaint_d4_h4&seed=1005")
    pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000)
    pg.evaluate("window.LagLens.update({ref: 'sync_d4_h4', cand: 'inpaint_d4_h4'})"); pg.wait_for_timeout(500)
    sd = S("seed")
    oc = pg.evaluate(f"[window.LagLens.DATA.ep.get('sync_d4_h4').get({sd}).success, window.LagLens.DATA.ep.get('inpaint_d4_h4').get({sd}).success]")
    ok("a new pair whose candidate is better opens on a start state the candidate wins (run 0)", oc == [0, 1] and S("run") == 0)
    pg.evaluate("window.LagLens.update({ref: 'inpaint_d4_h4', cand: 'sync_d4_h4'})"); pg.wait_for_timeout(300)
    ok("⇄ swap keeps the start state", S("seed") == sd)
    # a click inside E's brushed window moves the cursor there and keeps the window
    pg.goto(f"http://127.0.0.1:{port}/index.html?noguide&ref=naive_d4_h4&cand=inpaint_d4_h4&seed=1018&t=194&win=194,224")
    pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000)
    pg.wait_for_timeout(600)
    pg.locator("#pE").scroll_into_view_if_needed(); pg.wait_for_timeout(300)
    bx = pg.locator("#timeline g.brush rect.selection").bounding_box()
    pg.mouse.click(bx["x"] + bx["width"] * 0.6, bx["y"] + bx["height"] * 0.5); pg.wait_for_timeout(500)
    ok("a click inside E's window moves the cursor there and keeps the window", 205 <= S("t") <= 216 and S("win") == [194, 224])
    pt = pg.evaluate("""() => { const s = document.querySelector('#timeline g.brush rect.selection').getBoundingClientRect();
      const m = [...document.querySelectorAll('#timeline .think rect, #timeline .bars rect')].map(e => e.getBoundingClientRect())
        .find(b => b.width > 0 && b.left + b.width / 2 > s.left + s.width * 0.2 && b.left + b.width / 2 < s.right - s.width * 0.2);
      return m ? [m.left + m.width / 2, m.top + m.height / 2] : null; }""")
    if pt: pg.mouse.click(pt[0], pt[1]); pg.wait_for_timeout(500)
    ok("a click on a lane mark inside E's window also keeps the window", pt is not None and S("win") == [194, 224])
    # regression guards from the final review: A prints every value at common window sizes (a maximised
    # browser on a 1080p screen is ~940 px high), no value spills out of its cell, and E's labels never overlap
    overlap = """(sels) => { const groups = sels === 'lanes' ? [...document.querySelectorAll('#timeline g.lane')].map(g => [...g.querySelectorAll(':scope > text')])
        : [[...document.querySelectorAll(sels)]];
      return groups.some(els => { const bs = els.filter(e => e.textContent.trim()).map(e => e.getBoundingClientRect());
      for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) { const p = bs[i], q = bs[j];
        if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) return true; } return false; }); }"""
    for (vw, vh) in [(1920, 1080), (1920, 1000), (1920, 940), (1707, 830), (1680, 1000), (1366, 768), (1280, 720), (2560, 1300)]:
        for show in ("success_rate", "jump_mean"):
            pg.set_viewport_size({"width": vw, "height": vh})
            pg.goto(f"http://127.0.0.1:{port}/index.html?ref=naive_d4_h4&cand=inpaint_d4_h4&seed=1018&show={show}")
            pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000)
            pg.wait_for_timeout(500)
            n, spill = pg.evaluate("""() => { const cs = +document.querySelector('#pairs rect.pc').getAttribute('width');
              const v = [...document.querySelectorAll('#pairs text.pv')]; return [v.length, v.some(t => t.getComputedTextLength() > cs)]; }""")
            ok(f"{vw}×{vh}, {show}: A prints all {n} cell values inside their cells", n == 45 and not spill)
        pg.goto(f"http://127.0.0.1:{port}/index.html?ref=naive_d4_h4&cand=inpaint_d4_h4&seed=1018")
        pg.wait_for_function("window.LagLens && document.querySelectorAll('#timeline svg .bars rect').length > 5", timeout=30000)
        pg.wait_for_timeout(500)
        ok(f"{vw}×{vh}: E's lane labels and axis labels do not overlap",
           pg.locator("#timeline g.lane").count() == 2 and not pg.evaluate(overlap, "lanes")
           and not pg.evaluate(overlap, "#timeline .yt, #timeline .yax text"))
    ok("D's jump-to link looks like a link", pg.evaluate("getComputedStyle(document.querySelector('#workspace text.split')).textDecorationLine") == "underline")
    pg.click("#helpBtn")
    for _ in range(5): pg.click("#guideNext"); pg.wait_for_timeout(80)
    ok("guide step D explains the start and the link in separate sentences",
       pg.inner_text("#guideTitle").startswith("D") and "explains the pair. Lines:" in pg.inner_text("#guideBody"))
    b.close()
srv.shutdown()

log.append(f"console errors/warnings: {len(errors)}")
log += [f"   {e}" for e in errors]
log.append("RESULT: " + ("PASS" if not fails and not errors else f"FAIL ({len(fails)} checks, {len(errors)} console)"))
text = "\n".join(log)
print(text)
(ROOT / "docs" / "ui_test_output.txt").write_text(text + "\n")
sys.exit(0 if not fails and not errors else 1)
