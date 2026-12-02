"""Fill report/report.template.html with numbers from the dataset, render report.pdf (A4) with
headless Chromium and check the 5-page limit.

  LD_LIBRARY_PATH=~/chromelibs/root/usr/lib/x86_64-linux-gnu ~/infovis-venv/bin/python scripts/build_report.py
"""
import csv, itertools, json, math, statistics as st, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
from build_slides import tokens  # noqa: E402


D = ROOT / "src" / "data"
TASK_CSV = {"pusht": D / "episodes.csv", "catch": D / "catch" / "episodes.csv"}
TASK_RUNS = {"pusht": D / "runs", "catch": D / "catch" / "runs"}
STRATS, HS = ("sync", "naive", "inpaint"), (4, 8, 11)


def load(task):
    ep = {}
    for r in csv.DictReader(open(TASK_CSV[task])):
        ep.setdefault(r["schedule"], {})[int(r["seed"])] = r
    return ep


def parse(sid):
    a = sid.split("_")
    return a[0], int(a[1][1:]), int(a[2][1:])


def comparable(a, b):
    """The interface's rule (src/js/data.js): same latency; or the same h and (same strategy or one side at d = 0)."""
    (sa, da, ha), (sb, db, hb) = parse(a), parse(b)
    return a != b and (da == db or (ha == hb and (sa == sb or da == 0 or db == 0)))


def flips(ep, a, b):
    """(rescued, lost): start states where b succeeds and a fails, and the reverse (run 0)."""
    A, B = ep[a], ep[b]
    return (sum(A[s]["success"] == "0" and B[s]["success"] == "1" for s in A),
            sum(A[s]["success"] == "1" and B[s]["success"] == "0" for s in A))


def mcnemar(g, l):
    n = g + l
    return 1.0 if n == 0 else min(1.0, 2 * sum(math.comb(n, i) for i in range(min(g, l) + 1)) / 2 ** n)


def fdr(ep):
    """Exact McNemar on run 0 + Benjamini-Hochberg over the comparable pairs, as in view A."""
    base = sorted(s for s in ep if s[-3:-1] != "_r")
    pairs = [(a, b) for a, b in itertools.combinations(base, 2) if comparable(a, b)]
    ps = [mcnemar(*flips(ep, a, b)) for a, b in pairs]
    m, order, q, run = len(ps), sorted(range(len(ps)), key=lambda i: ps[i]), [0.0] * len(ps), 1.0
    for rank in range(m, 0, -1):
        i = order[rank - 1]; run = min(run, ps[i] * m / rank); q[i] = run
    return base, pairs, {pairs[i]: q[i] for i in range(m)}


def mean3(ep, sid, k="success"):
    """mean over run 0 and the two re-runs (what the ranking strip in A sorts by)"""
    v = [float(r[k]) for x in (sid, sid + "_r1", sid + "_r2") for r in ep[x].values() if r[k] != ""]
    return sum(v) / len(v)


def rerun_flips(ep, sid):
    return [sum(ep[sid][s]["success"] != ep[sid + r][s]["success"] for s in ep[sid]) for r in ("_r1", "_r2")]


def h_svg(eps):
    """Success at d = 4 against the horizon h, one panel per task: mean of the three runs (mark) and the
    range of the three runs (thin bar); sync at d = 0 (no latency) as a grey reference."""
    W, Hh, ml, mt, pw, ph, gap = 420, 168, 34, 22, 172, 108, 32
    col = {"sync": "#0072B2", "naive": "#CC79A7", "inpaint": "#009E73"}
    o = [f'<svg viewBox="0 0 {W} {Hh}" width="{W}" height="{Hh}" font-size="10.5" font-family="Ubuntu Sans, Ubuntu, DejaVu Sans">']
    for k, (task, name) in enumerate([("pusht", "PushT"), ("catch", "Catch the ball")]):
        ep, x0 = eps[task], ml + k * (pw + gap)
        X = lambda h: x0 + 14 + (h - 4) / 7 * (pw - 28)
        Y = lambda v: mt + ph - v * ph
        o.append(f'<text x="{x0 + pw / 2}" y="12" text-anchor="middle" font-weight="bold" font-size="11.5">{name}</text>')
        for v in (0, 0.5, 1):
            o.append(f'<line x1="{x0}" x2="{x0 + pw}" y1="{Y(v)}" y2="{Y(v)}" stroke="#e3e3e8"/>')
            if k == 0:
                o.append(f'<text x="{x0 - 4}" y="{Y(v) + 3.5}" text-anchor="end" fill="#666">{v * 100:.0f}%</text>')
        for h in HS:
            o.append(f'<text x="{X(h)}" y="{mt + ph + 13}" text-anchor="middle" fill="#666">{h}</text>')
        ref = [(X(h), Y(mean3(ep, f"sync_d0_h{h}"))) for h in HS]
        o.append('<polyline points="' + " ".join(f"{x:.1f},{y:.1f}" for x, y in ref) + '" fill="none" stroke="#9a9aa2" stroke-width="1.4" stroke-dasharray="4 3"/>')
        if k == 1:
            o.append(f'<text x="{ref[0][0] - 4}" y="{ref[0][1] - 5}" fill="#77777f" font-size="9.5">d = 0</text>')
        for j, st_ in enumerate(STRATS):
            dx = (j - 1) * 4.5
            pts = []
            for h in HS:
                sid = f"{st_}_d4_h{h}"
                rr = [sum(int(r["success"]) for r in ep[x].values()) / len(ep[x]) for x in (sid, sid + "_r1", sid + "_r2")]
                x, y = X(h) + dx, Y(mean3(ep, sid))
                o.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{Y(min(rr)):.1f}" y2="{Y(max(rr)):.1f}" stroke="{col[st_]}" stroke-width="1.2" stroke-opacity="0.55"/>')
                pts.append((x, y))
            o.append('<polyline points="' + " ".join(f"{x:.1f},{y:.1f}" for x, y in pts) + f'" fill="none" stroke="{col[st_]}" stroke-width="1.8"/>')
            for x, y in pts:
                if st_ == "sync":
                    o.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3.5" fill="{col[st_]}" stroke="#fff"/>')
                elif st_ == "naive":
                    o.append(f'<rect x="{x - 3.2:.1f}" y="{y - 3.2:.1f}" width="6.4" height="6.4" fill="{col[st_]}" stroke="#fff"/>')
                else:
                    o.append(f'<rect x="{x - 3:.1f}" y="{y - 3:.1f}" width="6" height="6" fill="{col[st_]}" stroke="#fff" transform="rotate(45 {x:.1f} {y:.1f})"/>')
    lx = ml
    for st_, lab in (("sync", "● sync"), ("naive", "■ naive"), ("inpaint", "◆ inpaint")):
        o.append(f'<text x="{lx}" y="{Hh - 4}" fill="{col[st_]}" font-weight="bold">{lab}</text>'); lx += 56
    o.append(f'<text x="{lx + 4}" y="{Hh - 4}" fill="#666">at d = 4 · - - sync d = 0 · execution horizon h →</text></svg>')
    return "".join(o)


