import { state, update, bus, DEFAULTS, guards } from "./state.js";
import { DATA, TASKS, loadBase, loadRun, comparable, atLatency, whyNot, STRAT_SHORT, outcomes } from "./data.js";
import { METRICS, STRAT_COLOR, STRAT_GLYPH, COLOR } from "./util.js";
import { initResponse, resizeResponse } from "./views/response.js";
import { initPairs, resizePairs, adjustedInterval, flips } from "./views/pairs.js";
import { initSeedTable, resizeSeedTable, rebuildColumns } from "./views/seedtable.js";
import { initWorkspace, resizeWorkspace, step, togglePlay, stopPlay } from "./views/workspace.js";
import { initTimeline, resizeTimeline } from "./views/timeline.js";

// The replay opens on a seed that flips between baseline and candidate, in the more common direction
// (e.g. sync ✗ → async ✓ when the candidate mostly rescues seeds), so the first episode shown tells
// the main story of the pair instead of one where both runs end alike.
// The start state D and E open on for a pair: one that flips in the direction of the pair's overall
// difference (all three runs), so a pair where the candidate is better opens on a start state the
// candidate wins, and one that repeats in every run if there is one.
function firstFlip(ref, cand) {
  const mean = (id) => d3.mean(DATA.seeds, (s) => d3.mean(outcomes(id, s)));
  const better = mean(cand) >= mean(ref);
  const [w, l] = better ? [cand, ref] : [ref, cand];  // the side that wins the flip, the side that loses it
  const flips = DATA.seeds.filter((s) => DATA.ep.get(w).get(s)?.success === 1 && DATA.ep.get(l).get(s)?.success === 0);
  const always = flips.filter((s) => outcomes(w, s).every((v) => v === 1) && outcomes(l, s).every((v) => v === 0));
  const any = DATA.seeds.filter((s) => DATA.ep.get(ref).get(s)?.success !== DATA.ep.get(cand).get(s)?.success);
  return always[0] ?? flips[0] ?? any[0] ?? DATA.seeds[0];
}

// Only comparable pairs can be chosen (data.comparable). A choice that would make the pair not
// comparable is not applied and A says why; nothing is changed behind the user's back. A cell in A
// sets both sides at once, so every comparable pair is one click away.
function keepComparable(patch, st) {
  // the refusal note lasts until the next deliberate change (a seed, a selection, a time window, the
  // question, the task or "my latency"); hovering and the replay moving its cursor keep it
  if (!("ref" in patch) && !("cand" in patch)) {
    const deliberate = ["seed", "brushed", "win", "metric", "task", "dfocus"].some((k) => k in patch);
    return st.blocked && deliberate && !("blocked" in patch) ? { ...patch, blocked: null } : patch;
  }
  const ref = patch.ref ?? st.ref, cand = patch.cand ?? st.cand;
  // a schedule is never compared with itself: choosing the other side's schedule swaps the pair
  if (ref === cand) return "cand" in patch && !("ref" in patch) ? { ...patch, ref: st.cand, blocked: null } : { ...patch, cand: st.ref, blocked: null };
  // a pair with no latency on both sides has no place in A (it shows d = 2 and 4): a schedule at d = 0
  // chosen in B becomes the no-latency baseline of a schedule with latency and the same h
  const lat = (id) => DATA.schedById.get(id).latency;
  const chosen0 = "cand" in patch ? patch.cand : patch.ref;
  if ((lat(ref) === 0 && lat(cand) === 0) || (lat(chosen0) === 0 && !comparable(ref, cand))) {
    const chosen = chosen0, h = DATA.schedById.get(chosen).horizon;
    const fam = (id) => id.replace(/_d\d+_h\d+$/, "");
    const tries = [st.cand, st.ref, ...[st.dfocus ?? 4, 4, 2].flatMap((d) => [`${fam(st.cand)}_d${d}_h${h}`, `${fam(st.ref)}_d${d}_h${h}`, `sync_d${d}_h${h}`])];
    const other = tries.find((id) => id && DATA.schedById.has(id) && lat(id) > 0 && comparable(chosen, id));
    if (other) return { ...patch, ref: chosen, cand: other, blocked: `<b>${shortName(chosen)}</b> (no latency) is now the baseline of <b>${shortName(other)}</b>, so the pair has one cause and a cell in A` };
  }
  if (comparable(ref, cand)) return { ...patch, blocked: null };
  // Not comparable (it would mix two causes): instead of refusing, the other side moves to the chosen
  // schedule's latency, keeping its own strategy and h (sync d0 if that schedule does not exist there),
  // and a line in A says so.
  const which = "cand" in patch && !("ref" in patch) ? "cand" : "ref";
  const chosen = patch[which], other = which === "cand" ? st.ref : st.cand;
  const d = DATA.schedById.get(chosen).latency;
  const tries = [other.replace(/_d\d+_/, `_d${d}_`), `sync_d${d}_h${DATA.schedById.get(other).horizon}`, `sync_d0_h${DATA.schedById.get(chosen).horizon}`];
  const moved = tries.find((id) => DATA.schedById.has(id) && id !== chosen && comparable(chosen, id) && !(lat(chosen) === 0 && lat(id) === 0));
  if (!moved) {
    const out = { ...patch }; delete out.ref; delete out.cand;
    out.blocked = `<b>${shortName(chosen)}</b> cannot be compared with one cause here: click a cell in A`;
    return out;
  }
  const side = which === "cand" ? "baseline" : "candidate";
  return { ...patch, [which === "cand" ? "ref" : "cand"]: moved,
    blocked: `${side} moved to <b>${shortName(moved)}</b> (from ${shortName(other)}), so the pair differs in one thing only` };
}
const shortName = (id) => { const q = DATA.schedById.get(id); return `${STRAT_SHORT[q.strategy]} d${q.latency} h${q.horizon}`; };
guards.push(keepComparable);

