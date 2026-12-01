"""Turn raw rollout logs into the files the LagLens interface loads, for both tasks:
PushT (data/runs -> src/data) and Catch-the-ball (data/runs_catch -> src/data/catch).
(An earlier easy task, Reach-in-time, is kept only as code and raw logs: scripts/reach_task.py.)

Outputs (per task folder)
  episodes.csv     one row per (schedule, seed) episode  -> the main tabular dataset
  schedules.json   one record per schedule (aggregates)
  runs/<cfg>.json  compact per-step / per-chunk detail for one schedule (lazy-loaded)

Derived metrics (per episode)
  seam gap      at every hand-over from chunk k to chunk k+1: distance (px) between the first action
                executed from k+1 and the action chunk k had planned next (= plan disagreement)
  staleness     age (steps) of the observation a executed action was planned from; on average
                d + (h-1)/2, i.e. the same for every strategy at equal latency and horizon
  think motion  for every executed chunk: distance (px) the robot moved between the observation the
                chunk was planned from (t_obs) and the step the chunk became available (t_avail),
                i.e. how much the scene changed while the policy was thinking
  idle frac     share of steps where nothing was executable (sync waits, async start-up)
  jerk          mean |a_t - 2 a_{t-1} + a_{t-2}| of executed actions (px / step^2)
"""
import csv, glob, json, math, os, statistics as st

ROOT = os.path.join(os.path.dirname(__file__), "..")
TASKS = [("pusht", os.path.join(ROOT, "data", "runs"), os.path.join(ROOT, "src", "data")),
         ("catch", os.path.join(ROOT, "data", "runs_catch"), os.path.join(ROOT, "src", "data", "catch"))]

# The interface shows a reduced grid (simpler to read): latency d in {0, 2, 4}, horizon h in {4, 8, 11},
# the first 30 seeds (1000-1029, fixed before looking at outcomes), and for every schedule two plain
# re-runs (_r1, _r2: the same schedule and start states, only the sampling noise of the policy differs).
# The re-runs contribute their per-episode rows (how repeatable an outcome is); the replay shows run 0,
# so no step/chunk detail file is written for them.
# data/runs holds the full generated grid (46 schedules x 50 seeds); it is not changed.
LATENCIES, HORIZONS, N_SEEDS = (0, 2, 4), (4, 8, 11), 30  # h = 11: the longest that fits every latency (1 + d + h <= 16)
GRID = [f"{s}_d{d}_h{h}" for s in ("sync", "naive", "inpaint") for d in LATENCIES for h in HORIZONS
        if s == "sync" or d > 0]
REPS = [f"{c}_r{k}" for k in (1, 2) for c in GRID]

SEED_MAX = 1000 + N_SEEDS - 1


def dist(p, q):
    return math.hypot(p[0] - q[0], p[1] - q[1])


def episode_metrics(ep, j0):
    S, C = ep["steps"], ep["chunks"]
    seams, inner = [], []
    prev = None
    for s in S:
        if s["held"]:
            continue
        if prev is not None and s["chunk"] != prev["chunk"]:
            old = C[prev["chunk"]]
            nxt_j = prev["j"] + 1
            if nxt_j < len(old["a"]):
                seams.append({"t": s["t"], "gap": dist(s["a"], old["a"][nxt_j]),
                              "from": prev["chunk"], "to": s["chunk"]})
        elif prev is not None and s["t"] == prev["t"] + 1:
            inner.append(dist(s["a"], prev["a"]))
        prev = s
    acts = [s["a"] for s in S]
    jerk = [dist((acts[i][0] - 2 * acts[i - 1][0] + acts[i - 2][0], acts[i][1] - 2 * acts[i - 1][1] + acts[i - 2][1]), (0, 0))
            for i in range(2, len(acts))]
    ages = [s["age"] for s in S if s["age"] is not None]
    pos = {s["t"]: (s["ax"], s["ay"]) for s in S}
    last = S[-1]["t"]
    motion = [dist(pos[min(c["t_avail"], last)], pos[c["t_obs"]]) for c in C if c["exec"]]
    path = sum(dist((S[i]["ax"], S[i]["ay"]), (S[i - 1]["ax"], S[i - 1]["ay"])) for i in range(1, len(S)))
    t_succ = len(S) if ep["success"] else None
    own = "dist" in S[0]  # Catch-the-ball has no goal: distance between pusher and ball instead of coverage
    return {
        "success": int(ep["success"]),
        "steps_to_success": t_succ,
        "coverage_final": None if own else round(ep["coverage_final"], 4),
        "coverage_max": None if own else round(ep["coverage_max"], 4),
        "dist_final": S[-1]["dist_after"] if own else None,
        "ball_speed": ep["ball_speed"] if own else None,
        "n_inferences": len(C),
        "n_switches": len(seams),
        # no hand-over with a planned next action (e.g. async d4 h11 executes the old chunk to its last
        # action, j = 5..15): the jump is not defined, so it is stored as missing, not as 0
        "jump_mean": round(st.mean([x["gap"] for x in seams]), 2) if seams else None,
        "jump_max": round(max([x["gap"] for x in seams]), 2) if seams else None,
        "inner_step_mean": round(st.mean(inner), 2) if inner else 0.0,
        "staleness_mean": round(st.mean(ages), 3) if ages else 0.0,
        "idle_frac": round(sum(s["held"] for s in S) / len(S), 4),
        "jerk_mean": round(st.mean(jerk), 2) if jerk else 0.0,
        "think_motion_mean": round(st.mean(motion), 2) if motion else 0.0,
        "think_motion_max": round(max(motion), 2) if motion else 0.0,
        "path_len": round(path, 1),
    }, seams


