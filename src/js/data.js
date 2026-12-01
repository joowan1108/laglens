// Loads the episode table, schedule aggregates and (lazily) per-schedule step/chunk logs.
import { applyTask } from "./util.js";

const NUM = ["latency", "horizon", "replicate", "seed", "success", "steps_to_success", "coverage_final", "coverage_max", "dist_final", "ball_speed",
  "n_inferences", "n_switches", "jump_mean", "jump_max", "inner_step_mean", "staleness_mean",
  "idle_frac", "jerk_mean", "think_motion_mean", "think_motion_max", "path_len"];

// Two tasks with the same schedules and seeds, one data folder each.
export const TASKS = {
  pusht: { label: "PushT", dir: "data/", title: "push the T-block onto the T-goal (pretrained policy; the block waits while the robot thinks)" },
  catch: { label: "Catch the ball", dir: "data/catch/", title: "touch a rolling ball within 8 s (policy trained by us; the ball keeps moving while the robot thinks)" },
};

export const DATA = {
  task: "pusht",
  episodes: [],
  schedules: [],
  schedById: new Map(),
  reps: new Map(),      // schedule -> ids of its plain re-runs
  ep: new Map(),        // schedule -> Map(seed -> episode row)
  seeds: [],
  runs: new Map(),      // schedule -> Promise(run detail)
};

export const STRATEGIES = ["sync", "naive", "inpaint"];
export const STRAT_LABEL = { sync: "Sync", naive: "Naive async", inpaint: "Inpaint async" };
export const STRAT_SHORT = { sync: "Sync", naive: "Naive", inpaint: "Inpaint" };
export const LATENCIES = [0, 2, 4];
export const HORIZONS = [4, 8, 11];  // same order as the Pair Overview

export function label(id) {
  const s = DATA.schedById.get(id);
  if (!s) return id;
  return `${STRAT_LABEL[s.strategy]} · d=${s.latency} (${s.latency * 100} ms) · h=${s.horizon}${s.replicate ? " · noise replicate" : ""}`;
}
export function shortLabel(id) {
  const s = DATA.schedById.get(id);
  return s ? `${s.strategy} d${s.latency} h${s.horizon}${s.replicate ? " rep" : ""}` : id;
}

// Which pairs can be compared at all. The latency d is set by the hardware and the model, not chosen
// by the user, and on PushT the horizon h alone changes success more than anything else. So two
// schedules are compared only when the difference has one reading:
//   same d (what should I run at my latency? strategy and h are both choices), or
//   different d with the same h and either the same strategy (what does more latency cost?) or one
//   of them at d = 0 (how far is this from having no latency?).
// Every other pair mixes latency with h or with the strategy and is not compared (108 of the 210 pairs of the 21 schedules).
// The rule is fixed by the design, not by any outcome.
export function comparable(a, b) {
  const A = DATA.schedById.get(a), B = DATA.schedById.get(b);
  if (!A || !B) return true;
  if (A.latency === B.latency) return true;
  if (A.horizon !== B.horizon) return false;
  return A.strategy === B.strategy || A.latency === 0 || B.latency === 0;
}
// why a pair is not compared, in words
export function whyNot(a, b) {
  const A = DATA.schedById.get(a), B = DATA.schedById.get(b);
  if (A.horizon !== B.horizon) return `they differ in latency d and in h: compared across latencies are only schedules with the same h`;
  return `they differ in latency d and in strategy, and neither is at d = 0: across latencies a strategy is compared with itself (what more latency costs) or with d = 0 (how far it is from having no latency)`;
}
// Plain re-runs of a schedule (same schedule and start states, new sampling noise): ids of its replicates.
// id of the file that holds one run of a schedule (run 0 = the schedule itself, else its re-run)
export function runId(id, run) {
  const r = run ? `${id}_r${run}` : id;
  return DATA.schedById.has(r) ? r : id;
}
export function reruns(id) {
  return DATA.reps.get(id) || [];
}
// outcomes (0/1) of one start state under a schedule: run 0 first, then its re-runs
export function outcomes(id, seed) {
  return [id, ...reruns(id)].map((k) => DATA.ep.get(k)?.get(seed)?.success).filter((v) => v !== undefined && v !== null);
}
// how many of the start states change outcome when the schedule is simply run again (mean over its re-runs)
export function rerunFlips(id, seeds) {
  const R = reruns(id), S = seeds ? [...seeds] : DATA.seeds, A = DATA.ep.get(id);
  if (!R.length) return null;
  return d3.mean(R, (k) => S.filter((s) => DATA.ep.get(k).get(s)?.success !== A.get(s)?.success).length);
}
// the same, one count per re-run, as words ("10 and 11"): never a mean like 10.5 start states
export function rerunFlipText(id, seeds) {
  const R = reruns(id), S = seeds ? [...seeds] : DATA.seeds, A = DATA.ep.get(id);
  if (!R.length) return null;
  return R.map((k) => S.filter((s) => DATA.ep.get(k).get(s)?.success !== A.get(s)?.success).length).join(" and ");
}
// the same strategy and horizon as id, at latency d
export function atLatency(id, d) {
  const s = DATA.schedById.get(id);
  const k = s && `${s.strategy}_d${d}_h${s.horizon}`;
  return k && DATA.schedById.has(k) ? k : id;
}

