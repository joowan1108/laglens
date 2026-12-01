// View A, Pair Overview: every comparison LagLens makes, each drawn exactly once, so that the pair is
// chosen from what the data show. Only pairs with one cause are compared (data.comparable), and the
// layout is built from that rule instead of hatching a full matrix (no mirrored cells, no diagonal):
//   · one lower triangle per latency (d = 4 above, d = 2 below): which strategy and h to choose at a
//     latency; row = candidate, column = baseline (columns are named on the diagonal);
//   · a latency-cost grid beside d = 4: the same strategy and h at a higher latency (d0→2, d0→4, 2→4;
//     async starts from sync d0, since at d = 0 all strategies are the same schedule);
//   · a small d = 0 triangle beside d = 2: sync's horizons without latency.
// 36 + 36 + 27 + 3 = the 102 comparable pairs. A cell's colour is the mean paired difference candidate −
// baseline over the same start states for the question chosen in the bar (purple = candidate better,
// grey = worse), over all three runs of each schedule; a dark frame marks success differences that are
// unlikely to be chance (see seedTest below; costs are described, not tested). Click a cell = that pair;
// "⇄ swap" exchanges baseline and candidate.
import { state, update, bus } from "../state.js";
import { DATA, STRATEGIES, STRAT_SHORT, HORIZONS, LATENCIES, label, aggregate, aggregateRuns, comparable, whyNot, reruns, rerunFlipText, defined } from "../data.js";
import { COLOR, STRAT_COLOR, STRAT_SYMBOL, STRAT_GLYPH, METRICS, fmtMetric, showTip, hideTip, size, NA_JUMP } from "../util.js";

const BETTER = "#5e3c99", WORSE = "#8a8a92", MID = "#f7f7f8";
// The colour scale is fixed per question and task, so a colour means the same difference under every
// filter: ±60 points for success and idle share; for the px costs the largest paired difference
// among the comparable pairs of the task.
let scaleCache = { key: null, v: 0.6 };
function scale() {
  if (METRICS[state.metric].pct) return 0.6;
  const key = `${DATA.task}|${state.metric}`;
  if (scaleCache.key !== key) {
    const ids = DATA.schedules.map((x) => x.schedule);
    // 75th percentile of |difference| over the comparable pairs, so that one extreme schedule (Catch
    // naive d4 h4 jumps) does not wash out every other cell; larger values take the end colour
    const vs = [];
    for (const a of ids) for (const b of ids) if (a < b && comparable(a, b)) { const v = aggregateRuns(b, state.metric, null, a).v; if (v !== null) vs.push(Math.abs(v)); }
    scaleCache = { key, v: Math.max(1, d3.quantile(vs.sort(d3.ascending), 0.75)) };
  }
  return scaleCache.v;
}
const isSuccess = () => state.metric === "success_rate";
let root, svg, noteSel, hoverId = null;

export function initPairs() {
  root = d3.select("#pairs");
  svg = root.append("svg");
  noteSel = d3.select("#pairNote");
  const ctr = d3.select("#pairControls");
  // "my latency": which latency the ranking strip ranks (and which triangle is named as yours)
  ctr.append("span").attr("class", "lead2").text("my latency");
  const seg = ctr.append("span").attr("class", "seg dseg").attr("title", "the latency your robot has: the ranking lists the schedules at that latency");
  seg.selectAll("button").data([2, 4]).join("button").text((d) => `d = ${d}`).on("click", (ev, d) => update({ dfocus: d }));
  ctr.append("button").attr("class", "swap").attr("title", "exchange baseline and candidate (every view follows)").text("⇄ swap")
    .on("click", () => update({ ref: state.cand, cand: state.ref }));
  ctr.append("span").attr("class", "plgwrap");
  ctr.select(".plgwrap").html(`<span class="plg" title="candidate − baseline, percentage points of success on the same start states"><span class="it"><span class="lo"></span> <span class="ramp"></span> <span class="hi"></span></span>
    <span class="it fritem"><span class="fr"></span><span class="fam">unlikely chance (FDR 5 %)</span></span>
    <span class="it"><span class="cu"></span>current pair</span></span>`);
  bus.on("change.pairs", (keys) => {
    if (["task", "ref", "cand", "metric", "brushed", "dfocus", "blocked"].some((k) => keys.has(k))) render();
  });
  render();
}
export function resizePairs() { render(); }