def build(task, RAW, OUT):
    os.makedirs(os.path.join(OUT, "runs"), exist_ok=True)
    files = sorted(f for f in (os.path.join(RAW, f"{c}.json") for c in GRID + REPS) if os.path.exists(f))
    missing = [c for c in GRID + REPS if not os.path.exists(os.path.join(RAW, f"{c}.json"))]
    if missing:
        print(f"{task}: not generated yet, skipped: {missing}")
    for f in glob.glob(os.path.join(OUT, "runs", "*.json")):  # drop detail files of schedules no longer shown
        if os.path.basename(f)[:-5] not in GRID + REPS:
            os.remove(f)
    rows, schedules = [], []
    for f in files:
        R = json.load(open(f))
        j0 = R["obs_steps"] - 1
        detail = {k: R.get(k) for k in ("config", "strategy", "latency", "horizon", "ddim_steps", "chunk_len", "obs_steps", "fps", "deadline", "catch_r", "ball_r")}
        detail["task"] = task
        detail["replicate"] = R.get("replicate", 0)
        detail["episodes"] = []
        for ep in [e for e in R["episodes"] if e["seed"] <= SEED_MAX]:
            m, seams = episode_metrics(ep, j0)
            row = {"schedule": R["config"], "strategy": R["strategy"], "latency": R["latency"],
                   "horizon": R["horizon"], "replicate": R.get("replicate", 0), "seed": ep["seed"], **m}
            rows.append(row)
            S = ep["steps"]
            # column-oriented, compact per-step arrays
            de = {"seed": ep["seed"], "success": ep["success"], "n": len(S),
                  "ax": [s["ax"] for s in S], "ay": [s["ay"] for s in S],
                  "act": [s["a"] for s in S], "chunk": [s["chunk"] for s in S], "j": [s["j"] for s in S],
                  "age": [s["age"] for s in S],
                  "chunks": [{"t_obs": c["t_obs"], "t_avail": c["t_avail"], "exec": c["exec"], "a": c["a"]} for c in ep["chunks"]],
                  "seams": [{"t": x["t"], "gap": round(x["gap"], 2)} for x in seams]}
            if task == "catch":  # ball position per step (+ after the last step) and pusher-ball distance
                de.update(bx=[s["bx"] for s in S] + [ep["ball_after"][0]], by=[s["by"] for s in S] + [ep["ball_after"][1]],
                          dist=[s["dist"] for s in S] + [S[-1]["dist_after"]])
            else:  # coverage at t=0 was not computed by the simulator at reset, so it is stored as null
                de.update(bx=[s["bx"] for s in S], by=[s["by"] for s in S], bth=[s["bth"] for s in S],
                          cov=[None if s["t"] == 0 else s["cov"] for s in S] + [ep["coverage_final"]])
            detail["episodes"].append(de)
        # every run is replayable in D and E, not only run 0, so a flip can be checked in all three runs
        with open(os.path.join(OUT, "runs", f"{R['config']}.json"), "w") as fo:
            json.dump(detail, fo, separators=(",", ":"))
        eps = [r for r in rows if r["schedule"] == R["config"]]
        schedules.append({"schedule": R["config"], "strategy": R["strategy"], "latency": R["latency"],
                          "horizon": R["horizon"], "replicate": R.get("replicate", 0), "n": len(eps),
                          "success_rate": round(st.mean(r["success"] for r in eps), 4),
                          "coverage_mean": None if task == "catch" else round(st.mean(r["coverage_final"] for r in eps), 4),
                          "jump_mean": (round(st.mean(J), 2) if (J := [r["jump_mean"] for r in eps if r["jump_mean"] is not None]) else None),
                          "staleness_mean": round(st.mean(r["staleness_mean"] for r in eps), 3),
                          "idle_frac_mean": round(st.mean(r["idle_frac"] for r in eps), 4),
                          "jerk_mean": round(st.mean(r["jerk_mean"] for r in eps), 2),
                          "think_motion_mean": round(st.mean(r["think_motion_mean"] for r in eps), 2)})
    with open(os.path.join(OUT, "episodes.csv"), "w", newline="") as fo:
        w = csv.DictWriter(fo, fieldnames=list(rows[0].keys()))
        w.writeheader(); w.writerows(rows)
    with open(os.path.join(OUT, "schedules.json"), "w") as fo:
        json.dump(schedules, fo, indent=0)
    print(f"{task}: {len(files)} schedules, {len(rows)} episodes written to {OUT}")


def checks():
    """The check run of the report's Finding 2 (not a schedule of the grid): PushT sync without latency
    that skips the first 4 actions of every plan (generate_rollouts.py --sync-skip 4), three runs on the
    same start states. B draws it at d = 0; only success per run is exported (src/data/checks.json)."""
    raw = os.path.join(os.path.dirname(__file__), "..", "data", "control_sync_skip4")
    out = os.path.join(os.path.dirname(__file__), "..", "src", "data", "checks.json")
    if not os.path.isdir(raw):
        print("checks: raw logs not present, keeping", out); return
    res = {}
    for h in HORIZONS:
        runs = []
        for x in ("", "_r1", "_r2"):
            R = json.load(open(os.path.join(raw, f"sync_d0_h{h}{x}.json")))
            E = [e for e in R["episodes"] if e["seed"] <= SEED_MAX]
            assert R.get("sync_skip") == 4 and len(E) == N_SEEDS
            runs.append(round(sum(e["success"] for e in E) / len(E), 4))
        res[str(h)] = runs
    with open(out, "w") as fo:
        json.dump({"skip4": {"label": "sync without latency, skipping the first 4 actions of every plan", "success_runs": res}}, fo, indent=1)
    print("checks:", res)


def main():
    for task, raw, out in TASKS:
        build(task, raw, out)
    checks()


if __name__ == "__main__":
    main()
