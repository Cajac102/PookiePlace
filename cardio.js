/* cardio.js: 12-month resting heart rate (RHR) plan.
   Loaded by index.html after the main script; uses its helpers ($, db, check, esc, iso, num, clamp). */
(function () {
"use strict";

/* ================= rules from the plan document ================= */
const PLAN_WEEKS = 52;
const RUN_HR_LIMIT = 150;                       // HR at which run-walk sessions switch to walking
const RULES = { riseBpm: 5, minReadings: 3, noImproveWeek: 26, improveBpm: 2 };
// Expected RHR at the checkpoints, as a share of the planned drop (start -> target). For 67 -> 60 this gives 64-65, 62-63, 60-61.
const CP_FRACTIONS = [{ week: 13, label: "M3", lo: 3 / 7, hi: 2 / 7 }, { week: 26, label: "M6", lo: 5 / 7, hi: 4 / 7 },
                      { week: 39, label: "M9", lo: 1, hi: 6 / 7 }, { week: 52, label: "M12", lo: 1, hi: 6 / 7 }];
const checkpoints = () => { const b = S.baseline_rhr, d = Math.max(0, b - S.target_rhr);
  return CP_FRACTIONS.map((c) => ({ week: c.week, label: c.label, lo: Math.round(b - d * c.lo), hi: Math.round(b - d * c.hi) })); };
const DEFAULTS_BY_SPACE = {
  caro:  { start_date: "2027-01-01", baseline_rhr: 67, target_rhr: 60, age: 29, est_max_hr: 190,
           easy_hr_ceiling: 133, hard_lo: 160, hard_hi: 175, profile: "standard", repeat_weeks: [] },
  // Jakob: 27, RHR 60, goal under 55, fitter, so the plan builds up faster
  jakob: { start_date: "2027-01-01", baseline_rhr: 60, target_rhr: 54, age: 27, est_max_hr: 193,
           easy_hr_ceiling: 135, hard_lo: 162, hard_hi: 178, profile: "fast", repeat_weeks: [] },
};
let DEFAULTS = DEFAULTS_BY_SPACE.caro;
const PHASES = {
  1: { name: "Base",        blurb: "Build easy volume. Running is introduced slowly with run-walk." },
  2: { name: "Build",       blurb: "Longer easy sessions, continuous jogging, gentle intervals." },
  3: { name: "Quality",     blurb: "Longer jogs and one hard interval session per week." },
  4: { name: "Consolidate", blurb: "Hold the volume and vary the interval session every 4 weeks." },
};
const HABITS = [
  ["sleep",     "😴 Slept 7–9 hours at a consistent time"],
  ["alcohol",   "🍷 Kept alcohol low"],
  ["caffeine",  "☕ No caffeine after midday, stayed hydrated"],
  ["breathing", "🌬️ 5 min slow breathing (about 5 s in, 5 s out)"],
];

/* ================= the 52-week generator ================= */
// Recovery weeks are every 4th week (4, 8, ... 52): durations/repeats x 0.7, rounded.
// profile "fast" compresses the same progression: it reaches each stage sooner (e.g. continuous jogging from week 9
// instead of week 14). Recovery weeks stay every 4th calendar week. Every profile has a run (session B) every week.
function fastEquivalent(w) {
  if (w <= 8)  return Math.round(1 + (w - 1) * 12 / 7);        // base: weeks 1-8   -> standard weeks 1-13
  if (w <= 20) return 14 + Math.round((w - 9) * 12 / 11);      // build: weeks 9-20  -> 14-26
  if (w <= 36) return 27 + Math.round((w - 21) * 12 / 15);     // quality: 21-36     -> 27-39
  return 40 + Math.round((w - 37) * 12 / 15);                  // consolidate: 37-52 -> 40-52
}
function genWeek(cal, profile) {
  const w = profile === "fast" ? fastEquivalent(cal) : cal;
  const phase = w <= 13 ? 1 : w <= 26 ? 2 : w <= 39 ? 3 : 4;
  const recovery = cal % 4 === 0;
  const r = (n) => recovery ? Math.round(n * 7 / 10) : n;      // x0.7 without floating-point surprises (31.5 -> 32)
  const A_OPTS = ["Elliptical", "Stair master", "Treadmill incline walk"];
  const C_OPTS = ["Elliptical", "Stair master", "Treadmill incline", "Park hills"];

  // A: long easy. 30,35,40,45 then hold 45 | 45,50,55,60 then hold 60 | 60
  let aNom = phase === 1 ? Math.min(45, 30 + 5 * (w - 1)) : phase === 2 ? Math.min(60, 45 + 5 * (w - 14)) : 60;
  const aMin = r(aNom);
  const A = { slot: "A", title: "Long easy", minutes: aMin, intensity: "easy", short: `${aMin} min`,
    modalities: A_OPTS, suggested: A_OPTS[(w - 1) % 3],          // rotate the modality every week
    lines: [`${aMin} min steady, conversational effort`, "Treadmill incline walk: 5–10% incline at 5–6 km/h"] };

  // B: run-walk / jog
  let B;
  if (phase === 1) {
    const jog = w <= 3 ? 2 : w <= 6 ? 3 : w <= 9 ? 4 : 5, reps = r(5);
    B = { slot: "B", title: "Run-walk", minutes: reps * (jog + 2), intensity: "jog", short: `${reps}×(${jog}+2)`,
      lines: [`${reps} × (${jog} min jog + 2 min walk)`] };
  } else if (phase === 2) {
    const d = r(Math.min(20, 10 + (w - 14)));
    B = { slot: "B", title: "Continuous jog", minutes: d, intensity: "jog", short: `${d} min`,
      lines: [`${d} min continuous slow jog`, "Walk breaks are fine whenever you need them"] };
  } else {
    const d = r(w <= 30 ? 25 : w <= 34 ? 28 : 30);
    B = { slot: "B", title: "Long jog", minutes: d, intensity: "jog", short: `${d} min`,
      lines: [`${d} min jog`, "At most one walk break"] };
  }
  B.modalities = ["Treadmill", "Park"]; B.suggested = null;

  // C: second easy session (months 1-3), then intervals
  let C;
  const iv = (title, intensity, short, minutes, body) => ({ slot: "C", title, intensity, short, minutes,
    lines: ["10 min warm-up", body, "5 min cool-down"] });
  if (phase === 1) {
    const d = r(w <= 4 ? 30 : w <= 8 ? 35 : 40);
    C = { slot: "C", title: "Second easy session", minutes: d, intensity: "easy", short: `${d} min easy`,
      lines: [`${d} min easy: incline walk or elliptical`] };
  } else if (phase === 2) {
    const n = r(6);
    C = iv("Gentle intervals", "brisk", `${n}×1' brisk`, 15 + 3 * n, `${n} × (1 min brisk + 2 min easy)`);
  } else if (phase === 3 || w === 40 || w >= 49) {
    const n = r(4);
    C = iv(phase === 3 || w === 40 ? "Hard intervals" : "4 × 4 intervals", "hard", `${n}×4' hard`, 15 + 7 * n,
      `${n} × (4 min hard + 3 min easy)`);
  } else if (w <= 44) {                                           // weeks 41-44
    const n = r(Math.min(8, 6 + (w - 41)));
    C = iv("Hill repeats", "hard", `${n} hills`, 15 + 4 * n, `${n} × (90 s hard uphill + 2 min 30 s easy walk/jog back down)`);
  } else {                                                        // weeks 45-48
    const n = r([10, 12, 14, 15][w - 45]);
    C = iv("30/30 intervals", "hard", `${n}×30/30`, 15 + n, `${n} × (30 s hard + 30 s easy)`);
  }
  C.modalities = C_OPTS; C.suggested = null;

  return { week: cal, phase, phaseName: PHASES[phase].name, recovery, sessions: [A, B, C] };
}
const OPTIONAL_WALK = { slot: "OPT", title: "Optional easy walk", minutes: "20–30", intensity: "easy",
  modalities: ["Park", "Treadmill"], suggested: null,
  lines: ["20–30 min easy walk. An optional add-on, never required."] };

/* ================= dates (strings YYYY-MM-DD, no time zones involved) ================= */
const parseIso = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const todayIso = () => iso(new Date());
const plusDays = (s, n) => { const d = parseIso(s); d.setDate(d.getDate() + n); return iso(d); };
const daysBetween = (a, b) => {
  const [ya, ma, da] = a.split("-").map(Number), [yb, mb, dd] = b.split("-").map(Number);
  return Math.round((Date.UTC(yb, mb - 1, dd) - Date.UTC(ya, ma - 1, da)) / 864e5);
};
const fmtDay = (s) => parseIso(s).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
const fmtShort = (s) => parseIso(s).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/* ================= state ================= */
let S = { ...DEFAULTS };        // settings
let who = null;                 // "caro" | "jakob": whose space is shown
let readings = [];              // [{log_date, rhr}] sorted
let sessions = {};              // "week|slot" -> row
let habitsToday = new Set();
let viewWeek = null;            // calendar week being shown

// Weeks run Monday to Sunday. Week 1 is the Mon-Sun week that CONTAINS the start date (it may be a short week).
const anchor = () => plusDays(S.start_date, -((parseIso(S.start_date).getDay() + 6) % 7));
const calWeekOf = (s) => Math.floor(daysBetween(anchor(), s) / 7) + 1;              // <= 0 before week 1
const planWeekFor = (k) => k - (S.repeat_weeks || []).filter((m) => m < k).length;  // repeated weeks do not advance the plan
const weekStartIso = (k) => plusDays(anchor(), 7 * (k - 1));

/* ================= RHR maths ================= */
const readingMap = () => { const m = new Map(); readings.forEach((r) => m.set(r.log_date, r.rhr)); return m; };
function windowAvg(map, endIso, days, minCount) {          // average of the readings in the `days` ending at endIso
  let sum = 0, n = 0;
  for (let i = 0; i < days; i++) { const v = map.get(plusDays(endIso, -i)); if (v !== undefined) { sum += v; n++; } }
  return n >= minCount ? { avg: sum / n, n } : null;
}

/* ================= styles ================= */
const css = document.createElement("style");
css.textContent = `
  #tab-cardio input[type=date] { width:100%; padding:9px; border:1px solid var(--line); border-radius:8px; background:var(--field); color:var(--ink); }
  .c-alert { border-left: 4px solid #d9a441; }
  .c-alert.bad { border-left-color: #d9534f; }
  .c-safety { border-left: 4px solid #d9534f; font-size:.88rem; }
  .c-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px; }
  .c-head .mid { text-align:center; flex:1; }
  .c-days { display:grid; grid-template-columns:repeat(7,1fr); gap:4px; margin:8px 0 2px; }
  .c-day { border:1px solid var(--line); border-radius:8px; padding:4px 0; text-align:center; font-size:.72rem; line-height:1.25; }
  .c-day.pre { opacity:.4; }
  .c-day.today { border-color: var(--accent); font-weight:700; }
  .c-day b { display:block; font-size:.8rem; color: var(--accent); min-height: 1.1em; }
  .c-sess { margin-bottom:10px; }
  .c-sess.done { opacity:.75; }
  .c-sesshead { display:flex; gap:10px; align-items:flex-start; }
  .c-sesshead input[type=checkbox] { width:22px; height:22px; margin-top:2px; flex:0 0 auto; }
  .c-lines { margin:6px 0 4px 32px; padding-left:16px; }
  .c-lines li { margin-bottom:2px; }
  .c-meta { margin-left:32px; }
  .c-form { margin:8px 0 0 32px; display:grid; grid-template-columns:1fr 1fr; gap:8px; }
  .c-form .full { grid-column:1 / -1; }
  .c-form label { font-size:.78rem; color:var(--muted); display:block; margin-bottom:2px; }
  details > summary { cursor:pointer; color:var(--muted); font-size:.9rem; margin-top:6px; }
  .c-badge { display:inline-block; font-size:.75rem; padding:2px 8px; border-radius:999px; background:var(--accent); color:#fff; margin-left:6px; }
  .c-badge.rest { background:#6b7fd6; }
  .c-list { font-size:.88rem; }
  .c-list div { display:flex; justify-content:space-between; padding:3px 0; border-bottom:1px solid var(--line); }
  .c-settings { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
  .c-settings label { font-size:.78rem; color:var(--muted); display:block; margin-bottom:2px; }
  .c-table { width:100%; border-collapse:collapse; font-size:.78rem; }
  .c-table th, .c-table td { padding:3px 4px; border-bottom:1px solid var(--line); text-align:left; white-space:nowrap; }
  .c-table tr.rec td { color: var(--muted); font-style: italic; }
  .c-table tr.cur td { background: color-mix(in srgb, var(--accent) 18%, transparent); }
  svg.c-chart { width:100%; height:auto; display:block; }
  .c-chart .grid { stroke: var(--line); stroke-width:1; }
  .c-chart .txt { fill: var(--muted); font-size:11.5px; }
  .c-chart .tgt { stroke: var(--accent); stroke-width:1.5; stroke-dasharray:5 4; }
  .c-chart .base { stroke: var(--muted); stroke-width:1; stroke-dasharray:2 4; }
  .c-chart .avg { stroke: var(--accent); stroke-width:2.5; fill:none; stroke-linejoin:round; }
  .c-chart .dot { fill: var(--muted); opacity:.6; }
  .c-chart .cp { fill: var(--accent); opacity:.25; stroke: var(--accent); stroke-width:1; }
  .c-chart .now { stroke: var(--ink); stroke-width:1; opacity:.4; }
  .c-legend { display:flex; gap:12px; flex-wrap:wrap; font-size:.78rem; color:var(--muted); margin-top:6px; }
`;
document.head.appendChild(css);

/* ================= rendering ================= */
const intensityLabel = { easy: "Easy", jog: "Run-walk / jog", brisk: "Brisk intervals", hard: "Hard" };
function hrGuidance(s) {
  const easy = `at or below ${S.easy_hr_ceiling} bpm`;
  if (s.intensity === "easy") return `Keep your heart rate ${easy} and stay able to speak in full sentences. If you go over, slow down or walk. Never push through.`;
  if (s.intensity === "jog")  return `Slow, comfortable jog. Walk whenever your heart rate nears ${RUN_HR_LIMIT} bpm. Never push through.`;
  if (s.intensity === "brisk") return `Brisk = clearly faster than easy but still controlled. Easy parts ${easy}.`;
  return `Hard = breathing heavily but controlled, about ${S.hard_lo}–${S.hard_hi} bpm. Easy parts ${easy}.`;
}

function sessionCard(s, k) {
  const row = sessions[`${k}|${s.slot}`] || {};
  const done = !!row.done;
  const optOnly = s.slot === "OPT";
  const logged = done && (row.duration_min || row.modality || row.max_hr || row.rpe || row.notes)
    ? `<div class="muted c-meta">Logged${row.done_date ? " " + fmtShort(row.done_date) : ""}${row.duration_min ? " · " + row.duration_min + " min" : ""}${row.modality ? " · " + esc(row.modality) : ""}${row.max_hr ? " · max HR " + row.max_hr : ""}${row.rpe ? " · effort " + row.rpe + "/10" : ""}${row.notes ? " · " + esc(row.notes) : ""}</div>` : "";
  const mods = s.modalities.map((m) => `<option ${row.modality === m ? "selected" : ""}>${esc(m)}</option>`).join("");
  return `<div class="card c-sess ${done ? "done" : ""}" data-slot="${s.slot}">
    <div class="c-sesshead">
      <input type="checkbox" class="c-done" ${done ? "checked" : ""} aria-label="Done">
      <div><b>${optOnly ? "+" : s.slot} · ${esc(s.title)}</b>
        <div class="muted">${s.minutes} min · ${intensityLabel[s.intensity]}</div></div>
    </div>
    <ul class="c-lines">${s.lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>
    <div class="muted c-meta">${s.suggested ? `This week: <b>${esc(s.suggested)}</b> (or ${s.modalities.filter((m) => m !== s.suggested).map(esc).join(" / ")})` : `Options: ${s.modalities.map(esc).join(" / ")}`}</div>
    <div class="muted c-meta" style="margin-top:4px">${esc(hrGuidance(s))}</div>
    ${logged}
    <details class="c-meta"><summary>Log details</summary>
      <div class="c-form">
        <div><label>Date</label><input type="date" name="date" value="${esc(row.done_date || todayIso())}"></div>
        <div><label>Duration (min)</label><input type="number" name="dur" min="1" value="${row.duration_min ?? (typeof s.minutes === "number" ? s.minutes : "")}"></div>
        <div><label>Modality</label><select name="mod"><option value="">—</option>${mods}<option ${row.modality && !s.modalities.includes(row.modality) ? "selected" : ""}>Other</option></select></div>
        <div><label>Max HR (bpm)</label><input type="number" name="hr" min="60" max="230" value="${row.max_hr ?? ""}"></div>
        <div><label>Effort (1–10)</label><input type="number" name="rpe" min="1" max="10" value="${row.rpe ?? ""}"></div>
        <div></div>
        <div class="full"><label>Notes</label><input type="text" name="notes" value="${esc(row.notes || "")}"></div>
        <div class="full"><button class="btn small" data-save="${s.slot}" type="button">Save as completed</button></div>
      </div>
    </details>
  </div>`;
}

function analysis() {
  const today = todayIso(), m = readingMap(), out = {};
  out.a7 = windowAvg(m, today, 7, RULES.minReadings);
  out.a28 = windowAvg(m, plusDays(today, -7), 28, 7);                   // the 4 weeks before the current 7-day window
  out.rise = out.a7 && out.a28 && out.a7.avg - out.a28.avg >= RULES.riseBpm;
  // reference for "improvement": average of the first 14 days logged, else the baseline setting
  const first = readings.length ? readings[0].log_date : null;
  let ref = S.baseline_rhr;
  if (first) { const e = windowAvg(m, plusDays(first, 13), 14, RULES.minReadings); if (e) ref = e.avg; }
  out.ref = ref;
  out.noImprove = calWeekOf(today) >= RULES.noImproveWeek && out.a7 && out.a7.avg > ref - RULES.improveBpm;
  return out;
}

function chartSvg() {
  const W = 520, H = 280, L = 32, R = 10, T = 22, B = 26, span = PLAN_WEEKS * 7;
  const X = (d) => L + (clamp(daysBetween(S.start_date, d), 0, span) / span) * (W - L - R);
  const vals = readings.map((r) => r.rhr);
  const yMin = Math.floor(Math.min(S.target_rhr - 3, ...vals) / 2) * 2, yMax = Math.ceil(Math.max(S.baseline_rhr + 3, ...vals) / 2) * 2;
  const Y = (v) => T + ((yMax - v) / (yMax - yMin)) * (H - T - B);
  let g = "";
  for (let v = yMin; v <= yMax; v += 2) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="txt" x="${L - 5}" y="${Y(v) + 3}" text-anchor="end">${v}</text>`;
  g += `<text class="txt" x="${L}" y="${H - 8}">Start</text>`;
  checkpoints().forEach((c) => {
    const x = L + (c.week * 7 / span) * (W - L - R);
    g += `<text class="txt" x="${x}" y="${H - 8}" text-anchor="middle">${c.label}</text>`;
    const y1 = Y(c.hi), y2 = Y(c.lo), h = Math.max(6, y2 - y1);
    g += `<rect class="cp" x="${x - 6}" y="${y1 - (h - (y2 - y1)) / 2}" width="12" height="${h}" rx="3"/>`;
  });
  g += `<line class="base" x1="${L}" x2="${W - R}" y1="${Y(S.baseline_rhr)}" y2="${Y(S.baseline_rhr)}"/><text class="txt" x="${W - R}" y="${Y(S.baseline_rhr) - 3}" text-anchor="end">start ${S.baseline_rhr}</text>`;
  g += `<line class="tgt" x1="${L}" x2="${W - R}" y1="${Y(S.target_rhr)}" y2="${Y(S.target_rhr)}"/><text class="txt" x="${W - R}" y="${Y(S.target_rhr) - 3}" text-anchor="end">target ${S.target_rhr}</text>`;
  const today = todayIso(), inRange = (d) => { const n = daysBetween(S.start_date, d); return n >= 0 && n <= span; };
  if (inRange(today)) g += `<line class="now" x1="${X(today)}" x2="${X(today)}" y1="${T}" y2="${H - B}"/>`;
  readings.filter((r) => inRange(r.log_date)).forEach((r) => { g += `<circle class="dot" cx="${X(r.log_date)}" cy="${Y(r.rhr)}" r="2.6"/>`; });
  // 7-day rolling average (needs >= 3 readings in the window)
  const m = readingMap(), pts = [];
  if (readings.length) {
    const from = readings[0].log_date > S.start_date ? readings[0].log_date : S.start_date;
    const last = readings[readings.length - 1].log_date;
    for (let d = from; d <= last; d = plusDays(d, 1)) {
      if (!inRange(d)) continue;
      const a = windowAvg(m, d, 7, RULES.minReadings);
      if (a) pts.push(`${X(d).toFixed(1)},${Y(a.avg).toFixed(1)}`);
    }
  }
  if (pts.length > 1) g += `<polyline class="avg" points="${pts.join(" ")}"/>`;
  else if (pts.length === 1) { const [x, y] = pts[0].split(","); g += `<circle cx="${x}" cy="${y}" r="4" style="fill:var(--accent)"/>`; }
  return `<svg class="c-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Resting heart rate, 7-day average against target">${g}</svg>
    <div class="c-legend"><span>● daily reading</span><span style="color:var(--accent)">━ 7-day average</span><span>┄ target ${S.target_rhr}</span><span>▮ expected range at M3 / M6 / M9 / M12</span></div>`;
}

function paint() {
  const el = document.getElementById("tab-cardio");
  const today = todayIso(), todayK = calWeekOf(today), an = analysis();
  const k = viewWeek, pw = planWeekFor(k), ws = weekStartIso(k), we = plusDays(ws, 6);
  const before = today < S.start_date;              // the start date is still in the future
  const isCurrent = todayK >= 1 && k === todayK;
  const partial = anchor() !== S.start_date;        // week 1 is a short week
  const repeated = (S.repeat_weeks || []).includes(k - 1);

  /* alerts */
  let alerts = "";
  const pwToday = planWeekFor(todayK), prevK = todayK - 1;
  if (prevK >= 1 && !(prevK === 1 && partial) && !(S.repeat_weeks || []).includes(prevK)) {
    const ppw = planWeekFor(prevK);
    if (ppw >= 1 && ppw <= PLAN_WEEKS) {
      const done = ["A", "B", "C"].filter((s) => (sessions[`${prevK}|${s}`] || {}).done).length;
      if (done <= 1) alerts += `<div class="card c-alert"><b>Missed ${3 - done} of 3 sessions in week ${ppw}.</b><div class="muted">Consider repeating week ${ppw} instead of moving on.</div>
        <p style="margin:8px 0 0"><button class="btn small" data-repeat="${prevK}">Repeat week ${ppw}</button></p></div>`;
    }
  }
  if (an.rise) alerts += `<div class="card c-alert bad"><b>Your 7-day average (${an.a7.avg.toFixed(1)}) is ${(an.a7.avg - an.a28.avg).toFixed(1)} bpm above your 4-week average (${an.a28.avg.toFixed(1)}).</b>
    <div class="muted">Take it easy. Check your sleep, alcohol, illness and stress. Consider resting before the next hard session.</div></div>`;
  if (an.noImprove) alerts += `<div class="card c-alert"><b>No clear RHR improvement yet (week ${todayK}).</b>
    <div class="muted">Your latest 7-day average is ${an.a7.avg.toFixed(1)} against ${an.ref.toFixed(1)} at the start. Check: sleep (7–9 h, consistent), stress, alcohol, caffeine. Add more easy volume rather than more hard sessions.</div></div>`;

  /* week view */
  let weekBody;
  if (pw < 1) {
    weekBody = `<div class="card muted">Your plan starts on <b>${fmtDay(S.start_date)}</b>. Week 1 is ready when you are.</div>`;
  } else if (pw > PLAN_WEEKS) {
    weekBody = `<div class="card"><b>🎉 Plan complete.</b><div class="muted">You have finished all ${PLAN_WEEKS} weeks. Keep repeating the Phase 4 weeks to maintain your fitness.</div></div>`;
  } else {
    const wk = genWeek(pw, S.profile);
    const doneCount = wk.sessions.filter((s) => (sessions[`${k}|${s.slot}`] || {}).done).length;
    const total = wk.sessions.reduce((a, s) => a + s.minutes, 0);
    const chips = Array.from({ length: 7 }, (_, i) => {
      const d = plusDays(ws, i);
      const marks = ["A", "B", "C", "OPT"].filter((s) => { const r = sessions[`${k}|${s}`]; return r && r.done && r.done_date === d; }).map((s) => s === "OPT" ? "+" : s).join("");
      return `<div class="c-day ${d === today ? "today" : ""} ${d < S.start_date ? "pre" : ""}">${parseIso(d).toLocaleDateString("en-GB", { weekday: "short" })}<br>${parseIso(d).getDate()}<b>${marks}</b></div>`;
    }).join("");
    weekBody = `<div class="card">
        <b>${doneCount} of 3 sessions done</b> <span class="muted">· about ${total} min this week</span>
        ${wk.recovery ? `<span class="c-badge rest">Recovery week</span>` : ""}
        <div class="muted" style="margin-top:4px">Do A, B and C in any order, on any days. Ideally leave a rest day between sessions.${wk.recovery ? " Recovery week: about 70% of the usual volume." : ""}</div>
        <div class="c-days">${chips}</div>
        ${k === 1 && partial ? `<div class="muted" style="margin-top:6px">Your plan starts on ${fmtDay(S.start_date)}, so this first week is short. Do what fits before Sunday.</div>` : ""}</div>
      ${wk.sessions.map((s) => sessionCard(s, k)).join("")}
      ${sessionCard(OPTIONAL_WALK, k)}`;
  }
  const phase = pw >= 1 && pw <= PLAN_WEEKS ? genWeek(pw, S.profile) : null;

  /* RHR */
  const recent = readings.slice(-12).reverse();
  const a7 = an.a7;
  const rhrBody = `
    <form id="rhrForm" class="row" style="margin-bottom:8px">
      <input type="date" id="rhrDate" value="${today}" max="${today}" required>
      <input type="number" id="rhrVal" inputmode="numeric" min="30" max="160" placeholder="bpm" required style="max-width:90px">
      <button class="btn fixed" type="submit">Save</button>
    </form>
    <div class="muted" style="margin-bottom:8px">Copy the morning value from your Fitbit app. Missed a day? Pick that date and enter it. Saving the same date again replaces it.</div>
    <div style="margin-bottom:8px">${a7
      ? `<b>7-day average: ${a7.avg.toFixed(1)} bpm</b> <span class="muted">(${a7.n} readings)</span> · ${a7.avg <= S.target_rhr ? "🎯 at or below target" : (a7.avg - S.target_rhr).toFixed(1) + " above target " + S.target_rhr}`
      : `<span class="muted">Need at least ${RULES.minReadings} readings in the last 7 days to show an average.</span>`}</div>
    ${chartSvg()}
    <div class="muted" style="margin-top:6px">Expected (targets, not guarantees): about ${(() => { const c = checkpoints(), f = (x) => x.lo === x.hi ? x.lo : x.lo + "–" + x.hi; return `${f(c[0])} at month 3, ${f(c[1])} at month 6, ${f(c[2])} at months 9–12`; })()}.</div>
    ${recent.length ? `<details><summary>Recent readings</summary><div class="c-list">${recent.map((r) => `<div><span>${fmtDay(r.log_date)}</span><span>${r.rhr} bpm <button class="btn ghost small" data-rdel="${r.log_date}" aria-label="Delete">✕</button></span></div>`).join("")}</div></details>` : ""}`;

  /* settings + help + overview */
  const sf = (label, name, val, type = "number") => `<div><label>${label}</label><input type="${type}" name="${name}" value="${esc(val)}" required></div>`;
  const overview = Array.from({ length: PLAN_WEEKS }, (_, i) => genWeek(i + 1, S.profile)).map((w) =>
    `<tr class="${w.recovery ? "rec" : ""} ${w.week === pwToday ? "cur" : ""}"><td>${w.week}</td><td>${w.sessions[0].short}</td><td>${w.sessions[1].short}</td><td>${w.sessions[2].short}</td><td>${w.recovery ? "recovery" : PHASES[w.phase].name}</td></tr>`).join("");

  el.innerHTML = `
    <h2 style="margin-top:0">${who === "jakob" ? "Jakob" : "Caro"}'s cardio plan</h2>
    <div class="card c-safety"><b>⚠️ Safety</b><br>
      Stop and seek medical advice for chest pain, dizziness, fainting, or an irregular heartbeat.
      Consult a doctor before starting if there is any heart condition, or medication that affects heart rate.
      This plan is general guidance, not medical advice.</div>

    ${alerts}
    ${before ? `<div class="card c-alert"><b>Your plan starts on ${fmtDay(S.start_date)}</b> <span class="muted">(in ${daysBetween(today, S.start_date)} days).</span> You can already look around, log readings and change your settings.</div>` : ""}

    <div class="c-head">
      <button class="btn ghost small" data-wk="-1" ${k <= 1 ? "disabled" : ""}>◀</button>
      <div class="mid"><b>${pw >= 1 && pw <= PLAN_WEEKS ? `Week ${pw} of ${PLAN_WEEKS}` : pw < 1 ? "Before the start" : "Finished"}</b>${phase ? ` <span class="muted">· Phase ${phase.phase}: ${phase.phaseName}</span>` : ""}
        <div class="muted">${fmtShort(ws)} – ${fmtShort(we)}${isCurrent ? " · this week" : ""}${repeated ? ` · repeat <button class="btn ghost small" data-unrepeat="${k - 1}">Undo repeat</button>` : ""}</div></div>
      <button class="btn ghost small" data-wk="1" ${k >= 70 ? "disabled" : ""}>▶</button>
    </div>
    ${!isCurrent ? `<p style="text-align:center;margin:0 0 8px"><button class="btn ghost small" data-wk="cur">Back to this week</button></p>` : ""}
    ${phase ? `<div class="muted" style="margin:0 0 8px">${esc(PHASES[phase.phase].blurb)}</div>` : ""}
    ${weekBody}

    <h2>Morning resting heart rate</h2>
    <div class="card">${rhrBody}</div>

    <h2>Today's habits</h2>
    <div class="card">
      ${HABITS.map(([key, label]) => `<label class="item" style="cursor:pointer"><input type="checkbox" data-habit="${key}" ${habitsToday.has(key) ? "checked" : ""}><span>${label}</span></label>`).join("")}
      <div class="muted" style="margin-top:6px">A healthy body weight and treated sleep problems also help.</div>
    </div>

    <details class="card"><summary style="margin-top:0">Your numbers and settings</summary>
      <form id="cSettings" class="c-settings" style="margin-top:8px">
        ${sf("Start date", "start_date", S.start_date, "date")}${sf("Age", "age", S.age)}
        ${sf("Starting RHR", "baseline_rhr", S.baseline_rhr)}${sf("Target RHR", "target_rhr", S.target_rhr)}
        ${sf("Estimated max HR", "est_max_hr", S.est_max_hr)}${sf("Easy HR ceiling", "easy_hr_ceiling", S.easy_hr_ceiling)}
        ${sf("Hard zone from", "hard_lo", S.hard_lo)}${sf("Hard zone to", "hard_hi", S.hard_hi)}
        <div style="grid-column:1/-1"><label>Build-up speed</label><select name="profile"><option value="standard" ${S.profile !== "fast" ? "selected" : ""}>Standard (gradual)</option><option value="fast" ${S.profile === "fast" ? "selected" : ""}>Faster (for a fitter start)</option></select></div>
        <div style="grid-column:1/-1"><button class="btn small" type="submit">Save settings</button></div>
      </form>
      <div class="muted" style="margin-top:6px">Easy ceiling ${S.easy_hr_ceiling} is about 70% of a working max of ${S.est_max_hr}. Always pair it with the talk test.</div>
    </details>

    <details class="card"><summary style="margin-top:0">How this plan works</summary>
      <ol class="muted" style="padding-left:18px">
        <li>About 80% of your training time is easy (conversational pace). Hard work is one interval session a week, and only from month 4.</li>
        <li>Progress is gradual: duration first, then intensity.</li>
        <li>Every 4th week is a recovery week (about 70% of the volume).</li>
        <li>If you go over your easy HR ceiling, slow down or walk. Never push through.</li>
        <li>Progress is judged by the 7-day average of your morning RHR, never a single reading.</li>
      </ol>
      <b>Measuring your RHR</b>
      <ul class="muted" style="padding-left:18px">
        <li>Measure first thing in the morning, before getting out of bed, with the same device every time.</li>
        <li>Use the 7-day average. Single readings are noisy: illness, alcohol, poor sleep, stress and late caffeine can each add 3–8 bpm.</li>
        <li>Missing days is normal. The average needs at least ${RULES.minReadings} readings in its 7-day window.</li>
      </ul>
      <b>Alerts</b>
      <ul class="muted" style="padding-left:18px">
        <li>Fewer than 2 of 3 sessions done in a week: you'll be offered to repeat the week.</li>
        <li>7-day average ${RULES.riseBpm}+ bpm above your 4-week average: rest and check sleep, alcohol, illness and stress.</li>
        <li>No improvement of at least ${RULES.improveBpm} bpm by week ${RULES.noImproveWeek}: check sleep, stress, alcohol and caffeine, and add easy volume.</li>
      </ul>
    </details>

    <details class="card"><summary style="margin-top:0">All 52 weeks at a glance</summary>
      <div style="overflow-x:auto;margin-top:8px"><table class="c-table">
        <tr><th>Wk</th><th>A (easy)</th><th>B (jog)</th><th>C</th><th></th></tr>${overview}</table></div>
    </details>`;
}

/* ================= data ================= */
async function loadAll() {
  const today = todayIso();
  const [sRows, rr, ss, hh] = await Promise.all([
    check(db.from("cardio_settings").select("*").eq("space", who)),
    check(db.from("rhr_log").select("log_date,rhr").eq("space", who).order("log_date")),
    check(db.from("cardio_sessions").select("*").eq("space", who)),
    check(db.from("cardio_habits").select("log_date,habit").eq("space", who).eq("log_date", today)),
  ]);
  S = { ...DEFAULTS, ...(sRows[0] || {}) };
  if (!S.profile) S.profile = DEFAULTS.profile;
  S.repeat_weeks = S.repeat_weeks || [];
  readings = rr;
  sessions = {}; ss.forEach((r) => { sessions[`${r.week}|${r.slot}`] = r; });
  habitsToday = new Set(hh.map((h) => h.habit));
}
async function saveSettings(patch) {
  S = { ...S, ...patch };
  await check(db.from("cardio_settings").upsert({ space: who, start_date: S.start_date, baseline_rhr: S.baseline_rhr, target_rhr: S.target_rhr,
    age: S.age, est_max_hr: S.est_max_hr, easy_hr_ceiling: S.easy_hr_ceiling, hard_lo: S.hard_lo, hard_hi: S.hard_hi, profile: S.profile, repeat_weeks: S.repeat_weeks },
    { onConflict: "space" }));
}
async function saveSession(k, slot, f) {
  const prev = sessions[`${k}|${slot}`] || {};
  const row = { space: who, week: k, slot, plan_week: planWeekFor(k), done: !!prev.done, done_date: prev.done_date || null,
    duration_min: prev.duration_min ?? null, modality: prev.modality ?? null, max_hr: prev.max_hr ?? null, rpe: prev.rpe ?? null, notes: prev.notes ?? null, ...f };
  await check(db.from("cardio_sessions").upsert(row, { onConflict: "space,week,slot" }));
  sessions[`${k}|${slot}`] = row;
}

/* ================= events (delegated, attached once) ================= */
const el = document.getElementById("tab-cardio");
const intOrNull = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : null; };

el.addEventListener("click", async (ev) => {
  const b = ev.target.closest("button");
  if (!b) return;
  try {
    if (b.dataset.wk) {
      viewWeek = b.dataset.wk === "cur" ? Math.max(1, calWeekOf(todayIso())) : clamp(viewWeek + Number(b.dataset.wk), 1, 70);
    } else if (b.dataset.repeat) {
      S.repeat_weeks = [...new Set([...(S.repeat_weeks || []), Number(b.dataset.repeat)])].sort((x, y) => x - y);
      await saveSettings({});
    } else if (b.dataset.unrepeat) {
      S.repeat_weeks = (S.repeat_weeks || []).filter((m) => m !== Number(b.dataset.unrepeat));
      await saveSettings({});
    } else if (b.dataset.save) {
      const card = b.closest(".c-sess"), q = (n) => card.querySelector(`[name=${n}]`).value;
      await saveSession(viewWeek, b.dataset.save, { done: true, done_date: q("date") || todayIso(), duration_min: intOrNull(q("dur")),
        modality: q("mod") || null, max_hr: intOrNull(q("hr")), rpe: intOrNull(q("rpe")), notes: q("notes").trim() || null });
    } else if (b.dataset.rdel) {
      await check(db.from("rhr_log").delete().eq("log_date", b.dataset.rdel));
      readings = readings.filter((r) => r.log_date !== b.dataset.rdel);
    } else return;
    paint();
  } catch (e) {}
});

el.addEventListener("change", async (ev) => {
  const t = ev.target;
  try {
    if (t.matches(".c-done")) {
      const slot = t.closest(".c-sess").dataset.slot, prev = sessions[`${viewWeek}|${slot}`] || {};
      await saveSession(viewWeek, slot, { done: t.checked, done_date: t.checked ? (prev.done_date || todayIso()) : prev.done_date || null });
    } else if (t.matches("[data-habit]")) {
      const habit = t.dataset.habit, day = todayIso();
      if (t.checked) { await check(db.from("cardio_habits").upsert({ space: who, log_date: day, habit }, { onConflict: "space,log_date,habit" })); habitsToday.add(habit); }
      else { await check(db.from("cardio_habits").delete().eq("log_date", day).eq("habit", habit)); habitsToday.delete(habit); }
      return;
    } else return;
    paint();
  } catch (e) {}
});

el.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  try {
    if (f.id === "rhrForm") {
      const date = document.getElementById("rhrDate").value, val = intOrNull(document.getElementById("rhrVal").value);
      if (!date || val === null) return;
      await check(db.from("rhr_log").upsert({ space: who, log_date: date, rhr: val }, { onConflict: "space,log_date" }));
      readings = readings.filter((r) => r.log_date !== date).concat([{ log_date: date, rhr: val }]).sort((a, b) => a.log_date < b.log_date ? -1 : 1);
      paint();
    } else if (f.id === "cSettings") {
      const g = (n) => f.querySelector(`[name=${n}]`).value, n = (k) => intOrNull(g(k));
      await saveSettings({ start_date: g("start_date"), age: n("age"), baseline_rhr: n("baseline_rhr"), target_rhr: n("target_rhr"),
        est_max_hr: n("est_max_hr"), easy_hr_ceiling: n("easy_hr_ceiling"), hard_lo: n("hard_lo"), hard_hi: n("hard_hi"), profile: g("profile") === "fast" ? "fast" : "standard" });
      viewWeek = Math.max(1, calWeekOf(todayIso()));
      paint();
    }
  } catch (e) {}
});

/* ================= entry point used by index.html ================= */
window.renderCardio = async function (spaceArg) {
  const next = spaceArg === "jakob" ? "jakob" : "caro";
  if (next !== who) { who = next; viewWeek = null; DEFAULTS = DEFAULTS_BY_SPACE[who]; S = { ...DEFAULTS }; readings = []; sessions = {}; habitsToday = new Set(); }
  const mine = who;
  try {
    await loadAll();
  } catch (e) {
    showErr("");
    el.innerHTML = `<div class="card"><b>The cardio tables aren't set up yet.</b><div class="muted">Run <code>upgrade4.sql</code> in the Supabase SQL Editor, then reload this page.</div></div>`;
    return;
  }
  if (mine !== who) return;                       // the person switched space while loading
  if (viewWeek === null) viewWeek = Math.max(1, calWeekOf(todayIso()));
  paint();
};
window.__cardio = { genWeek, fastEquivalent, PLAN_WEEKS };      // exposed for testing
})();