def k3(ep, sid, seed):
    """successes of a schedule in one start state over its three runs (0-3)"""
    return sum(int(ep[sid + x][seed]["success"]) for x in ("", "_r1", "_r2"))


def signflip(diffs):
    """exact two-sided sign-flip (paired permutation) test on per-start-state differences"""
    dist = {0: 1}
    for d in diffs:
        if not d:
            continue
        nd = {}
        for s_, c in dist.items():
            for v in (s_ + d, s_ - d):
                nd[v] = nd.get(v, 0) + c
        dist = nd
    obs = abs(sum(diffs))
    return sum(c for s_, c in dist.items() if abs(s_) >= obs) / sum(dist.values())


def test3(ep, a, b):
    """the test of view A: b vs. a over all three runs; (better, worse, net successes of 90, p)"""
    diffs = [k3(ep, b, s) - k3(ep, a, s) for s in ep[a]]
    return sum(d > 0 for d in diffs), sum(d < 0 for d in diffs), sum(diffs), signflip(diffs)


def fdr3(ep):
    """view A's frames: the three-run test + Benjamini-Hochberg over the comparable pairs"""
    base = sorted(s for s in ep if s[-3:-1] != "_r")
    pairs = [(a, b) for a, b in itertools.combinations(base, 2) if comparable(a, b)]
    ps = [test3(ep, a, b)[3] for a, b in pairs]
    m, order, q, run = len(ps), sorted(range(len(ps)), key=lambda i: ps[i]), [0.0] * len(ps), 1.0
    for rank in range(m, 0, -1):
        i = order[rank - 1]; run = min(run, ps[i] * m / rank); q[i] = run
    return base, pairs, {pairs[i]: q[i] for i in range(m)}


def adj_interval(ep, a, b):
    """The interval the interface draws (pairs.adjustedInterval): the shifts that the exact sign-flip test
    does not reject at the Benjamini-Hochberg level 0.05 R / m, so it excludes 0 exactly when the pair is
    framed. Returns (mean, lo, hi) in percentage points of success, candidate b minus baseline a."""
    _, pairs, q = fdr3(ep)
    m, R = len(pairs), sum(v < 0.05 for v in q.values())
    lvl = 0.05 * max(R, 1) / m
    d = [k3(ep, b, s) - k3(ep, a, s) for s in ep[a]]
    n, A0 = len(d), sum(d)
    dist = {(0, 0): 1}
    for x in d:
        nd = {}
        for (aa, bb), c in dist.items():
            for sgn in (1, -1):
                k_ = (aa + sgn * x, bb + sgn); nd[k_] = nd.get(k_, 0) + c
        dist = nd
    tot = sum(dist.values())
    def p_at(delta):
        obs = abs(A0 / 3 - n * delta) - 1e-9
        return sum(c for (aa, bb), c in dist.items() if abs(aa / 3 - delta * bb) >= obs) / tot
    mean, step = A0 / 3 / n, 0.0025
    lo = hi = mean
    k_ = 0
    while mean - 0.7 + k_ * step <= mean + 0.7:
        dl = mean - 0.7 + k_ * step; k_ += 1
        if p_at(dl) > lvl: lo, hi = min(lo, dl), max(hi, dl)
    lo, hi = lo - step / 2, hi + step / 2
    if p_at(0) > lvl: lo, hi = min(lo, 0), max(hi, 0)
    elif mean > 0: lo = max(lo, 0.0005)
    else: hi = min(hi, -0.0005)
    return 100 * mean, 100 * lo, 100 * hi