// A shows one latency ("my latency"). Choosing another latency carries the pair over to it (same
// strategies and h; sync d0 stays the no-latency reference), and choosing a pair at another latency
// (in B, the ranking or a URL) moves A to that latency, so the compared pair is always in A's table.
// A pair between d = 2 and d = 4 has no cell in A; A then says so.
const latOf = (id) => DATA.schedById.get(id)?.latency;
const atD = (id, d) => (latOf(id) === 0 ? id : id.replace(/_d\d+_/, `_d${d}_`));
function pairLatency(ref, cand) {
  const a = latOf(ref), b = latOf(cand);
  if (a === b && a > 0) return a;
  if (a === 0 && b > 0) return b;
  if (b === 0 && a > 0) return a;
  return null;  // across two latencies (or both d0)
}
function followLatency(patch, st) {
  if ("dfocus" in patch && patch.dfocus !== null && !("ref" in patch) && !("cand" in patch)) {
    const ref = atD(st.ref, patch.dfocus), cand = atD(st.cand, patch.dfocus);
    if (pairLatency(st.ref, st.cand) !== null && DATA.schedById.has(ref) && DATA.schedById.has(cand) && comparable(ref, cand)) return { ...patch, ref, cand };
    return patch;
  }
  if (("ref" in patch || "cand" in patch) && !("dfocus" in patch)) {
    const d = pairLatency(patch.ref ?? st.ref, patch.cand ?? st.cand);
    if (d !== null && d !== st.dfocus) return { ...patch, dfocus: d };
  }
  return patch;
}
guards.push(followLatency);
// choosing another pair (a cell, a ranking row, a point in B) opens D and E on a start state that
// shows the pair's difference; a swap keeps the start state (same two schedules)
function pairStartState(patch, st) {
  if (!("ref" in patch) && !("cand" in patch) || "seed" in patch) return patch;
  const ref = patch.ref ?? st.ref, cand = patch.cand ?? st.cand;
  if ((ref === st.ref && cand === st.cand) || (ref === st.cand && cand === st.ref)) return patch;
  return { ...patch, seed: firstFlip(ref, cand), run: 0, win: null, t: 0 };
}
guards.push(pairStartState);