export async function loadBase(task = "pusht") {
  const dir = TASKS[task].dir;
  const [eps, sch] = await Promise.all([d3.csv(`${dir}episodes.csv`), d3.json(`${dir}schedules.json`)]);
  // PushT only: the check run of Finding 2 (sync without latency skipping the first 4 actions), drawn in B
  DATA.checks = task === "pusht" ? await d3.json(`${dir}checks.json`).catch(() => null) : null;
  DATA.task = task;
  DATA.schedById = new Map();
  DATA.ep = new Map();
  DATA.runs = new Map();
  applyTask(task);
  for (const r of eps) for (const k of NUM) r[k] = r[k] === "" ? null : +r[k];
  DATA.episodes = eps;
  DATA.schedules = sch;
  for (const s of sch) DATA.schedById.set(s.schedule, s);
  // the interface compares the 21 schedules (run 0); their re-runs only say how repeatable an outcome is
  DATA.schedules = sch.filter((x) => !x.replicate);
  DATA.reps = new Map();
  for (const x of sch.filter((q) => q.replicate)) {
    const base = x.schedule.replace(/_r\d+$/, "");
    DATA.reps.set(base, [...(DATA.reps.get(base) || []), x.schedule]);
  }
  for (const r of eps) {
    if (!DATA.ep.has(r.schedule)) DATA.ep.set(r.schedule, new Map());
    DATA.ep.get(r.schedule).set(r.seed, r);
  }
  DATA.seeds = [...new Set(eps.map((r) => r.seed))].sort((a, b) => a - b);
  // robustness of an initial state = share of schedules in which it succeeds
  const grid = sch.filter((x) => !x.replicate);
  DATA.robust = new Map(DATA.seeds.map((s) => [s, d3.mean(grid, (x) => DATA.ep.get(x.schedule).get(s)?.success ?? 0)]));
}

// Why a strategy × latency × horizon cell has no data.
export function missingReason(strat, d, h) {
  if (strat !== "sync" && d === 0) return "identical to Sync d=0: without latency there is nothing to overlap";
  if (strat !== "sync" && d > h) return `infeasible: with d=${d} > h=${h} a new inference would have to start before the previous one returns (RTC also requires h ≥ d)`;
  return "not generated";
}

export function loadRun(id) {
  if (!DATA.runs.has(id)) {
    DATA.runs.set(id, d3.json(`${TASKS[DATA.task].dir}runs/${id}.json`).then(prepareRun));
  }
  return DATA.runs.get(id);
}

// Index chunks: which indices j were executed at which time, so views can split every
// predicted chunk into "executed" and "discarded" parts.
function prepareRun(run) {
  run.bySeed = new Map();
  for (const e of run.episodes) {
    for (const c of e.chunks) { c.execJ = new Map(); c.t0 = null; c.t1 = null; }
    for (let t = 0; t < e.n; t++) {
      const c = e.chunk[t];
      if (c < 0) continue;
      const ch = e.chunks[c];
      ch.execJ.set(e.j[t], t);
      if (ch.t0 === null) ch.t0 = t;
      ch.t1 = t;
    }
    e.seamAt = new Map(e.seams.map((s) => [s.t, s.gap]));
    run.bySeed.set(e.seed, e);
  }
  return run;
}