def three_run_tokens(eps):
    """The findings, stated on all three runs (as A frames them); the build stops if a stated pattern fails."""
    t = {}
    sgn = lambda v: f"+{v}" if v > 0 else f"−{-v}" if v < 0 else "±0"
    # differences are reported in percentage points of success (as A's cells and B's labels show them):
    # net successes over 30 start states × 3 runs, × 100 / 90
    for task, P in (("pusht", "P"), ("catch", "C")):
        ep = eps[task]
        base, pairs, q = fdr3(ep)
        Q = lambda a, b: q.get((a, b), q.get((b, a)))
        sig = [p_ for p_ in pairs if q[p_] < 0.05]
        t[f"{P}_NSIG3"] = len(sig)
        t[f"{P}_NSIG0"] = sum(v < 0.05 for v in fdr(ep)[2].values())
        t[f"{P}_UNFRAMED3"] = len(pairs) - len(sig)
        net = lambda a, b: test3(ep, a, b)[2]
        pts = lambda v: sgn(round(100 * v / (3 * len(ep[base[0]]))))
        for h in HS:
            for d in (2, 4):  # what latency costs sync
                t[f"{P}_W{d}_{h}"], t[f"{P}_W{d}Q_{h}"] = pts(net(f"sync_d0_h{h}", f"sync_d{d}_h{h}")), Q(f"sync_d0_h{h}", f"sync_d{d}_h{h}")
            for c in ("naive", "inpaint"):  # async at d = 4 against no latency
                t[f"{P}_{c[0].upper()}0_{h}"], t[f"{P}_{c[0].upper()}0Q_{h}"] = pts(net(f"sync_d0_h{h}", f"{c}_d4_h{h}")), Q(f"sync_d0_h{h}", f"{c}_d4_h{h}")
        # plans are equally old for every strategy at equal d and h
        stale = {c: mean3(ep, f"{c}_d4_h4", "staleness_mean") for c in STRATS}
        assert max(stale.values()) - min(stale.values()) < 0.1, stale
        t[f"{P}_STALE44"] = f"{st.mean(stale.values()):.1f}"
        # same latency and h, other strategy: framed pairs at h >= 8
        same = [p_ for p_ in pairs if parse(p_[0])[1:] == parse(p_[1])[1:] and parse(p_[0])[2] >= 8 and parse(p_[0])[1] > 0]
        t[f"{P}_SAME8_N"], t[f"{P}_SAME8_SIG"] = len(same), sum(q[p_] < 0.05 for p_ in same)
        t[f"{P}_SIG_H4"] = sum(any(parse(x)[2] == 4 for x in p_) for p_ in sig)
        # async below sync without latency (same h): which ones are framed
        below = [p_ for p_ in pairs if any(x.startswith("sync_d0") for x in p_) and any(parse(x)[0] != "sync" for x in p_)
                 and q[p_] < 0.05 and net(*sorted(p_, key=lambda x: not x.startswith("sync_d0"))) < 0]
        t[f"{P}_BELOW"] = [next(x for x in p_ if not x.startswith("sync_d0")) for p_ in below]
        # naive vs. inpaint (mean of three runs) at every latency > 0 and h
        t[f"{P}_NGEI"] = sum(mean3(ep, f"naive_d{d}_h{h}") >= mean3(ep, f"inpaint_d{d}_h{h}") for d in (2, 4) for h in HS)
        t[f"{P}_NI_SIG"] = sum(Q(f"naive_d{d}_h{h}", f"inpaint_d{d}_h{h}") < 0.05 for d in (2, 4) for h in HS)
        t[f"{P}_NI44"], t[f"{P}_NI44Q"] = pts(net("naive_d4_h4", "inpaint_d4_h4")), Q("naive_d4_h4", "inpaint_d4_h4")
        # the waiting cost per run (run 0, re-run 1, re-run 2) at h = 8
        t[f"{P}_W8_RUNS"] = [round(100 * (sum(int(r["success"]) for r in ep[f"sync_d4_h8{x}"].values()) - sum(int(r["success"]) for r in ep[f"sync_d0_h8{x}"].values())) / 30) for x in ("", "_r1", "_r2")]
        t[f"{P}_W8_R0"] = flips(ep, "sync_d0_h8", "sync_d4_h8")
        # ranking strip at d = 4: schedules not distinguishable from the best (as the bar in A marks them)
        at4 = sorted((f"{c}_d4_h{h}" for c in STRATS for h in HS), key=lambda x: -mean3(ep, x))
        t[f"{P}_BEST4"] = at4[0]
        t[f"{P}_TIE4"] = 1 + sum(Q(at4[0], x) >= 0.05 for x in at4[1:])
        for d in (2, 4):  # which schedules tie with the best at d (the bar in A's ranking)
            at = sorted((f"{c}_d{d}_h{h}" for c in STRATS for h in HS), key=lambda x: -mean3(ep, x))
            ties = [x for x in at if x == at[0] or Q(at[0], x) >= 0.05]
            t[f"{P}_TIES{d}"] = ties
            t[f"{P}_TIE{d}"] = len(ties)
        t[f"{P}_I0_4"], t[f"{P}_I0Q_4"] = pts(net("sync_d0_h4", "inpaint_d4_h4")), Q("sync_d0_h4", "inpaint_d4_h4")
    # Finding 2's hypothesis: at h = 4 success rises with the number of skipped first actions (async skips d)
    ep = eps["pusht"]
    m = lambda sid: 100 * mean3(ep, sid)
    for h in (4, 8):
        t[f"SK0_{h}"] = f"{m(f'sync_d0_h{h}'):.0f}"
        for d in (2, 4):
            lo, hi = sorted(m(f"{c}_d{d}_h{h}") for c in ("naive", "inpaint"))
            t[f"SK{d}_{h}"] = f"{lo:.0f}–{hi:.0f} %" if f"{lo:.0f}" != f"{hi:.0f}" else f"{lo:.0f} % (both)"
    assert m("sync_d0_h4") < min(m(f"{c}_d2_h4") for c in ("naive", "inpaint"))
    assert all(m(f"{c}_d2_h4") < m(f"{c}_d4_h4") for c in ("naive", "inpaint")), "h4: success rises with skipped actions"
    assert max(m(f"{c}_d4_h8") for c in ("naive", "inpaint")) < m("sync_d0_h8"), "h8: no such rise"
    # Finding 3's counter-case: jump size vs. success of naive at d2 h4 and d4 h4 (all three runs)
    ep = eps["pusht"]
    jm = lambda sid: st.median(float(r["jump_mean"]) for x in ("", "_r1", "_r2") for r in ep[sid + x].values() if r["jump_mean"] != "")
    t["J_N24"], t["J_N44"] = f"{jm('naive_d2_h4'):.0f}", f"{jm('naive_d4_h4'):.0f}"
    t["P_M_NAIVE_D2_4"] = f"{100 * mean3(ep, 'naive_d2_h4'):.0f}"
    assert jm("naive_d2_h4") < jm("naive_d4_h4") / 2 and mean3(ep, "naive_d2_h4") <= mean3(ep, "naive_d4_h4"), "Finding 3 counter-case"
    # Finding 1: sync gets no new action while it waits, but the robot settles onto its last target, so
    # its plans are a little outdated too (motion per plan between picture and plan, median of all runs)
    tm = lambda sid: st.median(float(r["think_motion_mean"]) for x in ("", "_r1", "_r2") for r in ep[sid + x].values())
    for c in STRATS:
        t[f"P_TM_{c.upper()}"] = f"{tm(f'{c}_d4_h4'):.0f}"
    assert tm("sync_d0_h4") == 0 and 0 < tm("sync_d4_h4") < min(tm("naive_d4_h4"), tm("inpaint_d4_h4")), "sync settles, async moves more"
    # Finding 1, PushT: the block waits, but the episode has 300 steps; waiting leaves fewer steps to act,
    # and many of sync's successes without latency took longer than that
    for h in (8, 11):
        idle = mean3(ep, f"sync_d4_h{h}", "idle_frac")
        left = 300 * (1 - idle)
        succ = [float(r["steps_to_success"]) for x in ("", "_r1", "_r2") for r in ep[f"sync_d0_h{h}" + x].values() if r["success"] == "1"]
        t[f"P_IDLE_{h}"], t[f"P_LEFT_{h}"] = f"{100 * idle:.0f}", f"{left:.0f}"
        t[f"P_LONG_{h}"] = f"{100 * sum(v > left for v in succ) / len(succ):.0f}"
        assert sum(v > left for v in succ) / len(succ) > 0.25, f"h{h}: time limit"
    # Finding 1, Catch: inpaint's losses against sync without latency, by ball speed (thirds of the start states)
    cp = eps["catch"]
    spd = sorted(cp["sync_d0_h4"], key=lambda s: float(cp["sync_d0_h4"][s]["ball_speed"]))
    thirds = [spd[:10], spd[10:20], spd[20:]]
    rate = lambda sid, S: sum(int(cp[sid + x][s]["success"]) for x in ("", "_r1", "_r2") for s in S) / (3 * len(S))
    gaps = {}
    for x in t["C_BELOW"]:
        _, d, h = parse(x)
        gaps[x] = [round(100 * (rate(x, S) - rate(f"sync_d0_h{h}", S))) for S in thirds]
        assert gaps[x][2] < gaps[x][0] and gaps[x][2] <= gaps[x][1], ("losses grow with ball speed", x, gaps[x])
    rng = lambda v: "–".join(dict.fromkeys((f"{min(v)}", f"{max(v)}")))
    t["C_SPD_SLOW"] = rng([-g[0] for g in gaps.values()])
    t["C_SPD_FAST"] = rng([-g[2] for g in gaps.values()])
    t["C_SPD_RANGE"] = f"{float(cp['sync_d0_h4'][spd[0]]['ball_speed']):.0f}–{float(cp['sync_d0_h4'][spd[-1]]['ball_speed']):.0f}"
    # Outcome: naive h8 against the best schedule at d = 2 and 4 in both tasks, as the ranking strip shows it
    # (mean of three runs per start state, paired difference, 95 % interval over start states)
    gap = []
    for task, P in (("pusht", "P"), ("catch", "C")):
        e = eps[task]
        for d in (2, 4):
            best = sorted((f"{c}_d{d}_h{h}" for c in STRATS for h in HS), key=lambda x: -mean3(e, x))[0]
            nv = f"naive_d{d}_h8"
            if best == nv:
                gap.append((0, 0, 0)); continue
            gap.append(adj_interval(e, best, nv))
    best4 = sorted((f"{c}_d4_h{h}" for c in STRATS for h in HS), key=lambda x: -mean3(eps["pusht"], x))[0]
    assert best4 == "inpaint_d4_h4", best4  # the Outcome: A's ranking puts inpaint h4 first in PushT at d = 4
    t["N8_GAP_MIN"], t["N8_GAP_MAX"] = f"{-max(g[0] for g in gap):.0f}", f"{-min(g[0] for g in gap):.0f}"
    t["N8_LO"] = f"{-min(g[1] for g in gap):.0f}"
    # intervals for what is "not detected": paired difference per start state (mean of three runs), 95 % interval
    sg = lambda v: f"+{v}" if v > 0 else f"−{-v}" if v < 0 else "±0"
    def ci3(e, a, b):  # the plausible range A and B show (adjusted for all compared pairs)
        mu, lo, hi = adj_interval(e, a, b)
        return round(mu), round(lo), round(hi)
    cn = [ci3(eps["catch"], f"sync_d0_h{h}", f"naive_d4_h{h}") for h in HS]
    t["C_N0_RNG"] = f"{sg(cn[0][0])}, {sg(cn[1][0])} and {sg(cn[2][0])}"
    t["C_N0_LO"] = -min(c[1] for c in cn)
    t["C_W4_MAXABS"] = max(abs(int(str(t[f"C_W4_{h}"]).replace("−", "-"))) for h in HS)
    assert max(-c[0] for c in cn) <= 10, "Catch: naive d4 loses at most ~10 points against no latency"
    same = [ci3(eps["pusht"], f"{a}_d{d}_h{h}", f"{b}_d{d}_h{h}") for d in (2, 4) for h in (8, 11) for a, b in itertools.combinations(STRATS, 2)]
    t["P_SAME8_MAXD"] = max(abs(c[0]) for c in same)
    t["P_SAME8_MAXCI"] = max(max(abs(c[1]), abs(c[2])) for c in same)
    # check run outside the interface (Finding 2): sync without latency that skips the first 4 actions of
    # each plan (scripts/generate_rollouts.py --sync-skip 4), 30 start states x 3 runs; and the sampler check
    # (--ddpm: the checkpoint's own 100-step DDPM). Raw logs stay local (data/control_*), the summary is
    # kept in docs/check_runs.json so the report builds without them.
    chk_path = ROOT / "docs" / "check_runs.json"
    chk = json.loads(chk_path.read_text()) if chk_path.exists() else {}
    for name, folder, ids in (("skip4", "control_sync_skip4", [f"sync_d0_h{h}{x}" for h in HS for x in ("", "_r1", "_r2")]),
                              ("ddpm100", "control_ddpm100", ["sync_d0_h4", "sync_d0_h8"])):
        fs = [ROOT / "data" / folder / f"{i}.json" for i in ids]
        if all(f.exists() for f in fs):
            chk[name] = {}
            for f in fs:
                R = json.load(open(f)); E = [e for e in R["episodes"] if e["seed"] <= 1029]
                chk[name][f.stem] = {"n": len(E), "success": sum(e["success"] for e in E)}
    chk_path.write_text(json.dumps(chk, indent=1))
    rate = lambda name, base: 100 * sum(v["success"] for k_, v in chk[name].items() if k_.split("_r")[0] == base) / sum(v["n"] for k_, v in chk[name].items() if k_.split("_r")[0] == base)
    for h in HS:
        t[f"SKIP4_{h}"] = f"{rate('skip4', f'sync_d0_h{h}'):.0f}"
    t["SK0_11"] = f"{100 * mean3(eps['pusht'], 'sync_d0_h11'):.0f}"
    assert rate("skip4", "sync_d0_h11") <= 100 * mean3(eps["pusht"], "sync_d0_h11"), "no gain at h11 either"
    assert rate("skip4", "sync_d0_h4") > 1.5 * 100 * mean3(eps["pusht"], "sync_d0_h4"), "skipping the first actions helps at h4"
    assert rate("skip4", "sync_d0_h8") <= 100 * mean3(eps["pusht"], "sync_d0_h8"), "but not at h8"
    if "ddpm100" in chk:
        for h in (4, 8):
            t[f"DDPM_{h}"] = f"{rate('ddpm100', f'sync_d0_h{h}'):.0f}"
            t[f"DDIM_{h}"] = f"{100 * sum(int(eps['pusht'][f'sync_d0_h{h}'][s_]['success']) for s_ in eps['pusht'][f'sync_d0_h{h}']) / 30:.0f}"
        assert rate("ddpm100", "sync_d0_h4") + 30 < rate("ddpm100", "sync_d0_h8"), "the h4 weakness holds with the reference sampler"
    f2 = lambda v: f"{v:.3f}" if v >= 0.001 else "< 0.001"
    # --- the patterns the text states ---
    P_, C_ = (lambda k: t["P_" + k]), (lambda k: t["C_" + k])
    assert P_("W4Q_8") < 0.05 and P_("W4Q_11") < 0.05 and P_("W4Q_4") >= 0.05, "PushT: sync's latency cost at h 8, 11 (not 4)"
    assert all(P_(f"{c}0_{h}").startswith("−") for c in "NI" for h in (8, 11)), "PushT: async d4 below sync d0 at h >= 8"
    assert P_("I0Q_11") < 0.05 and P_("I0Q_8") >= 0.05 and P_("N0Q_8") >= 0.05 and P_("N0Q_11") >= 0.05 and P_("SAME8_SIG") == 0, "PushT: inpaint d4 h11 below sync d0; strategies alike at h >= 8"
    assert all(C_(f"W4Q_{h}") < 0.05 for h in HS) and C_("W2Q_4") < 0.05 and C_("W2Q_8") < 0.05, "Catch: sync's latency cost"
    assert all(C_(f"N0Q_{h}") >= 0.05 for h in HS), "Catch: naive d4 not distinguishable from sync d0"
    assert C_("BELOW") and all(x.startswith("inpaint") for x in C_("BELOW")), C_("BELOW")
    assert C_("NGEI") == 6, "Catch: naive >= inpaint in every setting with latency"
    assert C_("NI_SIG") == 0, "Catch: no naive-inpaint pair framed"
    assert P_("NI_SIG") == 1, "PushT: only naive vs. inpaint at d4 h4 is framed"
    # Arjun's outcome: in Catch at 200 ms the ties are exactly the six async schedules; naive h8 ties
    # with the best in both tasks at d = 2 and 4
    assert sorted(C_("TIES2")) == sorted(f"{c}_d2_h{h}" for c in ("naive", "inpaint") for h in HS), C_("TIES2")
    assert all(f"naive_d{d}_h8" in t[f"{P}_TIES{d}"] for P in ("P", "C") for d in (2, 4)), "naive h8 ties with the best"
    assert P_("W2Q_11") < 0.05 and P_("W2Q_4") >= 0.05 and P_("W2Q_8") >= 0.05, "PushT: 200 ms costs sync only at h 11"
    assert P_("NI44Q") < 0.05 and P_("I0Q_4") < 0.05, "PushT h4: inpaint beats naive and sync d0"
    assert all(v < 0 for v in P_("W8_RUNS")) and P_("W8_R0")[0] < P_("W8_R0")[1], "PushT: sync d0 -> d4 h8 lower in every run"
    for k in list(t):
        if k.endswith(tuple(f"Q_{h}" for h in HS)) or k.endswith("Q"):
            t[k] = f2(t[k])
    t["C_BELOW_TXT"] = ", ".join(f"d{parse(x)[1]} h{parse(x)[2]}" for x in t["C_BELOW"])
    t["C_BELOW_N"] = len(t["C_BELOW"])
    t["P_W8_RUNS_TXT"] = ", ".join(sgn(v) for v in t["P_W8_RUNS"])
    t["P_W8_G0"], t["P_W8_L0"] = t["P_W8_R0"]
    return t


