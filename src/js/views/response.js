// View B: latency response of the compared pair, in one plot so that baseline and candidate are
// always in the same frame: x = inference latency d (true spacing, 100 ms per step); only the two
// series (strategy × horizon) that hold the baseline and the candidate are drawn, as lines (hue + shape
// = strategy, solid = h 4, dashed = h 8, dash-dot = h 11), black for the baseline's series.
// y = the absolute value of the chosen question (success 0–100 %, or a cost from 0), so the curve
// shapes read as absolute latency response. The symbol = mean of the schedule's three runs (as in A);
// small hollow marks = each of the three runs. The orange band = the candidate's plausible range
// against the baseline (A's test inverted, adjusted for all compared pairs); for costs or a selection in C it is
// an unadjusted 95 % interval. ★ = a check run (PushT).
import { state, update, bus } from "../state.js";
import { DATA, STRATEGIES, STRAT_LABEL, STRAT_SHORT, LATENCIES, HORIZONS, label, aggregate, aggregateRuns, missingReason, reruns, whyNot, defined } from "../data.js";
import { COLOR, STRAT_COLOR, STRAT_SYMBOL, METRICS, fmtMetric, showTip, hideTip, size, NA_JUMP, nStates } from "../util.js";
import { flips, testLine, adjustedInterval, chanceWords } from "./pairs.js";

let root, svg, noteSel;
// what each strategy does while the policy computes the next chunk (legend hover)
const STRAT_DEF = {
  sync: "waits (robot idle) until the new chunk is ready",
  naive: "keeps executing the old chunk, then switches to the new one",
  inpaint: "like naive, but the new chunk is generated to continue the old plan",
};
// signed difference in the unit of the question: points for shares, px for the px costs
const pts100 = (v) => { const k = METRICS[state.metric].pct ? v * 100 : v; const a = Math.abs(k); return `${k > 0 ? "+" : k < 0 ? "−" : "±"}${a >= 10 || METRICS[state.metric].pct ? Math.round(a) : a.toFixed(1)}`; };
const isS = () => state.metric === "success_rate";

export function initResponse() {
  const ctr = d3.select("#responseControls");
  ctr.append("span").attr("class", "legend");
  root = d3.select("#response");
  svg = root.append("svg");
  noteSel = d3.select("#responseNote");
  render();
  bus.on("change.response", (keys) => {
    if (["task", "ref", "cand", "brushed", "dfocus", "metric"].some((k) => keys.has(k))) render();
  });
}

// the key names only what is drawn: the pair's strategies and horizons (line style = h), and the runs
function legend() {
  const lg = d3.select("#responseControls .legend").html("");
  const qs = [state.ref, state.cand].map((id) => DATA.schedById.get(id)).filter(Boolean);
  const strats = STRATEGIES.filter((s) => qs.some((q) => q.strategy === s));
  const hs = HORIZONS.filter((hz) => qs.some((q) => q.horizon === hz));
  for (const s of strats) {
    const it = lg.append("span").attr("class", "li").attr("title", STRAT_DEF[s]);
    it.append("svg").attr("width", 12).attr("height", 12).append("path")
      .attr("transform", "translate(6,6)").attr("d", d3.symbol(STRAT_SYMBOL[s], 52)()).attr("fill", STRAT_COLOR[s]);
    it.append("span").text(STRAT_SHORT[s]);
  }
  lg.append("span").attr("class", "li").attr("title", "execution horizon h: how many actions of each chunk are executed before switching to the next chunk")
    .html(hs.map((hz) => `<svg width="13" height="8"><line x1="0" x2="13" y1="4" y2="4" stroke="#555" stroke-width="2"${DASH[hz] ? ` stroke-dasharray="${DASH[hz]}"` : ""}/></svg>h${hz}`).join(" "));
  lg.append("span").attr("class", "li muted").attr("title", "every schedule was run two more times from the same start states (only the sampling noise of the policy differs): the spread of the three results is what chance alone does").html('<svg width="10" height="16"><line x1="5" x2="5" y1="2" y2="14" stroke="#777" stroke-width="1"/><circle cx="5" cy="3" r="2.2" fill="#fff" stroke="#777"/><circle cx="5" cy="12" r="2.2" fill="#fff" stroke="#777"/></svg>each run');
  if (DATA.checks?.skip4 && isS() && !state.brushed) lg.append("span").attr("class", "li muted")
    .attr("title", "check run, not a schedule: sync without latency that skips the first 4 actions of every plan (as async does at d = 4), three runs")
    .html(`<svg width="12" height="12"><path transform="translate(6,6)" d="${d3.symbol(d3.symbolStar, 46)()}" fill="#55555c"/></svg>d0, first 4 skipped`);
}

