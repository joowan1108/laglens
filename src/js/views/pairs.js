// View A, Pair Overview, at my latency d (2 or 4, chosen above A): every comparison that answers the
// two questions there, each drawn once, so that the pair is chosen from what the data show. One row per
// strategy × h, named once on the left; side by side:
//   · a lower triangle: the schedules at d against each other (row = candidate, column = baseline):
//     which strategy and h to choose at this latency;
//   · "vs. no latency": each schedule at d against sync at d = 0 with the same h (at d = 0 all
//     strategies are the same schedule): what this latency costs;
//   · the ranking column: each schedule's value at d (three runs), the best named, ties marked.
// Only pairs with one reading are compared (data.comparable); no mirrored cells, no diagonal, no hatching.
// A cell's colour is the mean paired difference candidate − baseline over the same start states for the
// question chosen in the bar (purple = candidate better, grey = worse), over all three runs; a dark frame
// marks success differences unlikely to be chance (seedTest below, corrected over all 102 compared
// pairs of the task; costs are described, not tested). Click a cell = that pair; ⇄ swap turns it round.
import { state, update, bus } from "../state.js";
import { DATA, STRATEGIES, STRAT_SHORT, HORIZONS, LATENCIES, label, aggregate, aggregateRuns, comparable, whyNot, reruns, rerunFlipText, defined } from "../data.js";
import { COLOR, STRAT_COLOR, STRAT_INK, STRAT_SYMBOL, STRAT_GLYPH, nStates, METRICS, fmtMetric, showTip, hideTip, size, NA_JUMP } from "../util.js";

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
    // 95th percentile of |difference| over the comparable pairs, so the colour still carries magnitude
    // while one extreme schedule (Catch naive d4 h4 jumps) does not wash out every other cell
    const vs = [];
    for (const a of ids) for (const b of ids) if (a < b && comparable(a, b)) { const v = aggregateRuns(b, state.metric, null, a).v; if (v !== null) vs.push(Math.abs(v)); }
    scaleCache = { key, v: Math.max(1, d3.quantile(vs.sort(d3.ascending), 0.95)) };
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
    <span class="it fritem"><span class="fr"></span><span class="fam">unlikely to be chance</span></span>
    <span class="it"><span class="cu"></span>current pair</span>
    <span class="it howsure">how sure?</span></span>`);
  ctr.select(".howsure").on("mousemove", (ev) => showTip(ev, `<b>How sure is a difference?</b> Every schedule ran three times from the same 30 start states.<br>
    · <b>dark frame</b> (A), <b>filled point</b> and <b>orange band</b> (B), <b>▌</b> (ranking): one test on all three runs, adjusted for all the pairs compared. A frame or a band that misses B's black line = unlikely to be chance; the band is the range of differences the data still allow.<br>
    · <b>hollow marks</b> (A ranking, B): each of the three runs, the spread chance alone produces.<br>
    · <b>≈</b> (C): this start state does not give the same outcome in all three runs, so its flip may be chance.<br>
    · The test is paired by start state: two equal differences can differ in how sure they are, depending on how consistently the start states move together.<br>
    <span class="k">The best schedule in the ranking is picked from the same data, which if anything favours finding gaps to it.</span>`)).on("mouseleave", hideTip);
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
// the latency shown: "my latency" (2 or 4), else the pair's
const curD = () => state.dfocus ?? (DATA.schedById.get(state.cand)?.latency || DATA.schedById.get(state.ref)?.latency || 4);

// The cells at latency d, each a (baseline, candidate) pair with its place: block (tri, vs0), row, column.
function layoutCells(d) {
  const cells = [];
  FAM.forEach((fr, i) => FAM.forEach((fc, j) => { if (j < i) cells.push({ block: "tri", i, j, r: sid(fc, d), c: sid(fr, d) }); }));
  FAM.forEach((f, i) => cells.push({ block: "vs0", i, j: 0, r: `sync_d0_h${f.h}`, c: sid(f, d) }));
  return cells.filter((q) => DATA.schedById.has(q.r) && DATA.schedById.has(q.c));
}

function render() {
  const seeds = state.brushed;
  const M = scale(), Mt0 = METRICS[state.metric];
  const D = curD();
  const cells = layoutCells(D).map((q) => {
    const a = aggregateRuns(q.c, state.metric, seeds, q.r);
    const f = isSuccess() ? flips(q.r, q.c, seeds) : null;  // only the outcome is tested; costs are described
    return { ...q, v: a.v, lo: a.lo, hi: a.hi, n: a.n, f, sig: !!f && f.sig, na: a.v === null };
  });
  const lim = Mt0.pct ? "60" : `${Math.round(M)} px`;  // short, so the legend stays on one line and the matrix keeps its size
  d3.select("#pairControls .lo").text(isSuccess() ? `worse −${lim}` : `pays more +${lim}`);
  d3.select("#pairControls .hi").text(isSuccess() ? `+${lim} better` : `−${lim} pays less`);
  const col = (v) => {
    const t = Math.max(-1, Math.min(1, (v * sign()) / M));
    return t >= 0 ? d3.interpolateRgb(MID, BETTER)(t) : d3.interpolateRgb(MID, WORSE)(-t);
  };
  d3.select("#pairControls .fritem").style("display", isSuccess() && !seeds ? null : "none");
  d3.select("#pairControls .dseg").selectAll("button").classed("on", (d) => d === state.dfocus);
  d3.select("#pairControls .fritem").on("mousemove", (ev) => showTip(ev, `<b>unlikely to be chance</b>: one test on all three runs of both schedules (exact sign-flip test on the start states), adjusted for all ${qValues().size} compared pairs (false discovery rate 5 %)`)).on("mouseleave", hideTip);
  // the current pair, in either orientation (⇄ swap shows it from the other side)
  const cur = cells.find((q) => (q.r === state.ref && q.c === state.cand) || (q.r === state.cand && q.c === state.ref));
  const flipped = cur && cur.r === state.cand;
  // the note is complete before the panel is measured, so a longer note shrinks the cells instead of covering them
  // only a pair across two latencies (d = 2 → 4) has no cell here: A shows one latency at a time
  const lr = DATA.schedById.get(state.ref).latency, lc = DATA.schedById.get(state.cand).latency;
  const pd = lr === lc ? lr : Math.max(lr, lc);
  const away = cur ? "" : `<span class="moved">${lr > 0 && lc > 0 && lr !== lc
    ? `the compared pair spans two latencies (${label(state.ref)} → ${label(state.cand)}): A shows one latency at a time, B shows the pair`
    : `the compared pair is at d = ${pd}; A shows d = ${D}: choose d = ${pd} above to see its cell`}</span> · `;
  noteSel.html(away + (state.blocked ? `<span class="moved">${state.blocked}</span> · ` : "") + (flipped ? `<span class="moved">the pair is swapped: its cell shows ${label(state.cand)} − ${label(state.ref)}, the other way round</span> · ` : "") + (seeds
    ? `Cell = ${isSuccess() ? "success" : Mt0.btn.toLowerCase()} difference (all three runs) on the <b>${nStates(seeds.size)} selected in C</b> · <b>no frames</b>: the selection was made from these outcomes, so testing it again would be circular (Esc clears)`
    : `${isSuccess() ? `Cell = candidate's success minus the baseline's on the same ${DATA.seeds.length} start states, all three runs of each`
      : `Cell = how much less (purple) or more (grey) the candidate pays: <b>${Mt0.label}</b> · no frames: costs are not tested${state.metric === "jump_mean" && cells.some((q) => q.na) ? ` · <b>n/a</b>: ${NA_JUMP}` : ""}`} · <b>click a cell</b> to compare`));
  const { w, h } = size(root.node());
  svg.attr("width", w).attr("height", h);

  // ---- geometry: one row per strategy × h (named once, on the left); side by side the triangle at d,
  // the "vs. no latency" column and the ranking column. A lower triangle never uses its last column (the
  // last schedule is nobody's baseline there), so it has 8 columns.
  const LW = 108, gapS = 4, gapB = 18, headH = 58;  // row names + the rotated axis name "candidate"
  const RW = Math.max(130, Math.min(200, Math.floor(w * 0.26)));
  const fixedW = LW + 2 * gapS + 2 * gapB + RW + 8;
  const cs = Math.max(10, Math.min(36, Math.floor(Math.min((w - fixedW) / 9, (h - headH - 2 * gapS - 34) / 9))));
  const tableW = LW + 8 * cs + 2 * gapS + gapB + cs + gapB + RW;
  const off = Math.max(0, Math.floor((w - tableW) / 2));
  const bx = { tri: LW + off };
  bx.vs0 = bx.tri + 8 * cs + 2 * gapS + gapB;
  const rx0 = bx.vs0 + cs + gapB;
  const colX = (k, j) => (k === "tri" ? bx.tri + j * cs + Math.floor(j / 3) * gapS : bx.vs0);
  const top = headH;
  const fy = (i) => top + i * cs + Math.floor(i / 3) * gapS;
  const matBottom = fy(8) + cs;
  const pos = (q) => [colX(q.block, q.j), fy(q.i)];
  const lf = Math.max(7, Math.min(11.5, cs - 6));
  const famOf = (id) => { const [s_, , hh] = id.split("_"); return `${s_}${hh.slice(1)}`; };
  const involved = (q) => !hoverId || famOf(q.r) === hoverId || famOf(q.c) === hoverId;

  // row names, once (hover = every cell with that strategy and h)
  svg.selectAll("g.rowL").data(FAM, (f) => `${f.s}${f.h}`).join((en) => { const g = en.append("g").attr("class", "rowL"); g.append("text").attr("class", "tx"); return g; })
    .attr("transform", (f, i) => `translate(${bx.tri - 6},${fy(i) + cs / 2 + 4})`).style("cursor", "default")
    .call((g) => g.select(".tx").attr("text-anchor", "end").style("font-size", `${lf}px`)
      .attr("font-weight", (f) => ([state.ref, state.cand].some((id) => id === sid(f, D)) ? 800 : 400)).attr("fill", COLOR.ink)
      .html((f) => `<tspan fill="${STRAT_COLOR[f.s]}">${STRAT_GLYPH[f.s]}</tspan> ${STRAT_SHORT[f.s]} h${f.h}`))
    .on("mouseenter", (ev, f) => { hoverId = `${f.s}${f.h}`; render(); }).on("mouseleave", () => { hoverId = null; render(); });

  // headers: block titles, strategy bands, column names
  const hd = [
    { k: "t1", x: bx.tri, y: 12, t: `at d = ${D} (${D * 100} ms): which strategy and h?`, w: 8 * cs + 2 * gapS + gapB - 6 },
    { k: "t2", x: bx.tri, y: 26, t: "baseline (column)", w: 8 * cs + 2 * gapS + gapB - 6, axis: true },
    { k: "v1", x: bx.vs0 + cs / 2, y: 12, t: "vs. no latency", w: cs + gapB, mid: true },  // ends gapB / 2 before the ranking header
    { k: "v2", x: bx.vs0 + cs / 2, y: 26, t: "base: sync d0", w: cs + gapB, mid: true, muted: true },
  ];
  svg.selectAll("text.hd").data(hd, (q) => q.k).join("text").attr("class", "hd").attr("x", (q) => q.x).attr("y", (q) => q.y)
    .attr("text-anchor", (q) => (q.mid ? "middle" : "start")).style("font-size", "10px").attr("font-weight", (q) => (q.muted ? 600 : 800))
    .attr("fill", (q) => (q.axis ? COLOR.ref : q.muted ? COLOR.muted : COLOR.ink)).text((q) => q.t)
    .each(function (q) {
      const alts = { t1: [q.t, `at d = ${D}: which strategy, h?`, `at d = ${D}`], t2: [q.t, "baseline", ""], v1: ["vs. no latency", "vs. d0"], v2: ["base: sync d0", "sync d0", ""] }[q.k];
      for (const t of alts) { this.textContent = t; if (this.getComputedTextLength() <= q.w) break; }
    });
  const bands = STRATEGIES.map((st, gi) => ({ k: st, s: st, x: colX("tri", gi * 3), w: Math.min(3, 8 - gi * 3) * cs - 1 }));
  svg.selectAll("g.band").data(bands, (q) => q.k).join((en) => { const g = en.append("g").attr("class", "band"); g.append("rect"); g.append("text"); return g; })
    .call((g) => g.select("rect").attr("x", (q) => q.x).attr("y", 39).attr("width", (q) => q.w).attr("height", 3).attr("fill", (q) => STRAT_COLOR[q.s]))
    .call((g) => g.select("text").attr("x", (q) => q.x + q.w / 2).attr("y", 36).attr("text-anchor", "middle").style("font-size", "9.5px").attr("font-weight", 700)
      .attr("fill", (q) => STRAT_INK[q.s]).text((q) => (q.w >= STRAT_SHORT[q.s].length * 6 ? STRAT_SHORT[q.s] : STRAT_GLYPH[q.s])));
  const colH = d3.range(8).map((j) => ({ k: `c${j}`, x: colX("tri", j) + (cs - 1) / 2, t: `h${HORIZONS[j % 3]}` }));
  svg.selectAll("text.ch").data(colH, (q) => q.k).join("text").attr("class", "ch").attr("x", (q) => q.x).attr("y", top - 5).attr("text-anchor", "middle")
    .style("font-size", `${Math.max(7, Math.min(10, cs * 0.4))}px`).attr("fill", COLOR.muted).text((q) => q.t);
  svg.selectAll("text.blk, text.dg").remove();
  // the row axis: every row of the triangle and of "vs. d0" is the candidate
  svg.selectAll("text.rowax").data([0]).join("text").attr("class", "rowax")
    .attr("transform", `translate(${off + 10},${(top + matBottom) / 2}) rotate(-90)`).attr("text-anchor", "middle")
    .style("font-size", "10px").attr("font-weight", 800).attr("fill", "#9a6a00").text("candidate (row)");
  // cells
  const ck = (q) => `${q.block}|${q.r}|${q.c}`;
  const sel = svg.selectAll("rect.pc").data(cells, ck).join("rect").attr("class", "pc")
    .attr("x", (q) => pos(q)[0]).attr("y", (q) => pos(q)[1]).attr("width", cs - 1).attr("height", cs - 1)
    .attr("fill", (q) => (q.na ? "#f1f1f4" : col(q.v))).attr("opacity", (q) => (involved(q) ? 1 : 0.18))
    .attr("stroke-width", (q) => (q.sig ? 1.6 : 1)).attr("stroke", (q) => (q.sig ? COLOR.ink : "none")).style("cursor", "pointer");
  const showNum = cs >= 16;  // values are fitted to the cell below (smaller type for small cells)
  svg.selectAll("text.pv").data(showNum ? cells : [], ck).join("text").attr("class", "pv")
    .attr("pointer-events", "none").attr("x", (q) => pos(q)[0] + (cs - 1) / 2).attr("y", (q) => pos(q)[1] + (cs - 1) / 2 + 3.5)
    .attr("text-anchor", "middle").attr("font-size", Math.min(11, Math.max(7.5, cs * 0.42))).attr("font-weight", (q) => (q.sig ? 700 : 400)).attr("opacity", (q) => (involved(q) ? 1 : 0.18))
    .attr("fill", (q) => (q.na ? COLOR.muted : Math.abs(q.v) / M > 0.5 ? "#fff" : COLOR.ink))
    .text((q) => {
      if (q.na) return "n/a";
      // the swapped pair's own cell reads the pair's way round (⇄), the other cells keep the table's orientation
      const k = Math.round(q.v * (Mt0.pct ? 100 : 1)) * (flipped && q === cur ? -1 : 1);
      return `${flipped && q === cur ? "⇄" : ""}${k > 0 ? `+${k}` : k < 0 ? `−${-k}` : "0"}`;
    })
    .each(function () {  // a value wider than its cell gets smaller type, so it never spills into the next cell
      let fs = +this.getAttribute("font-size");
      while (this.getComputedTextLength() > cs - 3 && fs > 6.5) { fs -= 0.5; this.setAttribute("font-size", fs); }
    });
  sel.on("mousemove", (ev, q) => {
    const Mt = METRICS[state.metric];
    const what = q.block === "vs0" ? "<span class=\"k\">what this latency costs: against sync without latency, same h</span><br>" : "<span class=\"k\">same latency, other strategy or h</span><br>";
    if (q.na) {
      const who = [q.r, q.c].filter((id) => !defined(id, state.metric)).map(label).join(" and ");
      showTip(ev, `${what}<b>baseline</b> ${label(q.r)}<br><b>candidate</b> ${label(q.c)}<br><b>n/a</b> for ${who}: ${NA_JUMP}<br><span class="k">click = compare this pair in all views</span>`);
      return;
    }
    const rel = q.f, better = q.v * sign() > 0;
    showTip(ev, `${what}<b>baseline</b> ${label(q.r)}<br><b>candidate</b> ${label(q.c)}<br>
      ${Mt.label}, all three runs: ${fmtMetric(state.metric, aggregateRuns(q.r, state.metric, seeds).v)} → ${fmtMetric(state.metric, aggregateRuns(q.c, state.metric, seeds).v)}
      (${fmtMetric(state.metric, q.v, true)}${(() => { const iv = rel && !seeds ? adjustedInterval(q.r, q.c, null) : null;
        return iv ? `; plausible range ${sgnInt(iv.lo)} … ${sgnInt(iv.hi)} points` : rel ? "" : `; 95 % range ${fmtMetric(state.metric, q.lo, true)} … ${fmtMetric(state.metric, q.hi, true)}`; })()})<br>
      ${!rel ? "costs are described, not tested: only success has a test" : seeds ? "no test on a selection made from the outcomes" : `${q.sig ? (better ? "candidate better: " : "candidate worse: ") : ""}${chanceWords(rel)}`}<br>
      ${rel ? `${testLine(rel)}<br><span class="k">run 0 alone: ${rel.gain} rescued, ${rel.loss} lost · ${rel.chance}</span><br>` : ""}<span class="k">click = compare this pair in all views</span>`);
  }).on("mouseleave", hideTip)
    .on("click", (ev, q) => { hideTip(); update({ ref: q.r, cand: q.c }); })
    .attr("tabindex", 0).attr("role", "button").attr("aria-label", (q) => `baseline ${label(q.r)}, candidate ${label(q.c)}`)
    .on("keydown", (ev, q) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); update({ ref: q.r, cand: q.c }); } });

  // current pair
  svg.selectAll("rect.cur").data(cur ? [cur] : []).join("rect").attr("class", "cur").attr("pointer-events", "none")
    .attr("x", (q) => pos(q)[0] - 2.5).attr("y", (q) => pos(q)[1] - 2.5).attr("width", cs + 4).attr("height", cs + 4)
    .attr("fill", "none").attr("stroke", COLOR.cand).attr("stroke-width", 2.5).attr("rx", 2).attr("stroke-dasharray", flipped ? "4 2" : null);

  ranking(rx0, rx0 + RW, fy, cs, matBottom, D);
}

// Ranking column: the nine schedules at my latency (or the pair's), on the same rows as the matrices,
// in absolute terms: filled = run 0, hollow = re-runs, tick = their mean. A answers "how do two
// schedules differ"; this column answers "which one is best at my latency". A bar ▌ marks the
// schedules not distinguishable from the best (the three-run test of A); the number is the gap to the
// best in points. On a selection made in C, values follow the selection and nothing is tested.
function ranking(x0, x1, fy, cs, bottom, d) {
  const g = svg.selectAll("g.rank").data([0]).join("g").attr("class", "rank");
  const Mt = METRICS[state.metric], up = isSuccess();
  const sel = state.brushed;
  const rows = FAM.map((f, i) => {
    const id = sid(f, d);
    const runs = [id, ...reruns(id)].map((k) => aggregate(k, state.metric, sel)?.v).filter((v) => v !== null && v !== undefined);
    return { id, s: f.s, h: f.h, i, runs, mean: d3.mean(runs) };
  });
  const has = (r) => r.runs.length > 0;
  const ranked = rows.filter(has).sort((a, b) => (up ? b.mean - a.mean : a.mean - b.mean));
  const best = ranked.length ? ranked[0].id : null;
  const tie = (r) => up && !sel && !!best && (r.id === best || !flips(best, r.id, null).sig);
  const dBest = (r) => (best && r.id !== best ? aggregateRuns(r.id, state.metric, sel, best) : null);
  const dw = 30, ax0 = x0 + 8, ax1 = x1 - dw;
  const hi = up ? 1 : (d3.max(rows.flatMap((r) => r.runs)) || 1) * 1.05;
  const x = d3.scaleLinear().domain([0, hi]).range([ax0, ax1]);
  const fs = `${Math.max(7, Math.min(10, cs * 0.5))}px`;
  // headers on the matrices' header lines
  g.selectAll("text.rt").data([0]).join("text").attr("class", "rt").attr("x", x0).attr("y", 12).style("font-size", "10px").attr("font-weight", 800)
    .text(`${METRICS[state.metric].btn} at d = ${d}`);
  g.selectAll("text.rs").data([0]).join("text").attr("class", "rs").attr("x", x0).attr("y", 26).style("font-size", "10px").attr("font-weight", 600).attr("fill", COLOR.muted)
    .text(sel ? `${sel.size} selected · untested` : `${up ? "success" : Mt.btn.toLowerCase()}, each run`)
    .each(function () { if (this.getComputedTextLength() > x1 - x0) this.textContent = sel ? `${sel.size} selected` : (up ? "success" : Mt.btn.toLowerCase()); });
  g.selectAll("text.dh").data([0]).join("text").attr("class", "dh").attr("x", x1).attr("y", 53).attr("text-anchor", "end")
    .style("font-size", `${Math.max(6, Math.min(9.5, cs * 0.34))}px`).attr("fill", COLOR.muted).text("vs. best");
  const row = g.selectAll("g.rr").data(rows, (r) => r.id).join((en) => {
    const q = en.append("g").attr("class", "rr").style("cursor", "pointer");
    q.append("rect").attr("class", "hit"); q.append("line").attr("class", "span"); q.append("g").attr("class", "re"); q.append("line").attr("class", "mn"); q.append("path").attr("class", "r0");
    return q;
  }).attr("transform", (r) => `translate(0,${fy(r.i) + (cs - 1) / 2})`);
  row.select(".hit").attr("x", x0 - 6).attr("y", -(cs - 1) / 2).attr("width", x1 - x0 + 6).attr("height", cs - 1)
    .attr("fill", (r) => (r.id === state.cand ? "#fdf3dc" : r.id === state.ref ? "#ececf0" : "transparent")).attr("rx", 3);
  row.selectAll("rect.tie").data((r) => (tie(r) ? [r] : [])).join("rect").attr("class", "tie")
    .attr("x", x0 - 5).attr("y", -(cs - 1) / 2 + 1).attr("width", 3).attr("height", cs - 3).attr("fill", "#5e3c99");
  row.selectAll("text.db").data((r) => (up && has(r) ? [r] : [])).join("text").attr("class", "db").attr("x", x1).attr("y", 3.5)
    .attr("text-anchor", "end").style("font-size", fs).attr("fill", COLOR.muted).attr("font-weight", (r) => (r.id === best ? 700 : 400))
    .text((r) => { const q = dBest(r); return q ? `${q.v < 0 ? "−" : "+"}${Math.abs(Math.round(q.v * 100))}` : "best"; });
  row.selectAll("text.na").data((r) => (has(r) ? [] : [r])).join("text").attr("class", "na").attr("x", ax0).attr("y", 3.5).style("font-size", fs).attr("fill", COLOR.muted).text("n/a");
  row.select(".span").attr("display", (r) => (has(r) ? null : "none")).attr("x1", (r) => x(d3.min(r.runs) ?? 0)).attr("x2", (r) => x(d3.max(r.runs) ?? 0)).attr("stroke", (r) => STRAT_COLOR[r.s]).attr("stroke-opacity", 0.45).attr("stroke-width", 2);
  row.select(".re").selectAll("circle").data((r) => r.runs.slice(1).map((v) => ({ v, s: r.s }))).join("circle")
    .attr("cx", (q) => x(q.v)).attr("r", 2.6).attr("fill", "#fff").attr("stroke", (q) => STRAT_COLOR[q.s]).attr("stroke-width", 1.1);
  row.select(".mn").attr("display", (r) => (has(r) ? null : "none")).attr("x1", (r) => x(r.mean ?? 0)).attr("x2", (r) => x(r.mean ?? 0)).attr("y1", -5).attr("y2", 5).attr("stroke", COLOR.ink).attr("stroke-width", 1.4);
  row.select(".r0").attr("display", (r) => (has(r) ? null : "none")).attr("transform", (r) => `translate(${x(r.runs[0] ?? 0)},0)`).attr("d", (r) => d3.symbol(STRAT_SYMBOL[r.s], 30)()).attr("fill", (r) => STRAT_COLOR[r.s]).attr("stroke", "#fff").attr("stroke-width", 0.8);
  // the baseline's own row would compare a schedule with itself: it swaps the pair instead
  row.on("click", (ev, r) => { hideTip(); update(r.id === state.ref ? { ref: state.cand, cand: state.ref } : { cand: r.id }); })
    .on("mousemove", (ev, r) => showTip(ev, !has(r) ? `<b>${label(r.id)}</b><br><b>n/a</b>: ${NA_JUMP}` : `<b>${label(r.id)}</b><br><span class="k">${Mt.label}, ${sel ? `the ${nStates(sel.size)} selected in C` : `all ${DATA.seeds.length} start states`}:</span><br>run 0 ${fmtMetric(state.metric, r.runs[0])}${r.runs.length > 1 ? ` · re-runs ${r.runs.slice(1).map((v) => fmtMetric(state.metric, v)).join(", ")} · mean ${fmtMetric(state.metric, r.mean)}` : ""}<br>${up && best && r.id !== best ? `<br>${(() => { const q = dBest(r), iv = sel ? null : adjustedInterval(best, r.id, null); return `${sgnInt(q.v * 100)} points vs. the best${iv ? ` (plausible range ${sgnInt(iv.lo)} … ${sgnInt(iv.hi)})` : ""}`; })()}<br>${sel ? `not tested on a selection made from the outcomes (best here: ${label(best)})` : `${tie(r) ? "<b>not distinguishable from the best</b>: the gap could be chance once all the pairs compared are counted" : "<b>worse than the best</b>, unlikely to be chance"} (best: ${label(best)})`}` : up && r.id === best ? "<br>best at this latency" : ""}<br><span class="k">${r.id === state.ref ? "click = swap the pair (this is the baseline)" : comparable(state.ref, r.id) ? "click = use as candidate" : "click = use as candidate; the baseline moves to its latency"}</span>`))
    .on("mouseleave", hideTip);
  g.selectAll("g.rax").data([0]).join("g").attr("class", "axis rax").attr("transform", `translate(0,${bottom + 2})`)
    .call(d3.axisBottom(x).tickValues(up ? [0, 0.5, 1] : x.ticks(ax1 - ax0 >= 90 ? 3 : 2)).tickSize(3).tickFormat((v) => (Mt.pct ? `${Math.round(v * 100)}%` : `${v}`)))
    .call((q) => q.select(".domain").attr("stroke", "#c9c9cf"));
  g.selectAll("text.rn").data([0]).join("text").attr("class", "rn").attr("x", x0).attr("y", bottom + 26).attr("fill", COLOR.muted)
    .text(up ? "● run 0 ○ re-runs | mean ▌ ≈ best" : "● run 0 ○ re-runs | mean")
    .each(function () { let f = 8.5; this.style.fontSize = `${f}px`; while (this.getComputedTextLength() > x1 - x0 + 6 && f > 6) { f -= 0.5; this.style.fontSize = `${f}px`; } })
    .on("mousemove", (ev) => up && showTip(ev, `<b>▌ ≈ best</b>: not distinguishable from the best schedule at this latency (${label(best)}): the gap could be chance once all the pairs compared are counted (the same test as A's frames)`)).on("mouseleave", hideTip);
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
  return { ...f, q, comparable: cmp, sig: cmp && !seeds && q < 0.05, onSelection: !!seeds };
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
// Interval for a pair's success difference that agrees with the frames by construction. Benjamini–Hochberg
// declares exactly the pairs with p <= 0.05 × R / m (R = pairs declared, m = compared pairs); inverting the
// same exact sign-flip test at that level gives the shifts delta it does not reject. So the interval
// excludes 0 exactly when the pair is framed (FCR-adjusted interval, Benjamini & Yekutieli 2005).
// Returned in percentage points; null on a selection made in C (nothing is tested there).
const ivCache = new Map();
export function adjustedInterval(r, c, seeds) {
  if (seeds || !comparable(r, c)) return null;
  const key = `${DATA.task}|${r}|${c}`;
  if (ivCache.has(key)) return ivCache.get(key);
  const qv = qValues(), m = qv.size, R = [...qv.values()].filter((q) => q < 0.05).length;
  const lvl = (0.05 * Math.max(R, 1)) / m;
  const k = (id, s) => d3.sum([id, ...reruns(id)], (x) => DATA.ep.get(x)?.get(s)?.success ?? 0);
  const nr = Math.min(1 + reruns(r).length, 1 + reruns(c).length);
  const d = DATA.seeds.map((s) => k(c, s) - k(r, s)), n = d.length, A0 = d3.sum(d);
  // joint distribution of (A, B) = (sum of signed d, sum of signs) under random sign flips
  let dist = new Map([["0|0", 1]]);
  for (const x of d) {
    const nd = new Map();
    for (const [kk, cnt] of dist) {
      const [a, b] = kk.split("|").map(Number);
      for (const sgn of [1, -1]) { const k2 = `${a + sgn * x}|${b + sgn}`; nd.set(k2, (nd.get(k2) || 0) + cnt); }
    }
    dist = nd;
  }
  const states = [...dist].map(([kk, cnt]) => { const [a, b] = kk.split("|").map(Number); return [a, b, cnt]; });
  const tot = d3.sum(states, (s_) => s_[2]);
  // shift delta in successes per run and start state: statistic sum(d/nr - delta) over signs
  const pAt = (delta) => {
    const obs = Math.abs(A0 / nr - n * delta) - 1e-9;
    let tail = 0;
    for (const [a, b, cnt] of states) if (Math.abs(a / nr - delta * b) >= obs) tail += cnt;
    return tail / tot;
  };
  // p is a step function of delta (the data are counts), so the set it does not reject is found on a fine
  // grid around the mean and taken as one range; at 0 the range follows the test itself, so it contains 0
  // exactly when the pair is not framed
  const mean = A0 / nr / n, step = 0.0025;
  let lo = mean, hi = mean;
  for (let dl = mean - 0.7; dl <= mean + 0.7; dl += step) if (pAt(dl) > lvl) { lo = Math.min(lo, dl); hi = Math.max(hi, dl); }
  lo -= step / 2; hi += step / 2;
  if (pAt(0) > lvl) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  else if (mean > 0) lo = Math.max(lo, 0.0005); else hi = Math.min(hi, -0.0005);
  const out = { lo: 100 * lo, hi: 100 * hi, level: 1 - lvl };
  ivCache.set(key, out);
  return out;
}
// plain words for the result of the test, with the details behind them
export function chanceWords(f) {
  if (!f || !f.comparable) return "";
  return f.sig ? "<b>unlikely to be chance</b>, even counting all the pairs compared" : "<b>could be chance</b> once all the pairs compared are counted";
}

// a signed whole number with a true minus sign (as everywhere else in the interface)
export const sgnInt = (v) => { const k = Math.round(v); return k > 0 ? `+${k}` : k < 0 ? `−${-k}` : "0"; };

// one line for tooltips: the result of the test on all three runs
export function testLine(f) {
  const pq = `sign-flip test p ${f.p < 0.001 ? "< 0.001" : `= ${f.p.toFixed(3)}`}${f.q !== null && f.q !== undefined ? `, adjusted for all compared pairs q ${f.q < 0.001 ? "< 0.001" : `= ${f.q.toFixed(3)}`} (Benjamini–Hochberg)` : ""}`;
  // in percentage points, as A's cells and B's labels (net successes over all runs / episodes)
  const pt = Math.round((100 * f.net) / (f.nr * f.n));
  const net = `${pt > 0 ? "+" : pt < 0 ? "−" : "±"}${Math.abs(pt)} points`;
  return `all ${f.nr} runs: candidate better in <b>${f.better}</b> start states, worse in <b>${f.worse}</b> (${net})${f.comparable === false || f.onSelection ? "" : `<br><span class="k">details: ${pq}</span>`}`;
}