// higher is better only for the success rate; the other questions are costs (lower is better)
const sign = () => (state.metric === "success_rate" ? 1 : -1);
// the nine strategy × h families, in the order of rows and columns
const FAM = STRATEGIES.flatMap((s) => HORIZONS.map((h) => ({ s, h })));
const sid = (f, d) => `${f.s}_d${d}_h${f.h}`;
const LAT = [{ k: "0→2", a: 0, b: 2 }, { k: "0→4", a: 0, b: 4 }, { k: "2→4", a: 2, b: 4 }];
// the baseline of a latency step: async has no d = 0 schedule, it starts from sync d0 (the same schedule)
const from = (f, d) => (d === 0 ? `sync_d0_h${f.h}` : sid(f, d));

// The cells, each a (baseline, candidate) pair with its place: block (d4, d2, lat, d0), row, column.
function layoutCells() {
  const cells = [];
  for (const d of [4, 2]) FAM.forEach((fr, i) => FAM.forEach((fc, j) => {
    if (j < i) cells.push({ block: `d${d}`, i, j, r: sid(fc, d), c: sid(fr, d) });
  }));
  FAM.forEach((f, i) => LAT.forEach((L, j) => cells.push({ block: "lat", i, j, r: from(f, L.a), c: sid(f, L.b) })));
  const S0 = FAM.filter((f) => f.s === "sync");
  S0.forEach((fr, i) => S0.forEach((fc, j) => { if (j < i) cells.push({ block: "d0", i, j, r: sid(fc, 0), c: sid(fr, 0) }); }));
  return cells.filter((q) => DATA.schedById.has(q.r) && DATA.schedById.has(q.c));
}