// Switching the task reloads both data tables; the same schedule ids exist in both tasks, so the
// compared pair is kept and the views re-render because "task" changed.
async function setTask(task) {
  if (task === state.task || !TASKS[task]) return;
  await loadBase(task);
  rebuildColumns();
  const keep = (id, dflt) => (DATA.schedById.has(id) ? id : dflt);
  const ref = keep(state.ref, DEFAULTS.ref), cand = keep(state.cand, DEFAULTS.cand);
  Object.assign(state, { ref, cand });
  update({ task, seed: firstFlip(ref, cand), win: null, brushed: null, hoverSeed: null, hoverChunk: null });
}

function initTaskSwitch() {
  const btns = d3.select("#taskSeg").selectAll("button").data(Object.keys(TASKS)).join("button")
    .text((d) => TASKS[d].label).attr("title", (d) => TASKS[d].title).on("click", (ev, d) => setTask(d));
  const mark = () => btns.classed("on", (d) => d === state.task);
  mark();
  bus.on("change.task", (keys) => { if (keys.has("task")) mark(); });
}

// One question for the whole interface: the outcome (success) or one of the costs; A, B and C follow it.
function initMetric() {
  const btns = d3.select("#metricSeg").selectAll("button").data(Object.keys(METRICS)).join("button")
    .text((d) => METRICS[d].btn).attr("title", (d) => `${METRICS[d].sub}: ${METRICS[d].note}`).on("click", (ev, d) => update({ metric: d }));
  const mark = () => btns.classed("on", (d) => d === state.metric);
  mark();
  bus.on("change.metric", (keys) => { if (keys.has("metric")) mark(); });
}

// The pair is chosen only in the Pair Overview (A) and its ranking column; the header has no pair controls.
function initPickers() {
  bus.on("change.pickers", (keys) => {
    if (keys.has("ref") || keys.has("cand")) { loadRun(state.ref); loadRun(state.cand); }
  });
  d3.select("#resetBtn").on("click", () => {
    stopPlay();
    update({ ...DEFAULTS, task: state.task, seed: firstFlip(DEFAULTS.ref, DEFAULTS.cand), brushed: null });
  });
}

// The pair in the header ties the two colourings together: each role (C–E) next to its strategy glyph (A–B).
function initPairChip() {
  const draw = () => {
    const one = (id, role, col, txt) => {
      const q = DATA.schedById.get(id);
      return `<span class="role" style="color:${txt}"><i style="background:${col}"></i>${role}</span> <span style="color:${STRAT_COLOR[q.strategy]}">${STRAT_GLYPH[q.strategy]}</span> ${STRAT_SHORT[q.strategy]} d${q.latency} h${q.horizon}`;
    };
    d3.select("#pairChip").html(`${one(state.ref, "baseline", COLOR.ref, COLOR.ref)} <span class="arr">→</span> ${one(state.cand, "candidate", COLOR.cand, "#9a6a00")}`);
  };
  draw();
  bus.on("change.pairchip", (keys) => { if (["ref", "cand", "task"].some((k) => keys.has(k))) draw(); });
}