function points() {
  const out = [];
  for (const s of DATA.schedules) {
    const a = aggregateRuns(s.schedule, state.metric, state.brushed);
    if (!a || a.v === null) continue;
    const self = s.schedule === state.ref;
    const dl = self ? { v: 0, lo: 0, hi: 0 } : aggregateRuns(s.schedule, state.metric, state.brushed, state.ref);
    if (dl.v === null) continue;
    const f = self || !isS() ? null : flips(state.ref, s.schedule, state.brushed);  // only the outcome is tested
    // each of its three runs on the same scale: that run's value minus the baseline's mean
    const re = [s.schedule, ...reruns(s.schedule)].map((k) => aggregate(k, state.metric, state.brushed).v).filter((v) => v !== null);
    out.push({ id: s.schedule, strat: s.strategy, d: s.latency, h: s.horizon, abs: a.v, n: a.n,
      v: dl.v, re, reAbs: re, f, sig: isS() && !!f && f.sig, nt: !!f && !f.comparable });
  }
  return out;
}

// one plot for both horizons, so baseline and candidate are always in the same frame:
// hue + shape = strategy, solid = h 4, dashed = h 8, dash-dot = h 11; points of one latency are dodged side by side
const DODGE = { sync4: -24, sync8: -18, sync11: -12, naive4: -3, naive8: 3, naive11: 9, inpaint4: 15, inpaint8: 21, inpaint11: 27 };
const DASH = { 4: null, 8: "5 3", 11: "9 2 2 2" };
const key = (p) => `${p.strat}${p.h}`;