function render() {
  const seeds = state.brushed;
  const M = scale(), Mt0 = METRICS[state.metric];
  const cells = layoutCells().map((q) => {
    const a = aggregateRuns(q.c, state.metric, seeds, q.r);
    const f = isSuccess() ? flips(q.r, q.c, seeds) : null;  // only the outcome is tested; costs are described
    return { ...q, v: a.v, lo: a.lo, hi: a.hi, n: a.n, f, sig: !!f && f.sig, na: a.v === null };
  });
  const lim = Mt0.pct ? "60" : `${Math.round(M)} px or more`;
  d3.select("#pairControls .lo").text(isSuccess() ? `worse −${lim}` : `pays more +${lim}`);
  d3.select("#pairControls .hi").text(isSuccess() ? `+${lim} better` : `−${lim} pays less`);
  const col = (v) => {
    const t = Math.max(-1, Math.min(1, (v * sign()) / M));
    return t >= 0 ? d3.interpolateRgb(MID, BETTER)(t) : d3.interpolateRgb(MID, WORSE)(-t);
  };
  d3.select("#pairControls .fritem").style("display", isSuccess() && !seeds ? null : "none");
  d3.select("#pairControls .dseg").selectAll("button").classed("on", (d) => d === state.dfocus);
  d3.select("#pairControls .fam").attr("title", `all three runs of both schedules: exact sign-flip test on the start states (successes of the candidate minus the baseline's, 0–3 each), Benjamini–Hochberg corrected over the ${qValues().size} compared pairs (false discovery rate 5 %)`);
  // the current pair, in either orientation (⇄ swap shows it from the other side)
  const cur = cells.find((q) => (q.r === state.ref && q.c === state.cand) || (q.r === state.cand && q.c === state.ref));
  const flipped = cur && cur.r === state.cand;
  // the note is complete before the panel is measured, so a longer note shrinks the cells instead of covering them
  noteSel.html((state.blocked ? `<span class="moved">${state.blocked}</span> · ` : "") + (flipped ? `<span class="moved">the pair is swapped: its cell shows ${label(state.cand)} − ${label(state.ref)}, the other way round</span> · ` : "") + (seeds
    ? `Cell = ${isSuccess() ? "success" : Mt0.btn.toLowerCase()} difference (all three runs) on the <b>${seeds.size} start states selected in C</b> · <b>no frames</b>: the selection was made from these outcomes, so testing it again would be circular (Esc clears)`
    : `${isSuccess() ? `Cell = candidate's success minus the baseline's on the same ${DATA.seeds.length} start states, all three runs of each`
      : `Cell = how much less (purple) or more (grey) the candidate pays: <b>${Mt0.label}</b> · no frames: costs are not tested`} · triangles: row = candidate, column = baseline (named on the diagonal) · latency cost: lower → higher latency · only pairs with one cause are compared, each once · <b>click a cell</b> to compare`));
  const { w, h } = size(root.node());
  svg.attr("width", w).attr("height", h);

  // ---- geometry: two triangles stacked (d4, d2) with the latency grid / d0 triangle to their right
  const SW = w >= 380 ? Math.max(150, Math.min(240, Math.floor(w * (w < 700 ? 0.32 : 0.36)))) : 0;
  const LW = 92, top = 34, gapS = 3, gapB = 14, gapG = 12;   // row labels, header, strategy gap, block gap, grid gap
  const availW = w - SW - LW - 6, availH = h - top - 4;
  const cs = Math.max(7, Math.min(34, Math.floor(Math.min((availW - 2 * gapS - gapG) / 12, (availH - 4 * gapS - gapB) / 18))));
  const x0 = LW + 2;
  const fx = (j) => x0 + j * cs + Math.floor(j / 3) * gapS;            // triangle columns (families)
  const gx0 = fx(9) + gapG, gx = (j) => gx0 + j * cs;                   // latency grid / d0 triangle columns
  const by = { d4: top, d2: top + 9 * cs + 2 * gapS + gapB };
  const fy = (blk, i) => by[blk] + i * cs + Math.floor(i / 3) * gapS;   // rows (families)
  const pos = (q) => q.block === "lat" ? [gx(q.j), fy("d4", q.i)] : q.block === "d0" ? [gx(q.j), fy("d2", q.i)] : [fx(q.j), fy(q.block, q.i)];
  const lf = Math.max(6, Math.min(11, cs - 3));
  const involved = (q) => !hoverId || q.r === hoverId || q.c === hoverId;

  // block labels and row labels (one per family and block; hover = show every cell with that schedule)
  const blocks = [4, 2].map((d) => ({ d, k: `d${d}` }));
  svg.selectAll("text.blk").data(blocks, (b) => b.k).join("text").attr("class", "blk")
    .attr("transform", (b) => `translate(10,${by[b.k] + (9 * cs + 2 * gapS) / 2}) rotate(-90)`).attr("text-anchor", "middle")
    .attr("font-size", 11).attr("font-weight", 800).attr("fill", (b) => (b.d === state.dfocus ? COLOR.ink : COLOR.muted))
    .text((b) => `d = ${b.d}${b.d === state.dfocus ? " · my latency" : ""}`);
  const rowLabs = blocks.flatMap((b) => FAM.map((f, i) => ({ id: sid(f, b.d), f, i, blk: b.k })));
  svg.selectAll("g.rowL").data(rowLabs, (q) => q.id).join((en) => { const g = en.append("g").attr("class", "rowL"); g.append("text").attr("class", "tx"); return g; })
    .attr("transform", (q) => `translate(${x0 - 4},${fy(q.blk, q.i) + cs / 2 + 3.5})`).style("cursor", "default")
    .call((g) => g.select(".tx").attr("text-anchor", "end").style("font-size", `${lf}px`)
      .attr("font-weight", (q) => (q.id === state.ref || q.id === state.cand ? 800 : 400))
      .attr("fill", (q) => (q.id === state.cand ? "#9a6a00" : q.id === state.ref ? COLOR.ref : COLOR.muted))
      .html((q) => `<tspan fill="${STRAT_COLOR[q.f.s]}">${STRAT_GLYPH[q.f.s]}</tspan> ${STRAT_SHORT[q.f.s]} h${q.f.h}`))
    .on("mouseenter", (ev, q) => { hoverId = q.id; render(); }).on("mouseleave", () => { hoverId = null; render(); });
  // column names on each triangle's empty diagonal (strategy glyph + h)
  const diag = blocks.flatMap((b) => FAM.map((f, i) => ({ k: `${b.k}${i}`, f, x: fx(i), y: fy(b.k, i) })))
    .concat(FAM.filter((f) => f.s === "sync").map((f, i) => ({ k: `d0${i}`, f, x: gx(i), y: fy("d2", i) })));
  svg.selectAll("text.dg").data(diag, (q) => q.k).join("text").attr("class", "dg").attr("pointer-events", "none")
    .attr("x", (q) => q.x + (cs - 1) / 2).attr("y", (q) => q.y + (cs - 1) / 2 + 3.5).attr("text-anchor", "middle")
    .style("font-size", `${Math.max(6, Math.min(10, cs * 0.38))}px`).attr("font-weight", 700)
    .html((q) => `<tspan fill="${STRAT_COLOR[q.f.s]}">${STRAT_GLYPH[q.f.s]}</tspan><tspan fill="${COLOR.muted}">${q.f.h}</tspan>`);
  // headers: the latency grid and the d = 0 triangle
  const heads = [
    ...LAT.map((L, j) => ({ k: `L${j}`, x: gx(j) + cs / 2, y: top - 4, t: `${L.a}→${L.b}`, rot: false })),
    { k: "Lt", x: gx0 + 1.5 * cs, y: top - 18, t: "latency cost", rot: false, b: true },
    { k: "D0", x: gx0 + 1 * cs, y: fy("d2", 0) - 4, t: "d = 0 (sync)", rot: false, b: true },
    { k: "Tt", x: fx(0), y: top - 18, t: "same latency: row = candidate, column = baseline", rot: false, left: true, b: true },
  ];
  svg.selectAll("text.hd").data(heads, (q) => q.k).join("text").attr("class", "hd")
    .attr("x", (q) => q.x).attr("y", (q) => q.y).attr("text-anchor", (q) => (q.left ? "start" : "middle"))
    .style("font-size", (q) => (q.b ? "10px" : `${Math.max(5.5, Math.min(9.5, cs * 0.3))}px`)).attr("font-weight", (q) => (q.b ? 700 : 600)).attr("fill", (q) => (q.b ? COLOR.ink : COLOR.muted)).text((q) => q.t)
    .each(function (q) { if (q.k === "Tt") { const room = gx0 - 8 - fx(0); for (const t of ["same latency: row = candidate, column = baseline", "same latency: row = candidate", "same latency"]) { this.textContent = t; if (this.getComputedTextLength() <= room) break; } } });

  // cells
  const ck = (q) => `${q.block}|${q.r}|${q.c}`;
  const sel = svg.selectAll("rect.pc").data(cells, ck).join("rect").attr("class", "pc")
    .attr("x", (q) => pos(q)[0]).attr("y", (q) => pos(q)[1]).attr("width", cs - 1).attr("height", cs - 1)
    .attr("fill", (q) => (q.na ? "#fff" : col(q.v))).attr("opacity", (q) => (involved(q) ? 1 : 0.18))
    .attr("stroke-width", (q) => (q.sig ? 1.6 : 1)).attr("stroke", (q) => (q.sig ? COLOR.ink : q.na ? "#e3e3e8" : "none")).style("cursor", "pointer");
  const showNum = cs >= 22;
  svg.selectAll("text.pv").data(showNum ? cells : [], ck).join("text").attr("class", "pv")
    .attr("pointer-events", "none").attr("x", (q) => pos(q)[0] + (cs - 1) / 2).attr("y", (q) => pos(q)[1] + (cs - 1) / 2 + 3.5)
    .attr("text-anchor", "middle").attr("font-size", Math.min(11, cs * 0.4)).attr("font-weight", (q) => (q.sig ? 700 : 400)).attr("opacity", (q) => (involved(q) ? 1 : 0.18))
    .attr("fill", (q) => (q.na ? COLOR.muted : Math.abs(q.v) / M > 0.5 ? "#fff" : COLOR.ink))
    .text((q) => { if (q.na) return "n/a"; const k = Math.round(q.v * (Mt0.pct ? 100 : 1)); return k > 0 ? `+${k}` : k < 0 ? `−${-k}` : "0"; });
  sel.on("mousemove", (ev, q) => {
    const Mt = METRICS[state.metric];
    const what = q.block === "lat" ? "<span class=\"k\">what more latency costs</span><br>" : q.block === "d0" ? "<span class=\"k\">sync without latency, other h</span><br>" : "<span class=\"k\">same latency, other strategy or h</span><br>";
    if (q.na) {
      const who = [q.r, q.c].filter((id) => !defined(id, state.metric)).map(label).join(" and ");
      showTip(ev, `${what}<b>baseline</b> ${label(q.r)}<br><b>candidate</b> ${label(q.c)}<br><b>n/a</b> for ${who}: ${NA_JUMP}<br><span class="k">click = compare this pair in all views</span>`);
      return;
    }
    const rel = q.f, better = q.v * sign() > 0;
    showTip(ev, `${what}<b>baseline</b> ${label(q.r)}<br><b>candidate</b> ${label(q.c)}<br>
      ${Mt.label}, all three runs: ${fmtMetric(state.metric, aggregateRuns(q.r, state.metric, seeds).v)} → ${fmtMetric(state.metric, aggregateRuns(q.c, state.metric, seeds).v)}
      (paired ${fmtMetric(state.metric, q.v, true)}${rel ? "" : `, 95 % interval ${fmtMetric(state.metric, q.lo, true)} … ${fmtMetric(state.metric, q.hi, true)}`})<br>
      ${rel ? `${testLine(rel)}<br><span class="k">run 0 alone: ${rel.gain} rescued, ${rel.loss} lost · ${rel.chance}</span><br>` : ""}
      ${!rel ? "costs are described, not tested: only success has a test" : seeds ? "no test on a selection made from the outcomes" : q.sig ? `<b>${better ? "candidate better" : "candidate worse"}, unlikely to be chance</b> (FDR 5 %)` : `<b>not established</b> with ${rel.n} start states × 3 runs (q = ${rel.q.toFixed(2)} after correcting for ${qValues().size} comparisons)`}<br><span class="k">click = compare this pair in all views</span>`);
  }).on("mouseleave", hideTip)
    .on("click", (ev, q) => { hideTip(); update({ ref: q.r, cand: q.c }); });

  // current pair
  svg.selectAll("rect.cur").data(cur ? [cur] : []).join("rect").attr("class", "cur").attr("pointer-events", "none")
    .attr("x", (q) => pos(q)[0] - 2.5).attr("y", (q) => pos(q)[1] - 2.5).attr("width", cs + 4).attr("height", cs + 4)
    .attr("fill", "none").attr("stroke", COLOR.cand).attr("stroke-width", 2.5).attr("rx", 2).attr("stroke-dasharray", flipped ? "4 2" : null);

  ranking(w - SW + 10, w - 4, top - 22, h - 4, SW > 0);
}

