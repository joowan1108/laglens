// View C: paired seed table for the chosen pair. One row per initial state (seed):
//   left  — outcome of that start state under the baseline (black) and the candidate (orange):
//           filled = success, empty = failure; the wide cell is the run replayed in D, the narrow
//           cells are the same schedule simply run again (how repeatable the outcome is)
//   right — what the schedule paid in that episode, baseline (●) → candidate (●). Which cost is shown
//           follows the pair (sync pays by standing idle, async by jumps at chunk switches) and can
//           be switched; every cost is a share or a mean per event, so it does not grow just because
//           a failed episode runs longer, and its scale is the same for every pair of the task.
// Rows are grouped by how the outcome changes from baseline to candidate, so the start states that
// flip are listed first and the right part shows whether the flip comes with a change in cost.
import { state, update, bus } from "../state.js";
import { DATA, STRAT_LABEL, label, outcomes, reruns, rerunFlipText, defined } from "../data.js";
import { COLOR, showTip, hideTip, size, NA_JUMP, nStates } from "../util.js";
import { flips } from "./pairs.js";

let root, svg, ctrSel, brush, brushKey = null;
const COSTS = {
  idle: { k: "idle_frac", btn: "Idle", pct: true, who: "what sync pays", name: "share of steps the robot stands idle",
    axis: "share of the episode the robot stands idle, waiting for a plan →" },
  stale: { k: "think_motion_mean", btn: "Outdated plan", who: "what async pays", name: "px the robot moved while a plan was computed (mean per plan)",
    axis: "how far the robot moved while a plan was computed (px, mean per plan; log scale above 1 px) →" },
  jump: { k: "jump_mean", btn: "Jump", who: "what naive async pays", name: "jump at a chunk switch (px, mean per switch)",
    axis: "jump at a chunk switch (px, mean per switch; log scale above 1 px) →" },
};
// the cost that separates the two schedules of the pair: sync with latency pays by waiting, the others by jumps
// Sync's idle share is fixed by the schedule (≈ d/(d+h)), the same in every start state, so against an
// async schedule it would draw identical dumbbells: there C shows the outdated plan instead, which varies
// per start state (async moves while it thinks, sync stands still). Two sync schedules differ by waiting.
function autoCost() {
  const sch = (id) => DATA.schedById.get(id);
  const waits = (id) => sch(id).strategy === "sync" && sch(id).latency > 0;
  const async_ = (id) => sch(id).strategy === "naive" || sch(id).strategy === "inpaint";
  if (waits(state.ref) || waits(state.cand)) return async_(state.ref) || async_(state.cand) ? "stale" : "idle";
  // when neither side has a jump (async d4 h11), the outdated plan is what they pay instead
  return defined(state.ref, "jump_mean") || defined(state.cand, "jump_mean") ? "jump" : "stale";
}
const WHY = {
  idle: "what a waiting schedule pays",
  stale: "what async pays (sync's idle share is the same in every start state)",
  jump: "what separates these two schedules",
};
// with a cost chosen in the header, C shows that cost; with "Success", the cost that separates the pair
const BY_METRIC = { idle_frac_mean: "idle", think_motion_mean: "stale", jump_mean: "jump" };
const costKey = () => BY_METRIC[state.metric] || state.ccost || autoCost();
// one scale per cost and task (all 21 schedules), so a dumbbell means the same in every pair
let domCache = { task: null, d: {} };
function domain(k) {
  if (domCache.task !== DATA.task) domCache = { task: DATA.task, d: {} };
  if (!domCache.d[k]) {
    const ids = new Set(DATA.schedules.map((x) => x.schedule));
    domCache.d[k] = [0, d3.max(DATA.episodes, (r) => (ids.has(r.schedule) ? r[k] ?? 0 : 0))];
  }
  return domCache.d[k];
}
const BANDS = [
  { key: "loss", name: "baseline ✓ → candidate ✗", long: "the candidate fails where the baseline succeeded" },
  { key: "gain", name: "baseline ✗ → candidate ✓", long: "the candidate succeeds where the baseline failed" },
  { key: "bothOk", name: "both ✓", long: "both succeed" },
  { key: "bothFail", name: "both ✗", long: "both fail" },
];