def report_tokens():
    """Every number quoted in the report's findings, computed from the data files."""
    t, eps = {}, {k: load(k) for k in TASK_CSV}
    for task, P in (("pusht", "P"), ("catch", "C")):
        ep = eps[task]
        base, pairs, q = fdr(ep)
        sig = [p for p in pairs if q[p] < 0.05]
        t[f"{P}_NSCHED"], t[f"{P}_NPAIRS"], t[f"{P}_NCMP"], t[f"{P}_NSIG"] = len(base), len(base) * (len(base) - 1) // 2, len(pairs), len(sig)
        t[f"{P}_SIG_H4"] = sum(any(parse(x)[2] == 4 for x in p) for p in sig)
        # the worse side of each framed pair (fewer successes on run 0)
        worse = [a if flips(ep, a, b)[0] > flips(ep, a, b)[1] else b for a, b in sig]
        t[f"{P}_SIG_SYNCD4_WORSE"] = sum(parse(w)[0] == "sync" and parse(w)[1] == 4 for w in worse)
        for st_ in STRATS:
            for h in HS:
                t[f"{P}_M_{st_.upper()}_{h}"] = f"{100 * mean3(ep, f'{st_}_d4_h{h}'):.0f}"
                t[f"{P}_IDLE_{h}"] = f"{100 * mean3(ep, f'sync_d4_h{h}', 'idle_frac'):.0f}"
        for h in HS:
            t[f"{P}_D0_{h}"] = f"{100 * mean3(ep, f'sync_d0_h{h}'):.0f}"
            t[f"{P}_D0R0_{h}"] = f"{100 * sum(int(r['success']) for r in ep[f'sync_d0_h{h}'].values()) / len(ep[f'sync_d0_h{h}']):.0f}"
            for c in ("naive", "inpaint"):
                g, l = flips(ep, f"sync_d4_h{h}", f"{c}_d4_h{h}")
                t[f"{P}_G_{c.upper()}_{h}"], t[f"{P}_L_{c.upper()}_{h}"] = g, l
                t[f"{P}_Q_{c.upper()}_{h}"] = f"{q.get((f'{c}_d4_h{h}', f'sync_d4_h{h}'), q.get((f'sync_d4_h{h}', f'{c}_d4_h{h}'))):.2f}"
            t[f"{P}_RR_SYNC_{h}"] = " and ".join(map(str, rerun_flips(ep, f"sync_d4_h{h}")))
        allrr = [f for s in base for f in rerun_flips(ep, s)]
        t[f"{P}_RR_MIN"], t[f"{P}_RR_MED"], t[f"{P}_RR_MAX"] = min(allrr), f"{st.median(allrr):g}", max(allrr)
        # ranking strip at d = 4
        at4 = sorted((f"{s}_d4_h{h}" for s in STRATS for h in HS), key=lambda x: -mean3(ep, x))
        t[f"{P}_RANK_LAST"] = at4[-1]
        # the row of sync d4 h4 in A at d = 4: framed cells among its comparable schedules
        row = [p for p in pairs if "sync_d4_h4" in p and (parse(p[0])[1] in (0, 4) and parse(p[1])[1] in (0, 4))]
        t[f"{P}_ROW_N"], t[f"{P}_ROW_SIG"] = len(row), sum(q[p] < 0.05 for p in row)
    ep = eps["pusht"]
    t["P_G_SI4"], t["P_L_SI4"] = flips(ep, "sync_d4_h4", "inpaint_d4_h4")
    # Finding 1: latency alone (sync at one h, two latencies) vs. the horizon
    _, prs, qq = fdr(ep)
    lat = [p_ for p_ in prs if all(parse(x)[0] == "sync" for x in p_) and parse(p_[0])[2] == parse(p_[1])[2]]
    t["P_SYNCLAT_N"], t["P_SYNCLAT_SIG"] = len(lat), sum(qq[p_] < 0.05 for p_ in lat)
    a_, b_ = sorted(min(lat, key=lambda p_: qq[p_]), key=lambda x: parse(x)[1])  # the closest one, lower latency first
    t["P_SL_H"], t["P_SL_DA"], t["P_SL_DB"] = parse(a_)[2], parse(a_)[1], parse(b_)[1]
    t["P_SL_G"], t["P_SL_L"] = flips(ep, a_, b_)
    t["P_SL_Q"] = f"{qq[min(lat, key=lambda p_: qq[p_])]:.2f}"
    r0 = lambda s: f"{100 * sum(int(r['success']) for r in ep[s].values()) / len(ep[s]):.0f}"
    t["P_SL_RA"], t["P_SL_RB"] = r0(a_), r0(b_)
    t["P_G_I0"], t["P_L_I0"] = flips(ep, "sync_d0_h4", "inpaint_d4_h4")
    i0 = qq.get(("inpaint_d4_h4", "sync_d0_h4"), qq.get(("sync_d0_h4", "inpaint_d4_h4")))
    t["N_EP0"] = f"{sum(r['replicate'] == '0' for e in eps.values() for s in e.values() for r in s.values()):,}"
    # Finding 3's episode: a PushT start state where naive d4 h4 fails in all three runs and inpaint d4 h4
    # succeeds in all three, so the episode shows a failure that repeats (run 0 is replayed)
    run = lambda task, sid, seed: next(e for e in json.load(open(TASK_RUNS[task] / f"{sid}.json"))["episodes"] if e["seed"] == seed)
    same3 = [s_ for s_ in ep["naive_d4_h4"] if k3(eps["pusht"], "naive_d4_h4", s_) == 0 and k3(eps["pusht"], "inpaint_d4_h4", s_) == 3]
    F3 = 1018
    assert F3 in same3, same3
    t["F3_SEED"], t["F3_NSAME"] = F3, len(same3)
    N, I = run("pusht", "naive_d4_h4", F3), run("pusht", "inpaint_d4_h4", F3)
    cov = lambda e, k: e["cov"][min(k, len(e["cov"]) - 1)]
    # the moment: after t = 150, the run of chunk switches each followed by a drop of the coverage
    drops = [q for q in N["seams"] if q["t"] >= 150 and cov(N, q["t"] - 4) - cov(N, q["t"] + 8) >= 0.2]
    t["F3_T0"], t["F3_T1"] = drops[0]["t"], drops[-1]["t"]
    t["F3_NJ"] = len(drops)
    t["F3_JMIN"], t["F3_JMAX"] = round(min(q["gap"] for q in drops)), round(max(q["gap"] for q in drops))
    t["F3_C0"], t["F3_C1"] = round(100 * cov(N, drops[0]["t"] - 4)), round(100 * cov(N, drops[-1]["t"] + 8))
    t["F3_JI_MAX"] = round(max(x["gap"] for x in I["seams"]))
    t["F3_JI_WIN"] = round(max([x["gap"] for x in I["seams"] if t["F3_T0"] <= x["t"] <= t["F3_T1"]] or [0]))
    t["F3_TC1"] = drops[-1]["t"] + 8
    t["F3_SEAM_TS"] = [q["t"] for q in N["seams"]]  # every switch of the failing run (Fig. 6 counts those in its window)
    t["F3_CEND"] = round(100 * N["cov"][-1])  # where naive's coverage ends (Fig. 6, E)
    assert t["F3_CEND"] < 95
    # Catch: naive d4 h4's rough motion (median over all episodes of the mean jump per switch)
    cj = lambda sid: st.median(float(r["jump_mean"]) for x in ("", "_r1", "_r2") for r in eps["catch"][sid + x].values() if r["jump_mean"] != "")
    others = [cj(f"{c}_d{d}_h{h}") for c in STRATS for d in (0, 2, 4) for h in HS
              if f"{c}_d{d}_h{h}" in eps["catch"] and f"{c}_d{d}_h{h}" != "naive_d4_h4" and any(r["jump_mean"] for r in eps["catch"][f"{c}_d{d}_h{h}"].values())]
    t["C_JN44"], t["C_JOTHER"] = f"{cj('naive_d4_h4'):.0f}", f"{max(others):.0f}"
    assert cj("naive_d4_h4") > 3 * max(others), "Catch naive d4 h4 jumps far more than any other schedule"
    bigq = max(N["seams"], key=lambda q: q["gap"])  # naive's largest jump in the episode (D's note in Fig. 6)
    t["F3_JBIG"], t["F3_JBIG_T"] = round(bigq["gap"]), bigq["t"]
    assert cov(N, bigq["t"]) < 0.1, "the largest jump comes while the T is still far from the goal"
    t["F3_FIN_I"] = I["n"]
    t["F3_TMID"] = drops[len(drops) // 2]["t"]
    assert t["F3_C0"] >= 85 and t["F3_C1"] <= 10 and t["F3_JMIN"] > 2 * t["F3_JI_MAX"], "naive's jumps there dwarf any of inpaint's; the T falls out of the goal"
    # C with baseline naive d4 h4, candidate inpaint d4 h4 (mean jump per switch)
    Nn, Ii = ep["naive_d4_h4"], ep["inpaint_d4_h4"]
    t["F5_G"], t["F5_L"] = flips(ep, "naive_d4_h4", "inpaint_d4_h4")
    band = lambda rn, ci: [s for s in Nn if Nn[s]["success"] == rn and Ii[s]["success"] == ci]
    med = lambda S, E: f"{st.median(float(E[s]['jump_mean']) for s in S):.0f}"
    span = lambda a, b: "–".join(f"{v:.0f}" for v in sorted((float(med(band(*a), Nn)), float(med(band(*b), Nn)))))
    t["F5_NFAIL"], t["F5_NSUCC"] = span(("0", "0"), ("0", "1")), span(("1", "0"), ("1", "1"))
    t["F5_ALL_LEFT"] = "all" if all(float(Ii[s]["jump_mean"]) < float(Nn[s]["jump_mean"]) for s in Nn) else "not all"
    t["F5_I_MAX"] = f"{max(float(Ii[s]['jump_mean']) for s in Ii):.0f}"
    t["F5_BOTHFAIL_N"], t["F5_BOTHFAIL_I"] = len(band("0", "0")), med(band("0", "0"), Ii)
    t["F5_ISUCC"] = med([s for s in Ii if Ii[s]["success"] == "1"], Ii)
    # C's strip: run-0 episodes of both schedules, failed vs. succeeded, common-language effect size
    E_ = [(float(D_[s]["jump_mean"]), D_[s]["success"] == "1") for D_ in (Nn, Ii) for s in D_ if D_[s]["jump_mean"] != ""]
    fl, sc = [v for v, ok in E_ if not ok], [v for v, ok in E_ if ok]
    t["AUC_J44"] = round(100 * sum((f > s_) + 0.5 * (f == s_) for f in fl for s_ in sc) / (len(fl) * len(sc)))
    assert t["AUC_J44"] > 60, "failed episodes tend to have the larger jumps"
    # per schedule (as C's strip states them): pooling two schedules with different jump levels could create it
    for key_, D_ in (("AUC_N", Nn), ("AUC_I", Ii)):
        f_ = [float(D_[s]["jump_mean"]) for s in D_ if D_[s]["jump_mean"] != "" and D_[s]["success"] == "0"]
        s2 = [float(D_[s]["jump_mean"]) for s in D_ if D_[s]["jump_mean"] != "" and D_[s]["success"] == "1"]
        t[key_] = round(100 * sum((a > b) + 0.5 * (a == b) for a in f_ for b in s2) / (len(f_) * len(s2)))
    assert t["AUC_N"] > 60 and t["AUC_I"] > 60, "within each schedule too"
    for strat in ("naive", "inpaint"):
        rows = [r for e in ep for r in ep[e].values() if r["strategy"] == strat and r["replicate"] == "0"]
        for ok, k in (("0", "FAIL"), ("1", "SUCC")):
            # jump is missing where no switch had a planned next action (async d4 h11)
            t[f"F5_{strat.upper()}_{k}"] = f"{st.median(float(r['jump_mean']) for r in rows if r['success'] == ok and r['jump_mean'] != ''):.0f}"
    # Catch seed 1010
    cep = eps["catch"]
    S4, I4, S0 = (run("catch", s, 1010) for s in ("sync_d4_h4", "inpaint_d4_h4", "sync_d0_h4"))
    t["S10_DS"], t["S10_DI"] = round(S4["dist"][20]), round(I4["dist"][20])
    t["S10_TI"], t["S10_T0"] = I4["n"], S0["n"]
    # the showcase episodes are run 0; the captions say how the other two runs of that start state end
    t["S10_S3"], t["S10_I3"] = k3(cep, "sync_d4_h4", 1010), k3(cep, "inpaint_d4_h4", 1010)
    assert S4["success"] == 0 and I4["success"] == 1 and t["S10_S3"] == 0  # caption: sync never touches it
    jm = lambda s: [float(r["jump_max"]) for r in cep[s].values()]
    t["C_NJ_MED"], t["C_NJ_MAX"], t["C_IJ_MAX"] = f"{st.median(jm('naive_d4_h4')):.0f}", f"{max(jm('naive_d4_h4')):.0f}", f"{max(jm('inpaint_d4_h4')):.0f}"
    # how many of the flips at d = 4, h = 11 come back in all three runs of both schedules (C's "solid" flips)
    for task, P in (("pusht", "P"), ("catch", "C")):
        e = eps[task]; a, b = "sync_d4_h11", "inpaint_d4_h11"
        same = lambda sid, s: len({e[x][s]["success"] for x in (sid, sid + "_r1", sid + "_r2")}) == 1
        fl = [s for s in e[a] if e[a][s]["success"] != e[b][s]["success"]]
        t[f"{P}_SOLID_11"] = sum(same(a, s) and same(b, s) for s in fl)
    # what each strategy pays at d = 4, h = 4 (PushT, run 0)
    sj = {x["schedule"]: x for x in json.load(open(D / "schedules.json"))}
    for st_ in STRATS:
        t[f"DG_J_{st_.upper()}"] = f"{sj[f'{st_}_d4_h4']['jump_mean']:.0f}"
        t[f"DG_TM_{st_.upper()}"] = f"{sj[f'{st_}_d4_h4']['think_motion_mean']:.0f}"
    t["DG_IDLE"] = f"{100 * sj['sync_d4_h4']['idle_frac_mean']:.0f}"
    for task, P in (("pusht", "P"), ("catch", "C")):
        e = eps[task]
        rng_ = lambda ids: "–".join(dict.fromkeys(f"{100 * v:.0f}" for v in (min(mean3(e, x) for x in ids), max(mean3(e, x) for x in ids))))
        t[f"{P}_SYNC4_RANGE"] = rng_([f"sync_d4_h{h}" for h in HS])
        t[f"{P}_ASYNC4_RANGE"] = rng_([f"{c}_d4_h{h}" for c in ("naive", "inpaint") for h in HS])
        t[f"{P}_FL_11"] = t[f"{P}_G_INPAINT_11"] + t[f"{P}_L_INPAINT_11"]
        t[f"{P}_NOTCMP"] = t[f"{P}_NPAIRS"] - t[f"{P}_NCMP"]
        t[f"{P}_UNFRAMED"] = t[f"{P}_NCMP"] - t[f"{P}_NSIG"]
        # Arjun's 200 ms budget: framed pairs among the d = 2 schedules, and their success range
        _, prs, qq = fdr(e)
        d2 = [p_ for p_ in prs if qq[p_] < 0.05 and all(parse(x)[1] == 2 for x in p_)]
        t[f"{P}_D2_NSIG"] = len(d2)
        t[f"{P}_D2_SIG_H4"] = sum(any(parse(x)[2] == 4 for x in p_) for p_ in d2)
        t[f"{P}_SYNC2_RANGE"] = rng_([f"sync_d2_h{h}" for h in HS])
        t[f"{P}_ASYNC2_RANGE"] = rng_([f"{c}_d2_h{h}" for c in ("naive", "inpaint") for h in HS])
    # the sentences in the report state these as facts: stop the build if the data say otherwise
    assert t["F5_ALL_LEFT"] == "all"
    t["H_SVG"] = h_svg(eps)
    t.update(three_run_tokens(eps))
    return t


def main():
    tok = tokens()
    tok.update(report_tokens())
    rows_r = list(csv.DictReader(open(ROOT / "src" / "data" / "catch" / "episodes.csv")))
    sp = [float(r["ball_speed"]) for r in rows_r]
    tok["BSPD_RANGE"] = f"{min(sp):.1f}–{max(sp):.1f}"
    tok["P_TIE4M1"] = int(tok["P_TIE4"]) - 1  # schedules marked ▌ besides the best (Outcome)
    tok["N_ATTR_ALL"] = int(tok["N_ATTR"]) + 1  # the CSV columns plus the task (one file per task)
    w0, w1 = json.loads((ROOT / "report" / "shots.json").read_text())["fig_f3_replay.png"].split("win=")[1].split("&")[0].split(",")
    tok["F3_W0"], tok["F3_W1"] = int(w0), int(w1)
    tok["F3_NJW"] = sum(tok["F3_W0"] <= x <= tok["F3_W1"] for x in tok["F3_SEAM_TS"])
    assert tok["F3_NJW"] > int(tok["F3_NJ"])
    assert tok["F3_W0"] <= int(tok["F3_T0"]) and int(tok["F3_T1"]) <= tok["F3_W1"], "Fig. 6's window holds the switches"
    tok["N_UI_CHECKS"] = sum(1 for l in (ROOT / "docs" / "ui_test_output.txt").read_text().splitlines() if l.startswith("PASS"))
    html = (ROOT / "report" / "report.template.html").read_text()
    for k, v in tok.items():
        html = html.replace("{{" + k + "}}", str(v))
    assert "{{" not in html, "unfilled token"
    out = ROOT / "report" / "report.html"
    out.write_text(html)
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page()
        pg.goto(out.as_uri()); pg.wait_for_load_state("networkidle")
        pg.pdf(path=str(ROOT / "report.pdf"), format="A4", print_background=True,
               margin={"top": "12mm", "bottom": "12mm", "left": "13mm", "right": "13mm"})
        b.close()
    from pypdf import PdfReader
    n = len(PdfReader(str(ROOT / "report.pdf")).pages)
    print(f"report.pdf pages = {n} ({'PASS' if n <= 5 else 'FAIL'} <= 5)")
    sys.exit(0 if n <= 5 else 1)


if __name__ == "__main__":
    main()