// Ranking strip: the schedules at one latency (the latency chosen in "my latency", else the pair's),
// sorted by the current question, in absolute terms. A answers "how do two schedules differ"; the
// strip answers "which one is best at my latency". Each row shows all three runs (filled = run 0,
// hollow = re-runs, tick = their mean) and is sorted by the mean of the three, so that one lucky run
// does not decide the order; rows whose runs overlap have no clear order. All start states are used.
function ranking(x0, x1, top, bottom, on) {
  const g = svg.selectAll("g.rank").data(on ? [0] : []).join("g").attr("class", "rank");
  if (!on) return;
  const R = DATA.schedById.get(state.ref), Cn = DATA.schedById.get(state.cand);
  const d = state.dfocus ?? (R.latency || Cn.latency || LATENCIES[LATENCIES.length - 1]);
  const Mt = METRICS[state.metric], up = isSuccess();
  // a selection made in C ranks on those start states only (as A's cells do), without the tie test:
  // the selection was made from the outcomes, so testing it again would be circular
  const sel = state.brushed;
  const rows = DATA.schedules.filter((q) => !q.replicate && q.latency === d).map((q) => {
    const runs = [q.schedule, ...reruns(q.schedule)].map((id) => aggregate(id, state.metric, sel)?.v).filter((v) => v !== null && v !== undefined);
    return { id: q.schedule, s: q.strategy, h: q.horizon, runs, mean: d3.mean(runs) };
  }).sort((a, b) => (a.mean === undefined) - (b.mean === undefined) || (up ? b.mean - a.mean : a.mean - b.mean));
  const has = (r) => r.runs.length > 0;
  // T1 asks for a ranking separated from chance: rows not distinguishable from the best one (same
  // three-run test as the frames in A) are marked with a bar at the left edge
  const best = up && rows.length ? rows[0].id : null;
  const tie = (r) => !sel && !!best && (r.id === best || !flips(best, r.id, null).sig);
  // right column: difference to the best in points (mean of three runs), so a tie still shows its size
  const dw = up ? 30 : 0;
  const lw = 62, ax0 = x0 + lw, ax1 = x1 - 12 - dw;
  const dBest = (r) => (best && r.id !== best ? aggregateRuns(r.id, state.metric, sel, best) : null);
  const hi = up ? 1 : (d3.max(rows.flatMap((r) => r.runs)) || 1) * 1.05;
  const x = d3.scaleLinear().domain([0, hi]).range([ax0, ax1]);
  const rh = Math.max(9, Math.min(22, (bottom - top - 18 - 34) / Math.max(1, rows.length)));
  const y0 = top + 18;
  g.selectAll("text.rt").data([0]).join("text").attr("class", "rt").attr("x", x0).attr("y", top + 2).attr("font-size", 10).attr("font-weight", 700)
    .text(`Ranking at d = ${d}${state.dfocus !== null ? " (my latency)" : ""}`);
  g.selectAll("text.rs").data([0]).join("text").attr("class", "rs axis-title").attr("x", x0).attr("y", top + 13).attr("font-size", 9)
    .text(sel ? `${sel.size} selected · untested` : `${up ? "success" : Mt.btn.toLowerCase()} · ${up ? "best" : "least"} first`)
    .each(function () { if (sel && this.getComputedTextLength() > x1 - x0 - 50) this.textContent = `${sel.size} selected`; });
  const row = g.selectAll("g.rr").data(rows, (r) => r.id).join((en) => {
    const q = en.append("g").attr("class", "rr").style("cursor", "pointer");
    q.append("rect").attr("class", "hit"); q.append("path").attr("class", "sym"); q.append("text").attr("class", "lb");
    q.append("line").attr("class", "span"); q.append("g").attr("class", "re"); q.append("line").attr("class", "mn"); q.append("path").attr("class", "r0");
    return q;
  }).attr("transform", (r, i) => `translate(0,${y0 + i * rh + rh / 2})`);
  row.select(".hit").attr("x", x0).attr("y", -rh / 2).attr("width", x1 - x0).attr("height", rh)
    .attr("fill", (r) => (r.id === state.cand ? "#fdf3dc" : r.id === state.ref ? "#ececf0" : "transparent")).attr("rx", 3);
  row.selectAll("rect.tie").data((r) => (tie(r) ? [r] : [])).join("rect").attr("class", "tie")
    .attr("x", x0 - 6).attr("y", -rh / 2 + 1).attr("width", 3).attr("height", rh - 2).attr("fill", "#5e3c99");
  row.selectAll("text.db").data((r) => (up && has(r) ? [r] : [])).join("text").attr("class", "db axis-title").attr("x", x1 - 2).attr("y", 4)
    .attr("text-anchor", "end").attr("font-size", 10.5).text((r) => { const q = dBest(r); return q ? `${q.v < 0 ? "−" : "+"}${Math.abs(Math.round(q.v * 100))}` : "best"; });
  row.select(".sym").attr("transform", `translate(${x0 + 4},0)`).attr("d", (r) => d3.symbol(STRAT_SYMBOL[r.s], 26)()).attr("fill", (r) => STRAT_COLOR[r.s]);
  row.select(".lb").attr("x", x0 + 10).attr("y", 4).attr("font-size", 10.5)
    .attr("font-weight", (r) => (r.id === state.ref || r.id === state.cand ? 800 : 400))
    .attr("fill", (r) => (r.id === state.cand ? "#9a6a00" : COLOR.ink))
    .text((r) => `${STRAT_SHORT[r.s]} h${r.h}`);
  row.selectAll("text.na").data((r) => (has(r) ? [] : [r])).join("text").attr("class", "na axis-title").attr("x", ax0 + 16).attr("y", 3.5).attr("font-size", 9).text("n/a");
  row.select(".span").attr("display", (r) => (has(r) ? null : "none")).attr("x1", (r) => x(d3.min(r.runs) ?? 0)).attr("x2", (r) => x(d3.max(r.runs))).attr("stroke", (r) => STRAT_COLOR[r.s]).attr("stroke-opacity", 0.45).attr("stroke-width", 2);
  row.select(".re").selectAll("circle").data((r) => r.runs.slice(1).map((v) => ({ v, s: r.s }))).join("circle")
    .attr("cx", (q) => x(q.v)).attr("r", 2.6).attr("fill", "#fff").attr("stroke", (q) => STRAT_COLOR[q.s]).attr("stroke-width", 1.1);
  row.select(".mn").attr("display", (r) => (has(r) ? null : "none")).attr("x1", (r) => x(r.mean ?? 0)).attr("x2", (r) => x(r.mean)).attr("y1", -5).attr("y2", 5).attr("stroke", COLOR.ink).attr("stroke-width", 1.4);
  row.select(".r0").attr("display", (r) => (has(r) ? null : "none")).attr("transform", (r) => `translate(${x(r.runs[0] ?? 0)},0)`).attr("d", (r) => d3.symbol(STRAT_SYMBOL[r.s], 30)()).attr("fill", (r) => STRAT_COLOR[r.s]).attr("stroke", "#fff").attr("stroke-width", 0.8);
  row.on("click", (ev, r) => { hideTip(); update({ cand: r.id }); })
    .on("mousemove", (ev, r) => showTip(ev, !has(r) ? `<b>${label(r.id)}</b><br><b>n/a</b>: ${NA_JUMP}` : `<b>${label(r.id)}</b><br><span class="k">${Mt.label}, ${sel ? `the ${sel.size} start states selected in C` : `all ${DATA.seeds.length} start states`}:</span><br>run 0 ${fmtMetric(state.metric, r.runs[0])}${r.runs.length > 1 ? ` · re-runs ${r.runs.slice(1).map((v) => fmtMetric(state.metric, v)).join(", ")} · mean ${fmtMetric(state.metric, r.mean)}` : ""}<br>${up && best && r.id !== best ? `<br>${(() => { const q = dBest(r); return `${Math.round(q.v * 100)} points vs. the best (95 % interval ${Math.round(q.lo * 100)} … ${Math.round(q.hi * 100)})`; })()}<br>${sel ? `not tested on a selection made from the outcomes (best here: ${label(best)})` : `${tie(r) ? "not distinguishable from the best" : "<b>worse than the best</b>"} (${label(best)}; q ${(() => { const qq = flips(best, r.id, null).q; return qq < 0.001 ? "< 0.001" : `= ${qq.toFixed(3)}`; })()})`}` : up && r.id === best ? "<br>best at this latency" : ""}<br><span class="k">${comparable(state.ref, r.id) ? "click = use as candidate" : "not compared with the current baseline: click a cell in A to change both"}</span>`))
    .on("mouseleave", hideTip);
  const yb = y0 + rows.length * rh + 2;
  g.selectAll("g.rax").data([0]).join("g").attr("class", "axis rax").attr("transform", `translate(0,${yb})`)
    .call(d3.axisBottom(x).tickValues(up ? (ax1 - ax0 >= 90 ? [0, 0.5, 1] : [0, 1]) : x.ticks(ax1 - ax0 >= 90 ? 3 : 2)).tickSize(3).tickFormat((v) => (Mt.pct ? `${Math.round(v * 100)}%` : `${v}`)))
    .call((q) => q.select(".domain").attr("stroke", "#c9c9cf"));
  g.selectAll("text.rn").data([0]).join("text").attr("class", "rn axis-title").attr("x", x0).attr("y", yb + 26).attr("display", yb + 26 <= bottom ? null : "none").attr("font-size", 8.5)
    .text(x1 - x0 >= 215 ? (up ? "● run 0  ○ re-runs  | mean  ▌ ≈ best" : "● run 0  ○ re-runs  | mean") : (up ? "●run 0 ○re-runs |mean ▌≈best" : "●run 0 ○re-runs |mean"))
    .each(function () { let fs = 8.5; this.style.fontSize = `${fs}px`; while (this.getComputedTextLength() > x1 - x0 && fs > 6) { fs -= 0.5; this.style.fontSize = `${fs}px`; } });
  g.selectAll("text.dh").data(up ? [0] : []).join("text").attr("class", "dh axis-title").attr("x", x1 - 2).attr("y", top + 13)
    .attr("text-anchor", "end").attr("font-size", 9).text("vs. best");
  g.selectAll("text.rn").on("mousemove", (ev) => up && showTip(ev, `<b>▌ ≈ best</b>: not distinguishable from the best schedule at this latency (${label(best)}) by the three-run test of A, after correction (FDR 5 %)`)).on("mouseleave", hideTip);
}