// Called when the task changes (new data): forget the brush geometry.
export function rebuildColumns() { brushKey = null; }

export function initSeedTable() {
  ctrSel = d3.select("#seedControls");
  ctrSel.append("span").attr("class", "ctext");
  // which cost the right side plots: named as a control (with Success in the header it is chosen here,
  // by default the one that separates the pair; with a cost in the header C follows the header)
  const cs = ctrSel.append("span").attr("class", "cseg");
  cs.append("span").attr("class", "lead2").text("right:");
  cs.append("span").attr("class", "seg").selectAll("button").data(Object.keys(COSTS)).join("button").text((d) => COSTS[d].btn)
    .on("click", (ev, d) => { if (!BY_METRIC[state.metric]) update({ ccost: d === autoCost() ? null : d }); });
  root = d3.select("#seedtable");
  svg = root.append("svg");
  rebuildColumns();
  render();
  bus.on("change.seedtable", (keys) => {
    if (["task", "ref", "cand", "seed", "run", "brushed", "hoverSeed", "metric", "ccost"].some((k) => keys.has(k))) render();
  });
}

const outcome = (sched, seed) => DATA.ep.get(sched)?.get(seed)?.success;
function band(seed) {
  const r = outcome(state.ref, seed), c = outcome(state.cand, seed);
  if (r && c) return "bothOk";
  if (!r && !c) return "bothFail";
  return c ? "gain" : "loss";
}

// rows grouped into bands by R→C change; inside a band, robust seeds (succeed under many schedules) first
function layout(top, height) {
  const seeds = [...DATA.seeds];
  const byRobust = (a, b) => DATA.robust.get(b) - DATA.robust.get(a) || a - b;
  const groups = BANDS.map((b) => ({ ...b, seeds: seeds.filter((s) => band(s) === b.key).sort(byRobust) })).filter((g) => g.seeds.length);
  const headH = 15;
  const rh = Math.max(3, Math.min(12, (height - headH * groups.length) / seeds.length));
  const rows = new Map();
  let yy = top;
  for (const g of groups) {
    g.y = yy; yy += headH;
    for (const s of g.seeds) { rows.set(s, { seed: s, y: yy, g: g.key }); yy += rh; }
    g.y1 = yy;
  }
  return { groups, rows, rh, headH, bottom: yy };
}