function render() {
  const n = state.brushed ? state.brushed.size : DATA.seeds.length;
  // the note is written before the panel is measured, so a longer note shrinks the plot instead of covering it
  const measure = () => { const s_ = size(root.node()); svg.attr("width", s_.w).attr("height", s_.h); return s_; };
  const pts = points();
  // a cost that is not defined for the baseline (jump of async d4 h11) has no zero line to draw against
  if (!pts.length || !defined(state.ref, state.metric)) {
    const naJump = !defined(state.ref, state.metric);
    noteSel.html(naJump ? `<b>n/a</b> for the baseline: ${NA_JUMP} · choose another baseline in A, or another question in the header` : "no values for these start states");
    d3.select("#responseControls .legend").html("");  // nothing is drawn, so nothing to key
    const { w, h } = measure();
    svg.selectAll("*").remove();
    svg.append("text").attr("class", "nabase").attr("x", w / 2).attr("y", h / 2).attr("text-anchor", "middle").attr("font-size", 11).attr("fill", COLOR.muted)
      .text(naJump ? `${METRICS[state.metric].btn}: n/a for the baseline ${label(state.ref)}` : "no values for these start states");
    return;
  }
  svg.selectAll("text.nabase").remove();  // the n/a message of an earlier state never stays behind
  legend();
  const pk = new Set([state.ref, state.cand].map((id) => DATA.schedById.get(id)).map((q) => `${q.strategy}${q.horizon}`));
  const naIds = DATA.schedules.filter((q) => !q.replicate && pk.has(`${q.strategy}${q.horizon}`) && !defined(q.schedule, state.metric)).map((q) => q.schedule);
  const base = aggregateRuns(state.ref, state.metric, state.brushed)?.v ?? 0;
  const Mt = METRICS[state.metric], what = isS() ? "success" : Mt.btn.toLowerCase();
  for (const p of pts) p.re = p.reAbs.map((v) => v - base);
  noteSel.html(state.brushed
    ? `${isS() ? "Success" : Mt.btn} on the <b>${nStates(n)} selected in C</b>, black line = the baseline (Esc clears) · orange band = 95 % interval of the candidate's difference, not adjusted${isS() ? " · nothing filled: the selection was made from the outcomes" : ""}`
    : `Lines = the pair's series · point = ${what}, mean of three runs; hollow = each run · orange band = ${isS() ? "plausible range of the candidate's difference to the black baseline (filled = it misses the line: unlikely to be chance)" : "95 % interval of the candidate's difference to the black baseline (costs: not tested, not adjusted)"} · grey point: d = 0 · click = candidate, shift-click = baseline${naIds.length ? ` · <b>n/a</b> for ${naIds.map(label).join(", ")} (no jump: every chunk runs to its end)` : ""}`);
  const { w, h } = measure();
  const m = { l: 54, r: 30, t: 10, b: 34 };  // room for absolute tick labels ("100 %") next to the axis title
  const x = d3.scaleLinear().domain([-0.45, LATENCIES[LATENCIES.length - 1] + 0.45]).range([m.l, w - m.r]);
  // the scale covers exactly 0 … 100 % success, shifted so that the baseline sits at 0
  // costs have no natural range: the scale spans what the drawn series (the pair's strategy and h, and
  // sync d0 where an async series starts) and their re-runs reach, so two flat lines are not squashed
  const pk0 = new Set([state.ref, state.cand].map((id) => DATA.schedById.get(id)).filter(Boolean).map((q) => `${q.strategy}${q.horizon}`));
  const shownPts = pts.filter((p) => pk0.has(`${p.strat}${p.h}`) || (p.strat === "sync" && p.d === 0 && [...pk0].some((k) => k.endsWith(String(p.h)))));
  const all = (shownPts.length ? shownPts : pts).flatMap((p) => [p.v, ...p.re]), pad = (d3.max(all) - d3.min(all)) * 0.08 || 1;
  // costs start at an absolute 0 (bottom), so the lines' heights compare as amounts
  const y = d3.scaleLinear().domain(isS() ? [Math.min(-base, d3.min(all)), Math.max(1 - base, d3.max(all))] : [Math.min(-base, d3.min(all)), Math.max(0, d3.max(all)) + pad]).range([h - m.b, m.t]);
  // the axis reads in absolute terms (the baseline is a reference line, not the zero of the scale):
  // positions are baseline + paired difference, which for the mean of three runs is the schedule's own mean
  const ticks = isS() ? [0, 0.2, 0.4, 0.6, 0.8, 1].map((a) => a - base).filter((v) => v >= y.domain()[0] - 1e-9 && v <= y.domain()[1] + 1e-9)
    : d3.scaleLinear().domain(y.domain().map((v) => v + base)).ticks(6).map((a) => a - base);
  // tick labels carry as many decimals as their spacing needs (no "6, 6, 7, 7")
  const tstep = ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) * (Mt.pct ? 100 : 1) : 1;
  const tfmt = d3.format(`.${d3.precisionFixed(tstep)}f`);
  const absFmt = (v) => (Mt.pct ? `${tfmt((v + base) * 100)} %` : tfmt(v + base));

  svg.selectAll("rect.pbg").data([0]).join("rect").attr("class", "pbg").attr("x", m.l).attr("y", m.t)
    .attr("width", w - m.l - m.r).attr("height", h - m.t - m.b).attr("fill", "#fafafb");
  svg.selectAll("rect.dband, text.dbt").remove();  // "my latency" is named on its axis tick
  svg.selectAll("g.grid").data([0]).join("g").attr("class", "grid gridline").attr("transform", `translate(${m.l},0)`)
    .call(d3.axisLeft(y).tickValues(ticks).tickSize(-(w - m.l - m.r)).tickFormat("")).call((q) => q.select(".domain").remove());
  svg.selectAll("g.yax").data([0]).join("g").attr("class", "axis yax").attr("transform", `translate(${m.l},0)`)
    .call(d3.axisLeft(y).tickValues(ticks).tickSize(3).tickFormat(absFmt))
    .call((g) => g.select(".domain").remove());
  svg.selectAll("text.yt").data([0]).join("text").attr("class", "axis-title yt")
    .attr("transform", `translate(10,${(m.t + h - m.b) / 2}) rotate(-90)`).attr("text-anchor", "middle")
    .text(isS() ? "success (mean of three runs)" : `${Mt.btn.toLowerCase()} (${Mt.pct ? "%" : "px"}, mean of three runs) · up = pays more`)
    .each(function () {  // shorten the title until it fits the plot's height
      const room = h - m.b - m.t, opts = isS() ? ["success (mean of three runs)", "success (mean of 3 runs)", "success"]
        : [`${Mt.btn.toLowerCase()} (${Mt.pct ? "%" : "px"}, mean of three runs) · up = pays more`, `${Mt.btn.toLowerCase()} (${Mt.pct ? "%" : "px"}, mean of 3 runs)`, `${Mt.btn.toLowerCase()} (${Mt.pct ? "%" : "px"})`];
      for (const o of opts) { this.textContent = o; if (this.getComputedTextLength() <= room) break; }
    });
  svg.selectAll("g.xax").data([0]).join("g").attr("class", "axis xax").attr("transform", `translate(0,${h - m.b})`)
    .call(d3.axisBottom(x).tickValues(LATENCIES).tickSize(3).tickFormat((d) => (d === state.dfocus ? `${d} = my latency` : d))).call((q) => q.select(".domain").attr("stroke", "#c9c9cf"));
  svg.selectAll("line.zero").data([0]).join("line").attr("class", "zero").attr("x1", m.l).attr("x2", w - m.r)
    .attr("y1", y(0)).attr("y2", y(0)).attr("stroke", COLOR.ref).attr("stroke-width", 1.4);
  // layers: lines, the candidate's band (under the marks, so the points stay hoverable), marks, rings
  for (const c of ["lines", "cib", "marks", "rings"]) svg.selectAll(`g.${c}`).data([0]).join("g").attr("class", c);

  // B shows only the two series (strategy × h) that hold the baseline and the candidate: their schedules
  // at every latency, with their runs. Other schedules are chosen in A. An async series starts from
  // sync without latency (at d = 0 all strategies are the same schedule): a small grey point, dotted.
  const sched = (id) => DATA.schedById.get(id);
  const pairKeys = new Set([state.ref, state.cand].map((id) => sched(id)).filter((q) => q && !q.replicate).map((q) => `${q.strategy}${q.horizon}`));
  const op = () => 1;
  // only the pair's (one or two) series are drawn, so they sit right on their latency tick, nudged
  // apart only when there are two
  const drawnK = [...pairKeys].sort((a, b) => DODGE[a] - DODGE[b]);
  const offK = new Map(drawnK.map((k, i) => [k, drawnK.length > 1 ? (i ? 6 : -6) : 0]));
  const lx = (p) => x(p.d) + (offK.get(key(p)) ?? 0);
  const px = lx;

  const lines = [];
  for (const s of STRATEGIES) for (const hz of HORIZONS) {
    if (!pairKeys.has(`${s}${hz}`)) continue;
    const ps = pts.filter((p) => p.strat === s && p.h === hz).sort((a, b) => a.d - b.d);
    if (!ps.length) continue;
    const zero = pts.find((p) => p.strat === "sync" && p.d === 0 && p.h === hz);
    lines.push({ k: `${s}${hz}`, s, hz, ps, lead: s !== "sync" && zero ? [zero, ps[0]] : null });
  }
  const vis = pts.filter((p) => pairKeys.has(key(p)));
  const starts = lines.filter((l) => l.lead && !pairKeys.has(key(l.lead[0]))).map((l) => l.lead[0]);
  const line = d3.line().x(lx).y((p) => y(p.v));
  svg.select("g.lines").selectAll("g.sl").data(lines, (l) => l.k).join((en) => {
    const q = en.append("g").attr("class", "sl"); q.append("path").attr("class", "lead"); q.append("path").attr("class", "main"); q.append("text").attr("class", "end"); return q;
  }).attr("opacity", 1)
    // async with d = 0 is identical to sync d = 0, so async lines start from that shared point (dotted)
    .call((q) => q.select(".lead").attr("d", (l) => (l.lead ? `M${lx(l.lead[0])},${y(l.lead[0].v)}L${lx(l.lead[1])},${y(l.lead[1].v)}` : null))
      .attr("fill", "none").attr("stroke", (l) => STRAT_COLOR[l.s]).attr("stroke-width", 1.2).attr("stroke-dasharray", "1.5 3"))
    .call((q) => q.select(".main").attr("d", (l) => line(l.ps)).attr("fill", "none").attr("stroke", (l) => STRAT_COLOR[l.s])
      .attr("stroke-width", (l) => (pairKeys.has(l.k) ? 2.4 : 1.6)).attr("stroke-dasharray", (l) => DASH[l.hz]))
    // the strong series say which horizon they are at their right end
    .call((q) => q.select(".end").attr("x", (l) => lx(l.ps[l.ps.length - 1]) + ([state.ref, state.cand].includes(l.ps[l.ps.length - 1].id) ? 12 : 7)).attr("y", (l) => y(l.ps[l.ps.length - 1].v) + 3.5)
      .attr("font-size", 9.5).attr("font-weight", 700).attr("fill", COLOR.ink).attr("stroke", "#fafafb").attr("stroke-width", 3).attr("paint-order", "stroke")
      .text((l) => (pairKeys.has(l.k) ? `h${l.hz}` : "")));

  svg.select("g.marks").selectAll("circle.start").data([...new Set(starts)], (p) => p.id).join("circle").attr("class", "start")
    .attr("cx", px).attr("cy", (p) => y(p.v)).attr("r", 3.2).attr("fill", "#fafafb").attr("stroke", "#9a9aa2").attr("stroke-width", 1.3)
    .on("mousemove", (ev, p) => showTip(ev, `<b>d = 0: no latency</b>, so every strategy is the same schedule (${label(p.id)}): ${fmtMetric(state.metric, p.abs)}<br><span class="k">the async series starts here</span>`))
    .on("mouseleave", hideTip);
  const mk = svg.select("g.marks").selectAll("g.pm").data(vis, (p) => p.id).join((en) => {
    const q = en.append("g").attr("class", "pm").style("cursor", "pointer");
    q.append("line").attr("class", "ci"); q.append("g").attr("class", "re"); q.append("path").attr("class", "sym"); q.append("circle").attr("class", "hit");
    return q;
  }).attr("opacity", 1).attr("transform", (p) => `translate(${px(p)},0)`);
  // spread of the three runs of the same schedule (symbol = their mean, small hollow circles = each run)
  mk.select(".ci").attr("y1", (p) => y(Math.min(p.v, ...p.re))).attr("y2", (p) => y(Math.max(p.v, ...p.re))).attr("stroke", (p) => STRAT_COLOR[p.strat])
    .attr("stroke-width", 1).attr("stroke-opacity", 0.6);
  mk.select(".re").selectAll("circle").data((p) => p.re.map((v) => ({ v, strat: p.strat }))).join("circle")
    .attr("cy", (q) => y(q.v)).attr("r", 2.3).attr("fill", "#fafafb").attr("stroke", (q) => STRAT_COLOR[q.strat]).attr("stroke-width", 1);
  mk.select(".sym").attr("transform", (p) => `translate(0,${y(p.v)})`)
    .attr("d", (p) => d3.symbol(STRAT_SYMBOL[p.strat], 44)())
    .attr("fill", (p) => STRAT_COLOR[p.strat])
    .attr("fill-opacity", (p) => (p.sig || p.id === state.ref ? 1 : 0.35))
    .attr("stroke", (p) => (p.sig ? "#fff" : STRAT_COLOR[p.strat]))
    .attr("stroke-width", 1);
  mk.select(".hit").attr("cy", (p) => y(p.v)).attr("r", 6).attr("fill", "transparent");
  mk.on("click", (ev, p) => { hideTip(); if (ev.shiftKey) update({ ref: p.id }); else update({ cand: p.id }); })
    .on("mousemove", (ev, p) => showTip(ev, tipHtml(p)))
    .on("mouseleave", hideTip);

  // Finding 2's check run (PushT, success, all start states): sync without latency that skips the first 4
  // actions of every plan, drawn at d = 0 next to the series with the same h. At h = 4 it separates the two
  // things latency changes together for async: skipping the first actions, and acting while thinking.
  const hzs = [...new Set([...pairKeys].map((k) => +k.match(/\d+$/)[0]))];
  const chk = isS() && !state.brushed && DATA.checks?.skip4 ? hzs.filter((hz) => DATA.checks.skip4.success_runs[hz]).map((hz) => {
    const r = DATA.checks.skip4.success_runs[hz];
    return { hz, abs: d3.mean(r), v: d3.mean(r) - base, re: r.map((q) => q - base), raw: r };
  }) : [];
  const ckx = x(0) + 16;
  const cg = svg.select("g.marks").selectAll("g.chk").data(chk, (c) => c.hz).join((en) => {
    const q = en.append("g").attr("class", "chk").style("cursor", "help");
    q.append("line"); q.append("g").attr("class", "re"); q.append("path"); q.append("text"); return q;
  }).attr("transform", (c, i) => `translate(${ckx + i * 12},0)`);
  cg.select("line").attr("y1", (c) => y(d3.min(c.re))).attr("y2", (c) => y(d3.max(c.re))).attr("stroke", "#77777f").attr("stroke-opacity", 0.6);
  cg.select(".re").selectAll("circle").data((c) => c.re).join("circle").attr("cy", (v) => y(v)).attr("r", 2.2).attr("fill", "#fafafb").attr("stroke", "#77777f");
  cg.select("path").attr("transform", (c) => `translate(0,${y(c.v)})`).attr("d", d3.symbol(d3.symbolStar, 70)()).attr("fill", "#55555c").attr("stroke", "#fff").attr("stroke-width", 0.6);
  // one label for all stars, right of the last one (each star names its h in its tooltip)
  cg.select("text").attr("x", 8).attr("y", (c) => y(d3.mean(chk, (q) => q.v)) + 3.5).attr("font-size", 9.5).attr("font-weight", 700).attr("fill", "#55555c")
    .attr("stroke", "#fafafb").attr("stroke-width", 3).attr("paint-order", "stroke")
    .text((c, i) => (i === chk.length - 1 ? (chk.length > 1 ? `skip 4 (${chk.map((q) => `h${q.hz}`).join(", ")})` : "skip 4") : ""));
  cg.on("mousemove", (ev, c) => showTip(ev, `<b>check run</b> (not a schedule): sync <b>without latency</b> that skips the first 4 actions of every plan, h = ${c.hz}<br>success ${Math.round(c.abs * 100)} % (runs ${c.raw.map((q) => Math.round(q * 100)).join(", ")} %)<br><span class="k">async at d = 4 also skips 4 actions, but acts while thinking; this point skips them without any latency</span>`))
    .on("mouseleave", hideTip);

  // baseline (on the zero line) and candidate: rings with a word, and the candidate's distance
  // to the zero line, which is the value of the current cell in A
  const rings = [{ id: state.ref, k: "ref", t: "baseline", col: COLOR.ref }, { id: state.cand, k: "cand", t: "candidate", col: COLOR.cand }]
    .map((r) => ({ ...r, p: pts.find((p) => p.id === r.id) })).filter((r) => r.p);
  const rg = svg.select("g.rings").selectAll("g.rg").data(rings, (r) => r.t).join((en) => {
    const q = en.append("g").attr("class", "rg").attr("pointer-events", "none");
    q.append("line"); q.append("circle"); q.append("text").attr("class", "who"); q.append("text").attr("class", "dv"); return q;
  }).attr("transform", (r) => `translate(${px(r.p)},${y(r.p.v)})`);
  rg.select("circle").attr("r", 7.5).attr("fill", "none").attr("stroke", (r) => r.col).attr("stroke-width", 2.2);
  // the 95 % interval of the candidate's paired difference, drawn along its line to the baseline: where
  // it crosses the black line, the data are compatible with no difference
  const candP = rings.find((q) => q.k === "cand")?.p;
  // success: the interval adjusted for all compared pairs, so it misses the baseline exactly when the
  // point is filled; costs (not tested) and selections: the plain 95 % interval
  const adj = isS() && candP && state.cand !== state.ref ? adjustedInterval(state.ref, state.cand, state.brushed) : null;
  const ciC = candP && state.cand !== state.ref ? (adj ? { lo: adj.lo / 100, hi: adj.hi / 100 } : aggregateRuns(state.cand, state.metric, state.brushed, state.ref)) : null;
  svg.select("g.cib").selectAll("rect.ci").data(candP && ciC && ciC.lo !== null ? [candP] : []).join("rect").attr("class", "ci")
    .attr("transform", (p) => `translate(${px(p)},${y(p.v)})`)
    .attr("x", -4).attr("width", 8).attr("rx", 2)
    .attr("y", () => y(ciC.hi) - y(candP.v))
    .attr("height", () => Math.max(1, y(ciC.lo) - y(ciC.hi)))
    .attr("fill", COLOR.cand).attr("fill-opacity", 0.22).attr("stroke", COLOR.cand).attr("stroke-opacity", 0.6)
    .attr("pointer-events", "all").style("cursor", "help")
    .on("mousemove", (ev) => showTip(ev, ciC ? `<b>${adj ? "plausible range" : "95 % interval"}</b> of the candidate's difference to the baseline: ${adj ? `${Math.round(adj.lo)} … ${Math.round(adj.hi)} points, counting all the pairs compared` : `${fmtMetric(state.metric, ciC.lo, true)} … ${fmtMetric(state.metric, ciC.hi, true)} (95 %; costs are not tested)`}<br>${adj ? (adj.lo > 0 || adj.hi < 0 ? "it misses the black line: <b>unlikely to be chance</b>" : "it crosses the black line: <b>could be chance</b>") : ""}` : ""))
    .on("mouseleave", hideTip);
  rg.select("line").attr("y1", 0).attr("y2", (r) => (r.k === "cand" ? y(0) - y(r.p.v) : 0))
    .attr("stroke", COLOR.cand).attr("stroke-width", 2).attr("stroke-dasharray", "3 2");
  // word above the ring (below when the candidate is under 0 or the ring is at the top). When the two
  // rings are close, the upper one is named above and the lower one below; without room for that,
  // the word goes to the outer side of its ring.
  const above = (r) => (r.k === "ref" || r.p.v >= 0) && y(r.p.v) - 22 > m.t;
  const other = (r) => rings.find((q) => q !== r);
  const clash = rings.length === 2 && Math.abs(px(rings[0].p) - px(rings[1].p)) < 62 && Math.abs(y(rings[0].p.v) - y(rings[1].p.v)) < 34;
  const upper = (r) => { const o = other(r); return y(r.p.v) < y(o.p.v) || (y(r.p.v) === y(o.p.v) && r.k === "ref"); };
  const room = (r) => (upper(r) ? y(r.p.v) - 22 > m.t : y(r.p.v) + 24 < h - m.b);
  const side = (r) => clash && !room(r);
  const toLeft = (r) => (px(r.p) + 70 > w - 2 ? true : px(r.p) - 70 < m.l ? false : px(r.p) <= px(other(r).p));
  rg.select("text.who").attr("y", (r) => (side(r) ? 4 : clash ? (upper(r) ? -11 : 19) : above(r) ? -11 : 19)).attr("x", (r) => (side(r) ? (toLeft(r) ? -12 : 12) : 0))
    .attr("text-anchor", (r) => (side(r) ? (toLeft(r) ? "end" : "start") : "middle")).attr("font-size", 10.5)
    .attr("font-weight", 800).attr("fill", (r) => (r.k === "cand" ? "#9a6a00" : COLOR.ref))
    .attr("stroke", "#fafafb").attr("stroke-width", 3).attr("paint-order", "stroke")
    .text((r) => (r.k === "ref" ? `baseline ${fmtMetric(state.metric, base)}${isS() ? "" : Mt.pct ? "" : " px"}` : r.t));
  // a word never leaves the plot: near the left axis it is anchored at its start, near the bottom it goes above
  rg.select("text.who").each(function (r) {
    const bb = this.getBBox(), X0 = px(r.p) + bb.x, X1 = X0 + bb.width, Y1 = y(r.p.v) + bb.y + bb.height;
    if (X0 < m.l + 2) d3.select(this).attr("text-anchor", "start").attr("x", m.l + 2 - px(r.p));
    else if (X1 > w - 2) d3.select(this).attr("text-anchor", "end").attr("x", w - 2 - px(r.p));
    if (Y1 > h - m.b - 1) d3.select(this).attr("y", -11);
  });
  rg.select("text.dv").attr("x", -10).attr("text-anchor", "end").attr("y", (r) => (y(0) - y(r.p.v)) / 2 + 4).attr("font-size", 10.5).attr("font-weight", 800)
    .attr("fill", "#9a6a00").attr("stroke", "#fafafb").attr("stroke-width", 3).attr("paint-order", "stroke")
    .text((r) => (r.k === "cand" && Math.abs(y(0) - y(r.p.v)) > 16 ? pts100(r.p.v) : ""));
  // the difference label sits left of its line, else right of it, else moves along the line, never over
  // the rings' words or the series' end labels
  const others = [...svg.selectAll("g.rg text.who, g.sl text.end").nodes()].filter((t) => t.textContent);
  const hit = (el) => { const a = el.getBoundingClientRect();
    return others.some((o) => { const b = o.getBoundingClientRect(); return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom; }); };
  rg.filter((r) => r.k === "cand").select("text.dv").each(function (r) {
    if (!this.textContent) return;
    const el = d3.select(this), mid = (y(0) - y(r.p.v)) / 2 + 4;
    const tries = [[-10, "end", mid], [10, "start", mid], [-10, "end", mid * 0.5], [10, "start", mid * 0.5], [-10, "end", mid * 1.5], [10, "start", mid * 1.5]];
    for (const [dx, an, yy] of tries) { el.attr("x", dx).attr("text-anchor", an).attr("y", yy); if (!hit(this)) break; }
  });

  // the baseline's value is named on its ring (no separate label on the line, which crowded the plot)
  svg.selectAll("text.zl").remove();
  // last pass: labels never overprint. In order of importance, each label that touches one already
  // placed moves up or down by a line; the series' end labels and the check-run label give way first
  // and are hidden if no place is free
  const order_ = [...svg.selectAll("g.rg text.who").nodes(), ...svg.selectAll("g.rg text.dv").nodes(),
    ...svg.selectAll("g.sl text.end").nodes(), ...svg.selectAll("g.chk text").nodes()].filter((t) => t.textContent);
  const placed = [];
  const hits = (r) => placed.some((q) => r.left < q.right - 1 && q.left < r.right - 1 && r.top < q.bottom - 1 && q.top < r.bottom - 1);
  const plotR = svg.select("rect.pbg").node().getBoundingClientRect();
  for (const el of order_) {
    el.removeAttribute("display");
    const y0 = +el.getAttribute("y");
    let ok_ = false;
    for (const dy of [0, -12, 12, -24, 24]) {
      el.setAttribute("y", y0 + dy);
      const r = el.getBoundingClientRect();
      if (!hits(r) && r.top >= plotR.top - 14 && r.bottom <= plotR.bottom + 2) { ok_ = true; placed.push(r); break; }
    }
    if (!ok_) {
      const minor = el.closest("g.sl") || el.closest("g.chk");
      el.setAttribute("y", y0);
      if (minor) el.setAttribute("display", "none"); else placed.push(el.getBoundingClientRect());
    }
  }
  svg.selectAll("text.xt").data([0]).join("text").attr("class", "axis-title xt").attr("x", w - m.r).attr("y", h - 4)
    .attr("text-anchor", "end").text("inference latency d (steps; 1 step = 100 ms) →");
}