// Every comparable unordered pair of schedules (102 of the 210 for 21 schedules, see data.comparable) is one test on
// all three runs (seedTest); the frames use Benjamini–Hochberg q-values over that family, so about 1 in 20 framed cells
// may be a false discovery instead of 1 in 20 of all cells. Computed once per task on all start states.
let qCache = { task: null, q: new Map() };
function qValues() {
  if (qCache.task === DATA.task) return qCache.q;
  const ids = DATA.schedules.filter((x) => !x.replicate).map((x) => x.schedule);
  const tests = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    if (!comparable(ids[i], ids[j])) continue;
    tests.push({ k: pairKey(ids[i], ids[j]), p: seedTest(ids[i], ids[j], null).p });
  }
  tests.sort((a, b) => a.p - b.p);
  const m = tests.length, q = new Map();
  let run = 1;
  for (let i = m - 1; i >= 0; i--) { run = Math.min(run, (tests[i].p * m) / (i + 1)); q.set(tests[i].k, run); }
  qCache = { task: DATA.task, q };
  return q;
}
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// Test of one pair: rescued / lost start states, raw p, BH q. On a selection of start states made
// in C (which is chosen by looking at outcomes) no test is claimed: sig = false.
export function flips(r, c, seeds) {
  const f = { ...rawFlips(r, c, seeds), ...seedTest(r, c, seeds) };
  const cmp = comparable(r, c);
  const q = cmp ? qValues().get(pairKey(r, c)) ?? 1 : null;
  return { ...f, q, comparable: cmp, sig: cmp && !seeds && q < 0.05 };
}