function render() {
  // how repeatable an outcome is: every schedule was run three times from each start state (run 0 is
  // the one compared and replayed). A start state is marked ≈ when the baseline or the candidate does
  // not give the same outcome in all of its runs: a flip there may be chance.
  const nRe = Math.min(reruns(state.ref).length, reruns(state.cand).length);
  const same = (id, s) => new Set(outcomes(id, s)).size <= 1;
  const noisy = new Set(nRe ? DATA.seeds.filter((s) => !same(state.ref, s) || !same(state.cand, s)) : []);
  const cnt = d3.rollup(DATA.seeds, (v) => v.length, band);
  const flipsN = DATA.seeds.filter((s) => band(s) === "gain" || band(s) === "loss");
  const solid = flipsN.filter((s) => !noisy.has(s)).length;
  const fr = rerunFlipText(state.ref), fc = rerunFlipText(state.cand), f1 = (v) => v;
  // the bands are run 0 (the run replayed in D and E); the test in A uses all three runs
  const T = nRe ? flips(state.ref, state.cand, null) : null;
  const selNote = state.brushed ? ` · <b>${nStates(state.brushed.size)} selected</b> (the counts are over all ${DATA.seeds.length}; the others are dimmed; Esc clears)` : "";
  d3.select("#seedNote").html(`run 0: <b>${cnt.get("gain") || 0} rescued</b>, <b>${cnt.get("loss") || 0} lost</b> of ${DATA.seeds.length} start states
    ${nRe ? `· <b>${solid} of these ${flipsN.length} flips</b> come back in all ${nRe + 1} runs of both schedules; <b>≈</b> marks the others · a plain re-run alone flips ${f1(fr)} (baseline) and ${f1(fc)} (candidate) · <b>all ${T.nr} runs: ${T.better} better, ${T.worse} worse</b>${T.comparable ? (T.sig ? " (framed in A)" : " (not established)") : ""}` : ""}${selNote}`);
  const ck = costKey(), C = COSTS[ck], k = C.k;
  ctrSel.select(".ctext").html(`row = start state · <span class="sw okb"></span><span class="sw okc"></span> success under baseline / candidate, empty = failure${nRe ? " · narrow = run again (click any cell to replay that run)" : ""} · right: what each run paid`);
  ctrSel.select(".cseg").attr("title", BY_METRIC[state.metric] ? "follows the question in the header" : `with Success in the header, C shows a cost: by default ${COSTS[autoCost()].btn.toLowerCase()}, ${WHY[autoCost()]}`)
    .selectAll("button").classed("on", (d) => d === ck).property("disabled", () => !!BY_METRIC[state.metric]);
  const { w, h } = size(root.node());
  svg.attr("width", w).attr("height", h);
  const top = 74, bottom = 30, left = 34;  // room above the rows for the headers and the cost-by-outcome strip
  const L = layout(top, h - top - bottom);
  const { rows, rh } = L;
  const order = [...rows.values()];
  const dim = (seed) => (state.brushed && !state.brushed.has(seed) ? 0.2 : 1);

  // ---- outcome cells: baseline | candidate ----------------------------------------------------
  // per schedule: one wide cell (run 0, the run replayed in D) and one narrow cell per re-run
  const mw = nRe ? 15 : 22, rw = 7, cw = mw + nRe * (rw + 1), gap = 5;
  const cols = [{ id: state.ref, col: COLOR.ref, t: "baseline", txt: COLOR.ref }, { id: state.cand, col: COLOR.cand, t: "candidate", txt: "#9a6a00" }];
  const xpos = (i) => left + i * (cw + gap);
  const matR = xpos(2) - gap + 4;
  svg.selectAll("text.colmark").data(cols, (d, i) => i).join("text").attr("class", "colmark").attr("font-weight", 800).attr("font-size", 9.5)
    .attr("transform", (d, i) => `translate(${xpos(i) + mw / 2 + 3},${top - 4}) rotate(-90)`).attr("fill", (d) => d.txt).text((d) => d.t);
  svg.selectAll("text.remark").data(nRe ? cols : [], (d, i) => i).join("text").attr("class", "remark axis-title").attr("font-size", 8)
    .attr("transform", (d, i) => `translate(${xpos(i) + mw + 1 + (nRe * (rw + 1)) / 2 + 3},${top - 4}) rotate(-90)`).text("again");
  const cellData = [], reData = [];
  for (const r of order) cols.forEach((c, i) => {
    cellData.push({ seed: r.seed, c, i });
    reruns(c.id).slice(0, nRe).forEach((rid, q) => reData.push({ seed: r.seed, c, i, rid, q }));
  });
  const tipCell = (ev, d) => {
    const e = DATA.ep.get(d.c.id).get(d.seed), o = outcomes(d.c.id, d.seed);
    showTip(ev, `<b>start state ${d.seed}</b> · ${d.c.t}: ${label(d.c.id)}<br>${e.success ? "✓ success" : "✗ failure"} · ${DATA.task === "catch" ? `final distance ${Math.round(e.dist_final)} px` : `coverage ${Math.round(e.coverage_final * 100)}%`}
      ${o.length > 1 ? `<br>this schedule succeeds from this start state in <b>${d3.sum(o)} of ${o.length} runs</b>${new Set(o).size > 1 ? " (≈ not repeatable)" : ""}` : ""}
      <br><span class="k">this start state succeeds in ${Math.round(DATA.robust.get(d.seed) * 100)} % of all schedules</span><br><span class="k">click = replay ${d.q === undefined ? "run 0" : `re-run ${d.q + 1}`} of this start state in D and E</span>`);
    if (state.hoverSeed !== d.seed) update({ hoverSeed: d.seed });
  };
  svg.selectAll("rect.c").data(cellData, (d) => `${d.seed}|${d.i}`).join("rect").attr("class", "c")
    .attr("x", (d) => xpos(d.i)).attr("width", mw).attr("height", Math.max(1, rh - 1))
    .attr("fill", (d) => (outcome(d.c.id, d.seed) ? d.c.col : COLOR.fail)).attr("stroke", (d) => (outcome(d.c.id, d.seed) ? "none" : "#d9d9de")).attr("stroke-width", 0.6)
    .attr("opacity", (d) => dim(d.seed)).style("cursor", "pointer")
    .on("mousemove", tipCell)
    .on("mouseleave", () => { hideTip(); update({ hoverSeed: null }); })
    .on("click", (ev, d) => update({ seed: d.seed, run: 0, win: null }))
    .transition().duration(300).attr("y", (d) => rows.get(d.seed).y);
  svg.selectAll("rect.cr").data(reData, (d) => `${d.seed}|${d.i}|${d.q}`).join("rect").attr("class", "cr")
    .attr("x", (d) => xpos(d.i) + mw + 1 + d.q * (rw + 1)).attr("width", rw).attr("height", Math.max(1, rh - 1))
    .attr("fill", (d) => (outcome(d.rid, d.seed) ? d.c.col : COLOR.fail)).attr("stroke", (d) => (outcome(d.rid, d.seed) ? "none" : "#d9d9de")).attr("stroke-width", 0.6)
    .attr("fill-opacity", 0.75).attr("opacity", (d) => dim(d.seed)).style("cursor", "pointer")
    .on("mousemove", tipCell)
    .on("mouseleave", () => { hideTip(); update({ hoverSeed: null }); })
    .on("click", (ev, d) => update({ seed: d.seed, run: d.q + 1, win: null }))
    .transition().duration(300).attr("y", (d) => rows.get(d.seed).y);
  // the run replayed in D and E: its cells in the selected row get a dark outline
  const runCells = rows.has(state.seed) ? cols.map((c, i) => ({ i, x: state.run ? xpos(i) + mw + 1 + (state.run - 1) * (rw + 1) : xpos(i), w: state.run ? rw : mw })) : [];
  svg.selectAll("rect.runsel").data(runCells).join("rect").attr("class", "runsel").attr("pointer-events", "none")
    .attr("x", (d) => d.x - 1).attr("width", (d) => d.w + 2).attr("y", () => rows.get(state.seed).y - 1).attr("height", rh + 1)
    .attr("fill", "none").attr("stroke", "#1d1d1f").attr("stroke-width", 1.4);

  // row labels
  svg.selectAll("text.rl").data(order, (d) => d.seed).join("text").attr("class", "rl axis-title")
    .style("font-size", `${Math.min(9.5, rh - 0.5)}px`).attr("x", left - 4).attr("text-anchor", "end").attr("dy", "0.8em")
    .attr("font-weight", (d) => (d.seed === state.seed ? 800 : 400)).attr("fill", (d) => (d.seed === state.seed ? COLOR.sel : null))
    .text((d) => (rh >= 9.5 || d.seed === state.seed ? d.seed : "")).style("cursor", "pointer")
    .on("click", (ev, d) => update({ seed: d.seed, win: null }))
    .transition().duration(300).attr("y", (d) => d.y);
  const matW = matR - left;
  svg.selectAll("text.nz").data(order.filter((r) => noisy.has(r.seed)), (d) => d.seed).join("text").attr("class", "nz")
    .attr("x", matR + 3).attr("dy", "0.8em").attr("font-size", Math.min(11, rh * 0.8)).attr("font-weight", 700).attr("fill", COLOR.muted)
    .style("cursor", "help").text("≈")
    .on("mousemove", (ev, d) => showTip(ev, `<b>≈ not repeatable</b>: from start state ${d.seed}, the baseline or the candidate does not give the same outcome in all three runs, so a flip here may be chance`))
    .on("mouseleave", hideTip)
    .transition().duration(300).attr("y", (d) => d.y - 1);

  // ---- paired shift (dumbbells) ---------------------------------------------------------------
  const dl = matR + 26, dr = w - 24;  // room for the last tick label ("60%")
  const [, hi] = domain(k);
  const x = C.pct
    ? d3.scaleLinear().domain([0, Math.max(0.1, Math.ceil(hi * 10) / 10)]).range([dl, dr])
    : d3.scaleSymlog().constant(1).domain([0, hi * 1.05]).range([dl, dr]);
  const [d0, d1] = x.domain();
  const ticks = C.pct ? x.ticks(5) : [0, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].filter((t) => t >= d0 && t <= d1);
  svg.selectAll("g.dgrid").data([0]).join("g").attr("class", "gridline dgrid").attr("transform", `translate(0,${L.bottom})`)
    .call(d3.axisBottom(x).tickValues(ticks).tickSize(-(L.bottom - top)).tickFormat("")).call((g) => g.select(".domain").remove()).lower();
  svg.selectAll("g.dax").data([0]).join("g").attr("class", "axis dax").attr("transform", `translate(0,${L.bottom})`)
    .call(d3.axisBottom(x).tickValues(ticks).tickSize(3).tickFormat(C.pct ? d3.format(".0%") : d3.format("~s"))).call((g) => g.select(".domain").attr("stroke", "#c9c9cf"));
  svg.selectAll("text.dxt").data([0]).join("text").attr("class", "axis-title dxt").attr("x", dr).attr("y", L.bottom + 26).attr("text-anchor", "end")
    .text(C.axis);
  svg.selectAll("text.dht").data([0]).join("text").attr("class", "dht").attr("x", dl).attr("y", 13).attr("font-size", 10.5).attr("font-weight", 700)
    .html(`<tspan fill="${COLOR.ref}">●</tspan> baseline → <tspan fill="${COLOR.cand}">●</tspan> candidate`);
  svg.selectAll("text.dht2").data([0]).join("text").attr("class", "dht2 axis-title").attr("x", dl).attr("y", 26).attr("font-size", 9)
    .text(`${C.name}, in the same start state`);
  const naSide = [["baseline", state.ref], ["candidate", state.cand]].filter(([, id]) => !defined(id, k)).map(([w_]) => w_);
  svg.selectAll("text.dna").data(naSide.length ? [0] : []).join("text").attr("class", "dna axis-title").attr("x", dr).attr("y", 13).attr("text-anchor", "end")
    .attr("font-size", 9).text(`${C.btn}: n/a for the ${naSide.join(" and ")}`)
    .on("mousemove", (ev) => showTip(ev, `<b>n/a</b>: ${NA_JUMP}`)).on("mouseleave", hideTip);

  // brush over the dumbbell rows = select seeds (cross-filters A, dims rows)
  const bkey = `${w}x${h}|${state.ref}|${state.cand}|${nRe}`;
  const bg = svg.selectAll("g.brush").data([0]).join("g").attr("class", "brush");
  if (bkey !== brushKey) {
    brushKey = bkey;
    brush = d3.brushY().extent([[dl - 8, top], [dr, L.bottom]]).on("end", (ev) => {
      if (!ev.sourceEvent) return;
      if (!ev.selection) { update({ brushed: null }); return; }
      const [y0, y1] = ev.selection;
      const set = new Set(order.filter((r) => r.y + rh / 2 >= y0 && r.y + rh / 2 <= y1).map((r) => r.seed));
      update({ brushed: set.size ? set : null });
    });
    bg.call(brush);
    if (state.brushed) bg.call(brush.move, null);
  }
  if (!state.brushed && d3.brushSelection(bg.node())) bg.call(brush.move, null);

  // band headers: label, count, median R and C value as ticks; click = select band
  const bands = L.groups;
  const med = (g, which) => d3.median(g.seeds, (s) => DATA.ep.get(which).get(s)[k]) ?? null;
  const bh = svg.selectAll("g.band").data(bands, (g) => g.key).join((en) => {
    const q = en.append("g").attr("class", "band").style("cursor", "pointer");
    // the text is drawn over the median ticks with a halo, so a tick never strikes through it
    q.append("rect").attr("class", "bb"); q.append("line").attr("class", "mr"); q.append("line").attr("class", "mc");
    q.append("text").attr("class", "bt");
    return q;
  }).attr("transform", (g) => `translate(0,${g.y})`).raise();
  bh.select(".bb").attr("x", 2).attr("y", 1).attr("width", w - 4).attr("height", L.headH - 2).attr("rx", 3).attr("fill", "#f2f2f5");
  bh.select(".bt").attr("x", 6).attr("y", L.headH - 4).attr("font-size", 10).attr("font-weight", 700)
    .attr("stroke", "#f2f2f5").attr("stroke-width", 4).attr("paint-order", "stroke").attr("stroke-linejoin", "round")
    .text((g) => { const z = g.seeds.filter((x) => noisy.has(x)).length; return `${g.name}  ${g.seeds.length}${z && (g.key === "gain" || g.key === "loss") ? `  (≈ ${z} not repeatable)` : ""}`; });
  for (const [cls, which, col] of [["mr", state.ref, COLOR.ref], ["mc", state.cand, COLOR.cand]]) {
    bh.select(`.${cls}`).attr("display", (g) => (med(g, which) === null ? "none" : null)).attr("x1", (g) => x(med(g, which) ?? 0)).attr("x2", (g) => x(med(g, which) ?? 0)).attr("y1", 2).attr("y2", L.headH - 1)
      .attr("stroke", col).attr("stroke-width", 2.5);
  }
  // a drag that starts on a band header selects start states like one started on the rows: the press is
  // handed to the brush (at the same point, kept inside its area); a plain click still selects the band
  bh.on("mousedown", (ev) => {
    if (ev.button !== 0) return;
    const ov = svg.select("g.brush .overlay").node();
    if (!ov) return;
    const r = ov.getBoundingClientRect();
    const cx = Math.max(r.left + 1, Math.min(r.right - 1, ev.clientX));
    ev.preventDefault();
    ov.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX: cx, clientY: ev.clientY, screenX: ev.screenX, screenY: ev.screenY }));
  })
    .on("click", (ev, g) => update({ brushed: new Set(g.seeds) }))
    .on("mousemove", (ev, g) => showTip(ev, `<b>${g.long}</b>: ${g.seeds.length} start states<br><span class="k">median ${C.name}:</span> baseline ${fmt(med(g, state.ref), k)} → candidate ${fmt(med(g, state.cand), k)} (ticks)<br><span class="k">click = select these start states (A and B recompute on them)</span>`))
    .on("mouseleave", hideTip);

  const focus = (s) => s === state.seed || s === state.hoverSeed;
  // a cost that is the same in every start state for both schedules (e.g. sync's idle share, fixed by
  // d and h) would draw identical dumbbells: say it in one line instead
  const valsOf = (id) => DATA.seeds.map((sd) => DATA.ep.get(id).get(sd)?.[k]).filter((v) => v !== null && v !== undefined);
  const flat = (id) => { const v = valsOf(id); return v.length > 0 && d3.max(v) - d3.min(v) < (C.pct ? 0.03 : 0.5); };
  // sync's idle share is set by d and h (≈ d/(d+h)); it varies only where an episode ends mid-wait
  // idle: sync's share is fixed by d and h, async's is ~0 (only its start-up wait)
  const fixedIdle = (id) => k === "idle_frac" && (DATA.schedById.get(id).strategy === "sync" || flat(id));
  const constant = (fixedIdle(state.ref) && fixedIdle(state.cand)) || (flat(state.ref) && flat(state.cand));
  svg.selectAll("text.dconst").data(constant ? [0] : []).join("text").attr("class", "dconst").attr("x", (dl + dr) / 2).attr("y", (top + L.bottom) / 2)
    .attr("text-anchor", "middle").attr("font-size", 12).attr("fill", COLOR.muted)
    .text(() => `${C.btn}: baseline ${fmt(d3.median(valsOf(state.ref)), k)}, candidate ${fmt(d3.median(valsOf(state.cand)), k)} in every start state (fixed by the schedule)`);
  // T4 (does the cost go with failure?): the run-0 episodes of both schedules split by outcome, on the
  // dumbbells' scale type, with medians and a common-language effect size: in how many of all
  // (failed, succeeded) pairs of episodes the failed one paid more
  const hdrEnd = svg.select("text.dht2").node()?.getComputedTextLength() ?? 0;
  // drawn on the dumbbells' own x axis, just above the rows: ✗ = failed, ✓ = succeeded
  const sx0 = dl, sx1 = dr;
  const epsAll = [state.ref, state.cand].flatMap((id, ri) => DATA.seeds.map((s_) => DATA.ep.get(id).get(s_)).filter((e) => e && e[k] !== null && e[k] !== undefined).map((e) => ({ v: e[k], ok: e.success, ri, seed: e.seed })));
  const fail = epsAll.filter((e) => !e.ok), succ = epsAll.filter((e) => e.ok);
  const showStrip = !constant && fail.length && succ.length;
  const xs = x;
  let auc = null;
  // common-language effect size: in how many (failed, succeeded) pairs the failed episode paid more;
  // per schedule too, since pooling two schedules with different cost levels could create the effect
  const cl = (F, S_) => { if (!F.length || !S_.length) return null; let w_ = 0; for (const f of F) for (const s_ of S_) w_ += f.v > s_.v ? 1 : f.v === s_.v ? 0.5 : 0; return w_ / (F.length * S_.length); };
  const aucR = cl(fail.filter((e) => e.ri === 0), succ.filter((e) => e.ri === 0)), aucC = cl(fail.filter((e) => e.ri === 1), succ.filter((e) => e.ri === 1));
  if (showStrip) auc = cl(fail, succ);
  const pc = (v) => (v === null ? "–" : `${Math.round(v * 100)} %`);
  const rowsS = showStrip ? [{ t: "✗", d: fail, y: top - 30 }, { t: "✓", d: succ, y: top - 16 }] : [];
  const st_ = svg.selectAll("g.ostrip").data(rowsS, (r) => r.t).join((en) => { const g = en.append("g").attr("class", "ostrip"); g.append("text").attr("class", "ol"); g.append("line").attr("class", "om"); return g; })
    .attr("transform", (r) => `translate(0,${r.y})`);
  st_.select(".ol").attr("x", sx0 - 8).attr("y", 3.5).attr("text-anchor", "end").attr("font-size", 10).attr("font-weight", 700).attr("fill", COLOR.muted).text((r) => r.t);
  st_.selectAll("circle").data((r) => r.d).join("circle").attr("cx", (e) => xs(e.v)).attr("r", 2.4).attr("fill", (e) => (e.ri ? COLOR.cand : COLOR.ref)).attr("fill-opacity", 0.55)
    .style("cursor", "pointer").on("mousemove", (ev, e) => showTip(ev, `<b>start state ${e.seed}</b> · ${e.ri ? "candidate" : "baseline"} (run 0)<br>${C.name}: ${fmt(e.v, k)} · ${e.ok ? "✓ succeeded" : "✗ failed"}<br><span class="k">click = replay it</span>`))
    .on("mouseleave", hideTip).on("click", (ev, e) => update({ seed: e.seed, run: 0, win: null }));
  st_.select(".om").attr("x1", (r) => xs(d3.median(r.d, (e) => e.v))).attr("x2", (r) => xs(d3.median(r.d, (e) => e.v))).attr("y1", -6).attr("y2", 6).attr("stroke", COLOR.ink).attr("stroke-width", 2);
  svg.selectAll("text.oauc").data(showStrip ? [0] : []).join("text").attr("class", "oauc").attr("x", sx1).attr("y", naSide.length ? 26 : 13).attr("text-anchor", "end").attr("font-size", 9).attr("fill", COLOR.ink)
    .text(() => `run 0, ✗ failed vs. ✓ succeeded: the failed one paid more in ${pc(aucR)} (baseline), ${pc(aucC)} (candidate) of pairs`)
    .each(function () {  // shorter wording where the header line leaves less room
      const used = (naSide.length ? svg.select("text.dht2") : svg.select("text.dht")).node();
      const room = sx1 - dl - (used ? used.getComputedTextLength() : 0) - 16;
      for (const t of [this.textContent, `failed paid more: ${pc(aucR)} baseline, ${pc(aucC)} candidate`, `failed paid more: ${pc(aucR)} · ${pc(aucC)}`]) { this.textContent = t; if (this.getComputedTextLength() <= room) break; }
    })
    .on("mousemove", (ev) => showTip(ev, `<b>does this cost go with failure?</b> Every run-0 episode of both schedules, split by outcome (dots; tick = median).<br>Among each schedule's own episodes, the failed one paid more in <b>${pc(aucR)}</b> (baseline) and <b>${pc(aucC)}</b> (candidate) of (failed, succeeded) pairs; both together ${pc(auc)} (50 % = no association).<br>An association, not a cause: the cost can also follow a hard start state (a failing episode runs longer and switches plans in harder positions).`))
    .on("mouseleave", hideTip);
  const db = svg.selectAll("g.db").data(constant ? [] : order, (r) => r.seed).join((en) => {
    const q = en.append("g").attr("class", "db").style("cursor", "pointer");
    q.append("rect").attr("class", "hit"); q.append("line").attr("class", "bar");
    q.append("circle").attr("class", "pr"); q.append("circle").attr("class", "pc");
    return q;
  }).attr("opacity", (r) => dim(r.seed)).raise();
  db.transition().duration(300).attr("transform", (r) => `translate(0,${r.y + rh / 2})`);
  const rad = Math.max(1.8, Math.min(3.4, rh * 0.34));
  const val = (r, which) => DATA.ep.get(which).get(r.seed)[k];
  const has = (r, which) => val(r, which) !== null && val(r, which) !== undefined;
  const vx = (r, which) => x(val(r, which) ?? 0);
  db.select(".hit").attr("pointer-events", "all").attr("x", dl - 8).attr("y", -rh / 2).attr("width", dr - dl + 8).attr("height", rh)
    .attr("fill", (r) => (focus(r.seed) ? "#e6e6eb" : "transparent"));
  db.select(".bar").attr("display", (r) => (has(r, state.ref) && has(r, state.cand) ? null : "none")).attr("x1", (r) => vx(r, state.ref)).attr("x2", (r) => vx(r, state.cand))
    .attr("stroke", (r) => (focus(r.seed) ? COLOR.sel : "#b4b4bc")).attr("stroke-width", (r) => (focus(r.seed) ? 2 : 1.2));
  db.select(".pr").attr("display", (r) => (has(r, state.ref) ? null : "none")).attr("cx", (r) => vx(r, state.ref)).attr("r", rad).attr("fill", COLOR.ref);
  db.select(".pc").attr("display", (r) => (has(r, state.cand) ? null : "none")).attr("cx", (r) => vx(r, state.cand)).attr("r", rad).attr("fill", COLOR.cand).attr("stroke", "#fff").attr("stroke-width", 0.5);
  db.on("mousemove", (ev, r) => {
    const a = DATA.ep.get(state.ref).get(r.seed), c = DATA.ep.get(state.cand).get(r.seed);
    showTip(ev, `<b>start state ${r.seed}</b> · ${BANDS.find((b) => b.key === band(r.seed)).long}<br>
      <span class="k">baseline</span> ${fmt(a[k], k)} ${a.success ? "✓" : "✗"} → <span class="k">candidate</span> ${fmt(c[k], k)} ${c.success ? "✓" : "✗"}
      <span class="k">(${C.name})</span><br><span class="k">click = open episode · drag vertically = select start states</span>`);
    if (state.hoverSeed !== r.seed) update({ hoverSeed: r.seed });
  }).on("mouseleave", () => { hideTip(); update({ hoverSeed: null }); })
    .on("click", (ev, r) => update({ seed: r.seed, win: null }));
  // the rows sit above the brush, so a press on them is handed to it: dragging over rows still selects
  db.on("mousedown.fwd", (ev) => {
    if (ev.button !== 0) return;
    const ov = svg.select("g.brush .overlay").node(); if (!ov) return;
    const r_ = ov.getBoundingClientRect();
    ev.preventDefault();
    ov.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1,
      clientX: Math.max(r_.left + 1, Math.min(r_.right - 1, ev.clientX)), clientY: ev.clientY, screenX: ev.screenX, screenY: ev.screenY }));
  });

  // selected / hovered row outline across the matrix
  const hl = [state.seed, state.hoverSeed].filter((s) => s !== null && rows.has(s));
  svg.selectAll("rect.rowsel").data(hl).join("rect").attr("class", "rowsel").attr("pointer-events", "none")
    .attr("x", left - 1.5).attr("width", matW + 3).attr("height", rh + 1).attr("fill", "none")
    .attr("stroke", (d) => (d === state.seed ? COLOR.sel : "#555")).attr("stroke-width", (d) => (d === state.seed ? 1.8 : 1))
    .attr("stroke-dasharray", (d) => (d === state.seed ? null : "3 2")).attr("y", (d) => rows.get(d).y - 1).raise();
  svg.selectAll("rect.runsel").raise();

}

function fmt(v, k) {
  if (v === null || v === undefined) return "n/a";
  if (k === "idle_frac") return `${Math.round(v * 100)}%`;
  const a = Math.abs(v);
  return a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2);
}

export function resizeSeedTable() { render(); }