// First-visit guide as a short tour: one step per part of the interface, the part it explains is
// highlighted and the card sits next to it. "? Guide" reopens it; Esc or Skip closes it.
const TOUR = [
  { t: "What ChunkScope compares", body: `A robot policy plans 16 moves at a time (a <b>chunk</b>) from one camera picture. The plan is ready only <i>d</i> × 100 ms later (<b>latency</b>); the robot executes its first <i>h</i> moves (<b>horizon</b>), then switches to the next plan.
      <ul><li><span class="tS">Sync</span> waits while the policy thinks.</li><li><span class="tN">Naive async</span> keeps moving on the old plan and switches abruptly.</li><li><span class="tI">Inpaint async</span> keeps moving and makes the new plan continue the old one.</li></ul>
      Every schedule (strategy × <i>d</i> × <i>h</i>) ran <b>three times</b> from the <b>same 30 start states</b>, on PushT and Catch the ball.` },
  { sel: "#topbar", t: "One pair, one question", body: `Every view shows the same two schedules: the <b>baseline</b> (black) and the <b>candidate</b> (orange), named at the top with their strategy symbol (● sync, ■ naive, ◆ inpaint). <b>show</b> picks what A–C display: success, or one of the costs (idle, outdated plan, jump).` },
  { sel: "#pA", t: "A · which two schedules differ?", body: `A table at <b>my latency</b> (d = 2 or 4, chosen above it), one row per strategy and <i>h</i>. The <b>triangle</b> compares the schedules at that latency (rows = candidate, columns = baseline, as labelled); <b>vs. d0</b> compares each with sync without latency, i.e. what the latency costs. <span style="color:#5e3c99;font-weight:700">Purple</span> = the candidate succeeds more often; a dark <b>frame</b> = unlikely to be chance (three runs, corrected for all pairs). <b>Click a cell</b> to compare that pair, <b>⇄ swap</b> to turn it round. The last column shows each schedule's success; ▌ = not distinguishable from the best.` },
  { sel: "#pB", t: "B · how does it change with latency?", body: `Success (or cost) against latency <i>d</i>, for the baseline's and the candidate's schedules only (their strategy and <i>h</i> at every latency); the black line is the baseline. Small hollow marks = each of the three runs, the spread chance alone produces; the orange band = the plausible range of the candidate's difference (missing the black line = unlikely to be chance). In PushT, ★ = a check run without latency that skips the first 4 actions. Choose other schedules in A.` },
  { sel: "#pC", t: "C · which start states flip?", body: `One row per start state, the ones whose outcome flips first. Wide cell = run 0, narrow cells = the two re-runs; <b>≈</b> = not the same outcome in every run, so that flip may be chance. Right: what each schedule paid there. <b>Click a cell</b> to replay that run; drag on the right to select start states (A and B recompute).` },
  { sel: "#pD", t: "D · where does it go wrong?", body: `Both robots from the chosen start state on one board, opened at the moment that most likely explains the pair: the plan being executed (solid), the planned rest (dashed), where things were when the plan was made (dotted), and <span style="color:#c2185b;font-weight:700">jumps</span> when a plan switches. Switch the replayed run at the top.` },
  { sel: "#pE", t: "E · when does it wait or jump?", body: `A shared time axis: when the policy thinks, when the robot acts or waits (hatched), each jump next to an ordinary step (grey), and how each run ends. Drag to select a time window for D.<p class="muted">Keys: ←/→ step, space play/pause, Esc clears the time window and the selection.</p>` },
];
function initGuide() {
  const g = document.getElementById("guide"), card = g.querySelector(".guide-card");
  let k = 0, lit = null;
  const place = () => {
    const s = TOUR[k];
    if (lit) lit.classList.remove("tour-focus");
    lit = s.sel ? document.querySelector(s.sel) : null;
    if (lit) lit.classList.add("tour-focus");
    g.classList.toggle("centered", !lit);
    document.getElementById("guideStep").textContent = `${k + 1} / ${TOUR.length}`;
    document.getElementById("guideTitle").textContent = s.t;
    document.getElementById("guideBody").innerHTML = s.body;
    document.getElementById("guideBack").disabled = k === 0;
    document.getElementById("guideNext").textContent = k === TOUR.length - 1 ? "Start exploring" : "Next ▶";
    card.style.left = card.style.top = "";
    if (!lit) return;
    // on a scrolled page (laptop layout) the panel is brought into view before the card is placed
    lit.scrollIntoView({ block: lit.getBoundingClientRect().height > innerHeight ? "start" : "nearest", inline: "nearest", behavior: "instant" });
    // beside the highlighted part where there is room, else below it; always inside the window
    const r = lit.getBoundingClientRect(), c = card.getBoundingClientRect(), W = innerWidth, H = innerHeight, gap = 14;
    let x = r.right + gap <= W - c.width - 8 ? r.right + gap : r.left - gap - c.width >= 8 ? r.left - gap - c.width : (W - c.width) / 2;
    let y = x === (W - c.width) / 2 ? Math.min(r.bottom + gap, H - c.height - 8) : r.top;
    card.style.left = `${Math.max(8, Math.min(W - c.width - 8, x))}px`;
    card.style.top = `${Math.max(8, Math.min(H - c.height - 8, y))}px`;
  };
  // the tour may scroll the page to the panel it explains; closing it returns to where the user was
  let scroll0 = null;
  const open = () => { k = 0; scroll0 = [scrollX, scrollY]; g.hidden = false; place(); };
  const close = () => {
    g.hidden = true; if (lit) lit.classList.remove("tour-focus"); lit = null;
    if (scroll0) { window.scrollTo({ left: scroll0[0], top: scroll0[1], behavior: "instant" }); scroll0 = null; }
    try { localStorage.setItem("laglens-guide", "1"); } catch (e) { /* storage unavailable */ }
  };
  document.getElementById("guideClose").onclick = close;
  document.getElementById("guideNext").onclick = () => { if (k === TOUR.length - 1) close(); else { k++; place(); } };
  document.getElementById("guideBack").onclick = () => { if (k > 0) { k--; place(); } };
  document.getElementById("helpBtn").onclick = open;
  window.addEventListener("resize", () => { if (!g.hidden) place(); });
  let seen = false;
  try { seen = localStorage.getItem("laglens-guide") === "1"; } catch (e) { /* storage unavailable */ }
  const params = new URLSearchParams(location.search);
  if (!seen && !params.has("noguide")) open();
}