function rawFlips(r, c, seeds) {
  const R = DATA.ep.get(r), C = DATA.ep.get(c), S = seeds ? [...seeds] : DATA.seeds;
  let gain = 0, loss = 0;
  for (const s of S) { const a = R.get(s)?.success, b = C.get(s)?.success; if (a === 0 && b === 1) gain++; if (a === 1 && b === 0) loss++; }
  // the yardstick for chance: what a plain re-run of each schedule changes, and whether the
  // difference of the pair comes back when both schedules are run again
  const fr = rerunFlipText(r, seeds), fc = rerunFlipText(c, seeds);
  const againV = reruns(r).map((id, k) => [id, reruns(c)[k]]).filter(([a, b]) => a && b)
    .map(([a, b]) => Math.round(aggregate(b, "success_rate", seeds, a).v * 100));
  const again = againV.map((k) => `${k > 0 ? "+" : k < 0 ? "−" : "±"}${Math.abs(k)}`);
  // do the re-runs show the same direction as run 0 (and not zero)?
  const d0 = Math.sign(gain - loss);
  const agree = d0 && againV.length && againV.every((k) => Math.sign(k) === d0) ? `${d0 > 0 ? "candidate better" : "candidate worse"} in all ${againV.length + 1} runs` : null;
  const f1 = (v) => v;
  const chance = fr === null || fc === null ? "no re-runs of these schedules yet"
    : `chance level: a plain re-run flips ${f1(fr)} start states of the baseline and ${f1(fc)} of the candidate${again.length ? ` · the same pair in the re-runs: <b>${again.join(", ")}</b> points` : ""}`;
  return { gain, loss, n: S.length, chance, agree };
}