// Chunk that is being executed at time t (or the most recent one if the robot is idle).
export function activeChunk(e, t) {
  const tt = Math.min(t, e.n - 1);
  for (let k = tt; k >= 0; k--) if (e.chunk[k] >= 0) return e.chunks[e.chunk[k]];
  return null;
}
// Chunk whose inference is in flight at time t (observed but not yet available).
export function pendingChunk(e, t) {
  return e.chunks.find((c) => c.t_obs <= t && t < c.t_avail) || null;
}

// ---- statistics for schedule-level aggregates (A) --------------------------------------------
const Z = 1.96;
function wilson(k, n) {
  if (!n) return [null, null];
  const p = k / n, den = 1 + (Z * Z) / n;
  const c = (p + (Z * Z) / (2 * n)) / den, hw = (Z * Math.sqrt((p * (1 - p)) / n + (Z * Z) / (4 * n * n))) / den;
  return [c - hw, c + hw];
}
function meanCI(vals) {
  const n = vals.length;
  if (!n) return { v: null, lo: null, hi: null, n };
  const v = d3.mean(vals);
  const hw = n > 1 ? (Z * d3.deviation(vals)) / Math.sqrt(n) : 0;
  return { v, lo: v - hw, hi: v + hw, n };
}

// Aggregate of one metric for one schedule over a set of seeds (all seeds by default), with a
// 95 % interval. With `ref`, the value is the paired difference schedule − ref over the same seeds,
// which is the right comparison for our paired design (same initial states under both schedules).
export function aggregate(id, metric, seeds, ref) {
  const key = METRIC_EP[metric];
  const S = seeds ? [...seeds] : DATA.seeds;
  const A = DATA.ep.get(id);
  if (!A) return null;
  if (ref) {
    const B = DATA.ep.get(ref);
    const diffs = S.map((s) => [A.get(s)?.[key], B.get(s)?.[key]]).filter(([a, b]) => a !== null && a !== undefined && b !== null && b !== undefined).map(([a, b]) => a - b);
    return meanCI(diffs);
  }
  const vals = S.map((s) => A.get(s)?.[key]).filter((v) => v !== null && v !== undefined);
  if (metric === "success_rate") {
    const k = d3.sum(vals), n = vals.length;
    const [lo, hi] = wilson(k, n);
    return { v: n ? k / n : null, lo, hi, n };
  }
  return meanCI(vals);
}
// A and B use all three runs of a schedule (run 0 and its two re-runs): per start state the metric is
// averaged over the runs, and with `ref` the paired difference schedule − ref per start state, with a
// 95 % interval over the start states (the start state is the unit, its runs are not independent).
// For success this is (successes of the candidate − successes of the baseline) / (3 × 30).
export function aggregateRuns(id, metric, seeds, ref) {
  const key = METRIC_EP[metric], S = seeds ? [...seeds] : DATA.seeds;
  if (!DATA.ep.get(id) || (ref && !DATA.ep.get(ref))) return null;
  const per = (x, s) => {
    const v = [x, ...reruns(x)].map((k) => DATA.ep.get(k)?.get(s)?.[key]).filter((u) => u !== null && u !== undefined);
    return v.length ? d3.mean(v) : null;
  };
  const vals = S.map((s) => [per(id, s), ref ? per(ref, s) : 0]).filter(([a, b]) => a !== null && b !== null).map(([a, b]) => a - b);
  return meanCI(vals);
}

// false when every episode of the schedule lacks the metric (jump of async d4 h11, see util.NA_JUMP)
export function defined(id, metric) {
  const A = DATA.ep.get(id), key = METRIC_EP[metric] ?? metric;
  return !!A && [...A.values()].some((r) => r[key] !== null && r[key] !== undefined);
}
const METRIC_EP = {
  success_rate: "success", idle_frac_mean: "idle_frac", think_motion_mean: "think_motion_mean", jump_mean: "jump_mean",
};