function initKeys() {
  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") { update({ win: null, brushed: null }); if (!document.getElementById("guide").hidden) document.getElementById("guideClose").click(); return; }
    // keys belong to the open guide and to fields; Space (and Enter) also to a focused button or cell
    const tg = ev.target;
    if (!document.getElementById("guide").hidden || ["SELECT", "INPUT", "TEXTAREA"].includes(tg.tagName)) return;
    const control = tg.tagName === "BUTTON" || (tg.getAttribute && tg.getAttribute("tabindex") !== null);
    if (control && (ev.key === " " || ev.key === "Enter")) return;
    if (ev.key === "ArrowRight") step(ev.shiftKey ? 10 : 1);
    else if (ev.key === "ArrowLeft") step(ev.shiftKey ? -10 : -1);
    else if (ev.key === " ") { ev.preventDefault(); togglePlay(); }
  });
}

// URL parameters let a case-study state be reproduced exactly, e.g. ?task=catch&ref=sync_d0_h8&cand=naive_d4_h8&seed=1012&t=80&sel=1001,1002
function applyParams() {
  const p = new URLSearchParams(location.search);
  const patch = {};
  // schedules: known, not a re-run id (re-runs are chosen with run=1/2)
  for (const k of ["ref", "cand"]) if (p.has(k)) {
    const id = p.get(k).replace(/_r\d+$/, "");
    if (DATA.schedById.has(id)) patch[k] = id;
  }
  const seed = +p.get("seed");
  if (p.has("seed") && DATA.seeds.includes(seed)) patch.seed = seed;
  const t = Math.round(+p.get("t"));
  if (p.has("t") && Number.isFinite(t)) patch.t = Math.max(0, t);
  if (["1", "2"].includes(p.get("run"))) patch.run = +p.get("run");
  if (["2", "4"].includes(p.get("d"))) patch.dfocus = +p.get("d");
  if (p.get("d") === "all") patch.dfocus = null;
  if (METRICS[p.get("show")]) patch.metric = p.get("show");
  if (p.has("win")) {
    const w = p.get("win").split(",").map((v) => Math.round(+v)).filter(Number.isFinite).sort((a, b) => a - b);
    if (w.length === 2 && w[1] > w[0]) patch.win = [Math.max(0, w[0]), w[1]];
  }
  if (p.has("sel")) {
    const sel = p.get("sel").split(",").map(Number).filter((v) => DATA.seeds.includes(v));
    if (sel.length) patch.brushed = new Set(sel);
  }
  Object.assign(state, patch);
  // a schedule is never compared with itself
  if (state.ref === state.cand) state.cand = state.ref === DEFAULTS.cand ? DEFAULTS.ref : DEFAULTS.cand;
  // a link to a pair that is not compared opens the nearest comparable one: the candidate at the
  // baseline's latency, else at the baseline's horizon
  if (!comparable(state.ref, state.cand)) {
    const r = DATA.schedById.get(state.ref), c = DATA.schedById.get(state.cand);
    const tries = [atLatency(state.cand, r.latency), `${c.strategy}_d${c.latency}_h${r.horizon}`, DEFAULTS.cand, DEFAULTS.ref];
    state.cand = tries.find((id) => DATA.schedById.has(id) && id !== state.ref && comparable(state.ref, id)) ?? DEFAULTS.cand;
    if (!comparable(state.ref, state.cand)) { state.ref = DEFAULTS.ref; state.cand = DEFAULTS.cand; }
  }
  // without an explicit d, A opens at the latency of the linked pair
  if (!["2", "4"].includes(p.get("d"))) state.dfocus = pairLatency(state.ref, state.cand) ?? state.dfocus;
}