function tipHtml(p) {
  let html = `<b>${label(p.id)}</b><br><span class="k">${METRICS[state.metric].label}:</span> ${fmtMetric(state.metric, p.abs)} <span class="k">(mean of three runs on the same ${p.n} start states)</span>`;
  if (p.id === state.ref) html += `<br><b>this is the baseline</b> (the black line)`;
  else {
    html += `<br><span class="k">vs baseline:</span> <b>${pts100(p.v)} ${METRICS[state.metric].pct ? "points" : "px"}</b> <span class="k">on the same start states</span>`;
    if (p.f && !p.f.comparable) html += `<br>${testLine(p.f)} · <b>not tested against this baseline</b>: ${whyNot(state.ref, p.id)}; clicking it makes it the candidate and moves the baseline to its latency`;
    else if (p.f) html += `<br>${state.brushed ? "<b>no test</b> on a selection made from the outcomes" : chanceWords(p.f)}<br>${testLine(p.f)}`;
  }
  if (p.reAbs.length) html += `<br><span class="k">its three runs:</span> ${p.reAbs.map((v) => fmtMetric(state.metric, v)).join(", ")} <span class="k">(hollow marks)</span>`;
  if (p.strat !== "sync" && p.d === 0) html += `<br><span class="k">${missingReason(p.strat, 0, p.h)}</span>`;
  return `${html}<br><span class="k">click = candidate · shift-click = baseline</span>`;
}

export function resizeResponse() { render(); }