// The test uses all three runs. Per start state, k = successes of a schedule over its runs (0–3); the
// difference k(candidate) − k(baseline) is one paired observation per start state, so the start state
// stays the unit (its runs share the start state and are not independent). Under "no difference" the
// sign of each start state's difference is a coin flip: the exact two-sided sign-flip (permutation)
// test enumerates all 2^30 sign patterns through the distribution of their sum.
function seedTest(r, c, seeds) {
  const S = seeds ? [...seeds] : DATA.seeds;
  const k = (id, s) => d3.sum([id, ...reruns(id)], (x) => DATA.ep.get(x)?.get(s)?.success ?? 0);
  const nr = Math.min(1 + reruns(r).length, 1 + reruns(c).length);
  const diffs = S.map((s) => k(c, s) - k(r, s));
  const better = diffs.filter((v) => v > 0).length, worse = diffs.filter((v) => v < 0).length, net = d3.sum(diffs);
  return { better, worse, net, nr, p: signFlip(diffs) };
}
function signFlip(diffs) {
  let dist = new Map([[0, 1]]);
  for (const d of diffs) {
    if (!d) continue;
    const nd = new Map();
    for (const [s, n] of dist) for (const v of [s + d, s - d]) nd.set(v, (nd.get(v) || 0) + n);
    dist = nd;
  }
  const obs = Math.abs(d3.sum(diffs)) - 1e-9;
  let tail = 0, tot = 0;
  for (const [s, n] of dist) { tot += n; if (Math.abs(s) >= obs) tail += n; }
  return tail / tot;
}
// one line for tooltips: the result of the test on all three runs
export function testLine(f) {
  const pq = `sign-flip p ${f.p < 0.001 ? "< 0.001" : `= ${f.p.toFixed(3)}`}${f.q !== null && f.q !== undefined ? `, corrected q ${f.q < 0.001 ? "< 0.001" : `= ${f.q.toFixed(3)}`}` : ""}`;
  // in percentage points, as A's cells and B's labels (net successes over all runs / episodes)
  const pt = Math.round((100 * f.net) / (f.nr * f.n));
  const net = `${pt > 0 ? "+" : pt < 0 ? "−" : "±"}${Math.abs(pt)} points`;
  return `all ${f.nr} runs: candidate better in <b>${f.better}</b> start states, worse in <b>${f.worse}</b> (${net}${f.comparable === false ? "" : `; ${pq}`})`;
}