// The address bar follows the state (replaceState, no history entries), so the current view can be
// shared or reloaded; it writes the same parameters applyParams reads.
function initUrlSync() {
  let timer = null;
  const write = () => {
    const p = new URLSearchParams();
    const keep = new URLSearchParams(location.search);
    if (keep.has("noguide")) p.set("noguide", "");
    if (state.task !== DEFAULTS.task) p.set("task", state.task);
    p.set("ref", state.ref); p.set("cand", state.cand);
    p.set("d", state.dfocus === null ? "all" : String(state.dfocus));
    if (state.metric !== DEFAULTS.metric) p.set("show", state.metric);
    if (state.seed !== null) p.set("seed", String(state.seed));
    if (state.run) p.set("run", String(state.run));
    if (state.t > 0) p.set("t", String(state.t));
    if (state.win) p.set("win", state.win.join(","));
    if (state.brushed && state.brushed.size) p.set("sel", [...state.brushed].sort((x, y) => x - y).join(","));
    const q = p.toString().replace(/=(&|$)/g, "$1").replace(/%2C/g, ",");
    try { history.replaceState(null, "", `${location.pathname}?${q}`); } catch (e) { /* e.g. sandboxed frame */ }
  };
  bus.on("change.url", (keys) => {
    if ([...keys].every((k) => k === "hoverSeed" || k === "hoverChunk")) return;
    clearTimeout(timer); timer = setTimeout(write, 250);
  });
}

async function main() {
  const task = new URLSearchParams(location.search).get("task");
  if (TASKS[task]) state.task = task;
  await loadBase(state.task);
  applyParams();
  if (!DATA.schedById.has(state.ref)) state.ref = DATA.schedules[0].schedule;
  if (!DATA.schedById.has(state.cand)) state.cand = DATA.schedules[DATA.schedules.length - 1].schedule;
  if (state.seed === null) state.seed = firstFlip(state.ref, state.cand);
  initTaskSwitch();
  initPairChip();
  initPickers();
  initMetric();
  initPairs();
  initResponse();
  initSeedTable();
  initWorkspace();
  initTimeline();
  initGuide();
  initKeys();
  initUrlSync();
  let raf = null;
  const resizeAll = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { resizePairs(); resizeResponse(); resizeSeedTable(); resizeWorkspace(); resizeTimeline(); });
  };
  window.addEventListener("resize", resizeAll);
  resizeAll();  // after the first layout (notes and legends may wrap once text is in place)
  if (document.fonts) document.fonts.ready.then(resizeAll);
  window.LagLens = { state, update, DATA, adjustedInterval, flips }; // for scripted screenshots / tests
}

main().catch((err) => {
  console.error(err);
  document.getElementById("app").innerHTML = `<p style="padding:20px">Failed to load data: ${err.message}. Serve the <code>src/</code> folder over HTTP (see README).</p>`;
});
