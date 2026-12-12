import * as P from "./plan.js";
import * as S from "./store.js";
import * as Sync from "./sync.js";
import { weightChart } from "./charts.js";

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pretty = (s) => String(s).replace(/_/g, " ").replace(/\b(\d+)pct\b/g, "$1%");
const range = (a) => (Array.isArray(a) ? (a[0] === a[1] ? `${a[0]}` : `${a[0]}–${a[1]}`) : a);
const fmtDay = (s, opts = { weekday: "short", day: "numeric", month: "short" }) =>
  new Date(P.toUTC(s)).toLocaleDateString("en-IN", { ...opts, timeZone: "UTC" });

const app = { plan: null, index: null, menuCache: {}, date: P.todayStr(), view: "today", current: null };

// Fields rendered inside their own cards rather than the generic "Daily log" card.
const HANDLED_ELSEWHERE = new Set(["date", "workout_completed", "run_distance_km", "skin_am_done", "skin_pm_done"]);
const FIELD_LABELS = {
  morning_weight_kg: "Morning weight (kg)", steps: "Steps", water_liters: "Water (L)",
  sleep_hours: "Sleep (h)", mess_adherence: "Followed the mess guide", stress_eating_episode: "Stress-eating episode",
  outside_food: "Ate outside food",
};

// ---------------------------------------------------------------- data loading
async function fetchJSON(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.json();
}

/** Menu index = files in data/menus/index.json + menus imported locally in Settings (local wins). */
function menuIndex() {
  const local = Object.values(S.getState().menu_overrides || {}).map((m) => ({
    id: m.menu_id, label: `${m.label} (local)`, valid_from: m.valid_from, valid_to: m.valid_to, local: true }));
  const ids = new Set(local.map((m) => m.id));
  return { menus: [...app.index.menus.filter((m) => !ids.has(m.id)), ...local] };
}
async function loadMenu(entry) {
  if (!entry) return null;
  if (entry.local) return S.getState().menu_overrides[entry.id];
  if (!app.menuCache[entry.id]) app.menuCache[entry.id] = await fetchJSON(`data/menus/${entry.file}`);
  return app.menuCache[entry.id];
}

export function validateMenu(plan, m) {
  const errs = [];
  if (!m || typeof m !== "object") return ["Not a JSON object"];
  for (const k of ["menu_id", "label", "valid_from", "valid_to", "days"]) if (!(k in m)) errs.push(`Missing "${k}"`);
  if (m.valid_from && !/^\d{4}-\d{2}-\d{2}$/.test(m.valid_from)) errs.push("valid_from must be YYYY-MM-DD");
  if (m.valid_to && !/^\d{4}-\d{2}-\d{2}$/.test(m.valid_to)) errs.push("valid_to must be YYYY-MM-DD");
  const slots = plan.nutrition_config.daily_meal_slots.map((s) => s.id);
  for (const d of P.DAYS) {
    if (!m.days || !m.days[d]) { errs.push(`Missing day "${d}"`); continue; }
    for (const s of slots) if (!m.days[d][s]) errs.push(`${d}: missing meal slot "${s}"`);
  }
  return errs;
}

// ---------------------------------------------------------------- helpers
function lastGymSets(exName, before) {
  const dates = Object.keys(S.getState().logs).filter((d) => d < before).sort().reverse();
  for (const d of dates) {
    const sets = S.getState().logs[d].gym?.[exName];
    if (sets && sets.some((s) => s && (s.kg !== "" || s.reps !== ""))) return { date: d, sets };
  }
  return null;
}

function toast(msg, isErr) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = isErr ? "toast err" : "toast";
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), 3500);
}

function afterEdit() {
  Sync.scheduleAutoSync((err) => {
    if (err) toast(`Sync failed: ${err.message}`, true);
    renderSyncBadge();
  });
}

function renderSyncBadge() {
  const b = $("#sync-badge");
  const s = S.getSettings();
  if (!Sync.syncReady()) { b.textContent = "Local only"; b.title = "Data is saved in this browser. Set up sync in Settings."; return; }
  b.textContent = s.lastSync ? `Synced ${new Date(s.lastSync).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "Not synced yet";
}

// ---------------------------------------------------------------- visuals
/** SVG progress ring. v in 0..1 */
function ring(v, cls, size = 120, stroke = 12) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r, off = c * (1 - Math.min(Math.max(v || 0, 0), 1));
  return `<svg class="ring ${cls}" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">
    <circle class="ring-bg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${stroke}"/>
    <circle class="ring-fg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${stroke}"
      stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${off.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
}

function minisHtml(log, meals) {
  const { plan } = app;
  const f = log?.fields || {};
  const tg = Object.fromEntries(plan.tracking_schema.daily_log_fields.filter((x) => x.target).map((x) => [x.field, x.target]));
  const total = meals.reduce((a, m) => a + m.items.length, 0);
  const checked = meals.reduce((a, m) => a + (log?.meals?.[m.id] || []).filter((t) => m.items.some((i) => i.text === t)).length, 0);
  // Estimated protein eaten: each slot's mid estimate x share of its items ticked.
  const protein = Math.round(meals.reduce((a, m) => {
    if (!m.items.length) return a;
    const done = (log?.meals?.[m.id] || []).filter((t) => m.items.some((i) => i.text === t)).length;
    return a + ((m.est_protein_g[0] + m.est_protein_g[1]) / 2) * (done / m.items.length);
  }, 0));
  const pTarget = Math.round(meals.reduce((a, m) => a + (m.items.length ? (m.est_protein_g[0] + m.est_protein_g[1]) / 2 : 0), 0));
  const items = [
    ["💧", "Water", Number(f.water_liters) || 0, tg.water_liters, "L", "m-water"],
    ["👟", "Steps", Number(f.steps) || 0, plan.nutrition_config.rules.steps_target, "", "m-steps"],
    ["😴", "Sleep", Number(f.sleep_hours) || 0, tg.sleep_hours, "h", "m-sleep"],
    ["💪", "Protein", protein, pTarget, "g", "m-protein"],
    ["🍽️", "Meals", checked, total, "", "m-meals"],
  ];
  return items.map(([ic, label, v, t, unit, cls]) => `
    <div class="mini ${cls} ${t && v >= t ? "hit" : ""}" title="${label}: ${v}${unit} of ${t}${unit}">
      <div class="mini-ring">${ring(t ? v / t : 0, "", 56, 7)}<span>${ic}</span></div>
      <b>${label === "Steps" && v >= 1000 ? (v / 1000).toFixed(1) + "k" : v}${unit}</b><em>${label}</em>
    </div>`).join("");
}

/** Consecutive days (ending today or yesterday) with score >= 75%. */
function streak(date) {
  let d = date, n = 0;
  const ok = (x) => (P.dayScore(app.plan, S.getLog(x)) ?? 0) >= 0.75;
  if (!ok(d)) d = P.addDays(d, -1);
  while (ok(d) && n < 400) { n++; d = P.addDays(d, -1); }
  return n;
}

app.prev = {};
function maybeCelebrate(date, score) {
  const before = app.prev[date];
  app.prev[date] = score;
  if (before === undefined || score == null || score < 1 || before >= 1) return;
  toast("🎉 Day complete! Every target hit.");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const box = document.createElement("div");
  box.className = "confetti";
  const colors = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#6a4ce2"];
  for (let i = 0; i < 60; i++) {
    const c = document.createElement("i");
    c.style.left = `${Math.random() * 100}%`;
    c.style.background = colors[i % colors.length];
    c.style.animationDelay = `${Math.random() * 0.4}s`;
    c.style.setProperty("--dx", `${(Math.random() - 0.5) * 200}px`);
    c.style.setProperty("--rot", `${Math.random() * 720}deg`);
    box.appendChild(c);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 2600);
}

// ---------------------------------------------------------------- TODAY
async function renderToday() {
  const { plan } = app;
  const date = app.date;
  const week = P.weekOf(plan, date);
  const phase = P.phaseFor(plan, week);
  const { entry, fallback } = P.menuFor(menuIndex(), date);
  const menu = await loadMenu(entry);
  const training = P.trainingFor(plan, date);
  const meals = P.mealsFor(plan, menu, date);
  const skin = P.skincareFor(plan, date);
  const per = P.periodicFor(plan, date);
  const log = S.getLog(date) || { fields: {}, meals: {}, skin: { pre: [], am: [], pm: [] }, gym: {}, warmup: [] };
  const f = log.fields || {};
  app.current = { date, training, meals, skin };

  const mealsTotal = meals.reduce((a, m) => a + m.items.length, 0);
  const score = P.dayScore(plan, S.getLog(date), mealsTotal);
  const alerts = [];
  if (week < 1) alerts.push(["info", `The plan starts on ${fmtDay(plan.meta.start_date)}. This is a preview.`]);
  if (week > plan.meta.total_weeks) alerts.push(["info", "The 22-week plan is complete. Time for the goal review."]);
  if (fallback && entry) alerts.push(["warning", `No mess menu for this month yet. Showing <b>${esc(entry.label)}</b>. Add the new month's menu (see Settings → Monthly menu).`]);
  if (phase.phase === "maintenance_reset") alerts.push(["info", `<b>Maintenance reset week</b>: eat ~${range(phase.target_intake_kcal)} kcal. ${esc(phase.purpose || "")}`]);
  if (per.milestone) alerts.push(["info", `<b>Milestone (week ${per.milestone.week})</b>: target ${per.milestone.target_weight_kg} kg · ${esc(per.milestone.check)}`]);
  if (per.bloodRepeat) alerts.push(["info", "<b>Repeat blood tests today</b> (see Plan → Blood tests)."]);
  if (skin.note) alerts.push(["info", esc(skin.note)]);

  const chk = (act, i, on, label, extra = "") =>
    `<label class="chk ${on ? "on" : ""}"><input type="checkbox" data-act="${act}" data-i="${i}" ${on ? "checked" : ""}><span>${label}</span>${extra}</label>`;

  // training card
  const gymRows = training.exercises.map((ex, ei) => {
    const last = lastGymSets(ex.exercise, date);
    const sets = log.gym?.[ex.exercise] || [];
    const hint = P.progressionHint(plan, ex, last?.sets);
    const cells = Array.from({ length: ex.sets }, (_, si) => {
      const s = sets[si] || {}, l = last?.sets?.[si] || {};
      return `<div class="set"><span class="set-n">${si + 1}</span>
        <input inputmode="decimal" data-act="gym" data-ex="${ei}" data-set="${si}" data-k="kg" value="${esc(s.kg ?? "")}" placeholder="${esc(l.kg ?? "kg")}" aria-label="${esc(ex.exercise)} set ${si + 1} kg">
        <span class="x">×</span>
        <input inputmode="numeric" data-act="gym" data-ex="${ei}" data-set="${si}" data-k="reps" value="${esc(s.reps ?? "")}" placeholder="${esc(l.reps ?? (/\ds$/.test(ex.reps) ? "sec" : "reps"))}" aria-label="${esc(ex.exercise)} set ${si + 1} reps"></div>`;
    }).join("");
    return `<div class="ex"><div class="ex-h"><b>${esc(ex.exercise)}</b><span>${ex.sets} × ${esc(ex.reps)}</span></div>
      <div class="sets">${cells}</div>
      ${last ? `<div class="muted small">Last: ${fmtDay(last.date)} · ${last.sets.map((s) => `${s.kg || "–"}×${s.reps || "–"}`).join(", ")}</div>` : ""}
      ${hint ? `<div class="hint">${esc(hint)}</div>` : ""}</div>`;
  }).join("");

  const trainingCard = `
  <section class="card cat-train">
    <h3><span class="ico">${training.type === "rest" ? "🧘" : training.isRun ? "🏃" : "🏋️"}</span><span class="time">${training.time}</span> Training${training.letter ? ` · Workout ${training.letter}` : ""}</h3>
    <p>${esc(training.session)}${training.target ? `<br><b>${esc(training.target)}</b>` : ""} <span class="muted">· ~${training.duration_min} min</span></p>
    ${training.warmup.length ? `<div class="group"><div class="gl">Warm-up (5 min)</div>${training.warmup.map((w, i) => chk("warmup", i, log.warmup?.includes(w), esc(w))).join("")}</div>` : ""}
    ${gymRows ? `<div class="group"><div class="gl">Log sets: kg × reps (grey = last session)</div>${gymRows}</div>` : ""}
    ${training.isRun ? `<label class="field"><span>Run distance (km)</span><input inputmode="decimal" data-act="field" data-field="run_distance_km" data-type="float" value="${esc(f.run_distance_km ?? "")}"></label>` : ""}
    <button class="btn big ${f.workout_completed ? "done" : ""}" data-act="toggle-field" data-field="workout_completed">${f.workout_completed ? "✓ Workout done" : "Mark workout done"}</button>
    <details class="muted small"><summary>Injury rule</summary>${esc(plan.workout_library.progression_rules.injury_swap_rule)}</details>
  </section>`;

  // meals card
  const mealsCard = `
  <section class="card cat-meal">
    <h3><span class="ico">🥗</span>Meals <span class="muted small">${esc(entry?.label || "no menu")} · target ${range(phase.target_intake_kcal)} kcal · ${range(phase.macros_g.protein)} g protein</span></h3>
    ${(() => { const planned = meals.reduce((x, m) => x + (m.items.length ? (m.est_protein_g[0] + m.est_protein_g[1]) / 2 : 0), 0);
      return planned < phase.macros_g.protein[0] ? `<div class="hint">Today's plan gives ≈${Math.round(planned)} g protein, below the ${phase.macros_g.protein[0]} g minimum. Room curd at breakfast or a bigger paneer/soya portion closes the gap.</div>` : ""; })()}
    ${meals.map((m) => `
      <div class="group">
        ${(() => { const done = (log.meals?.[m.id] || []).filter((t) => m.items.some((i) => i.text === t)).length;
          return `<div class="gl slot-h"><span class="time">${m.time}</span> ${esc(m.label)} <span class="muted">· ~${range(m.est_kcal)} kcal · ${range(m.est_protein_g)} g protein</span>
          <span class="slot-n ${m.items.length && done === m.items.length ? "full" : ""}">${done}/${m.items.length}</span></div>
          <div class="slot-bar"><div style="width:${m.items.length ? (done / m.items.length) * 100 : 0}%"></div></div>`; })()}
        ${m.items.map((it, i) => chk(`meal:${m.id}`, i, (log.meals?.[m.id] || []).includes(it.text), esc(it.text),
          it.src ? `<em class="tag ${it.src}">${it.src}</em>` : "")).join("") || `<div class="muted small">Nothing listed for this slot.</div>`}
        ${m.note ? `<div class="hint">Phase 2: ${esc(m.note)}</div>` : ""}
      </div>`).join("")}
    <details class="small"><summary>Rules &amp; stress-eating protocol</summary>
      <p><b>Gravy rule:</b> ${esc(plan.nutrition_config.rules.gravy_rule)}</p>
      <p><b>Drinks:</b> ${plan.nutrition_config.rules.drinks_allowed.map(pretty).join(", ")}</p>
      <ol>${plan.nutrition_config.rules.stress_eating_protocol.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
    </details>
  </section>`;

  // skin card
  const skinGroup = (key, title, list) => list.length ? `<div class="group"><div class="gl">${title}</div>${list.map((s, i) => chk(`skin:${key}`, i, log.skin?.[key]?.includes(s), esc(s))).join("")}</div>` : "";
  const skinCard = `
  <section class="card cat-skin">
    <h3><span class="ico">✨</span>Skin care <span class="muted small">week ${skin.week} · tonight: ${esc(skin.active || "no active")}</span></h3>
    ${skinGroup("pre", "<span class='time'>06:00</span> Before workout", skin.pre)}
    ${skinGroup("am", "<span class='time'>07:30</span> After shower", skin.am)}
    ${skinGroup("pm", "<span class='time'>22:00</span> Night", skin.pm)}
    ${skin.hygiene ? `<div class="group">${chk("hygiene", 0, log.hygiene_done, esc(skin.hygiene))}</div>` : ""}
    <details class="small"><summary>Safety rules</summary><ul>${plan.skincare_config.safety_rules.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></details>
  </section>`;

  // daily log card (generic from tracking_schema)
  const fieldsHtml = plan.tracking_schema.daily_log_fields.filter((x) => !HANDLED_ELSEWHERE.has(x.field)).map((x) => {
    const label = FIELD_LABELS[x.field] || pretty(x.field);
    if (x.type === "boolean") return `<label class="toggle"><input type="checkbox" data-act="bool" data-field="${x.field}" ${f[x.field] ? "checked" : ""}><span>${esc(label)}</span></label>`;
    const tgt = x.target ?? (x.field === "steps" ? plan.nutrition_config.rules.steps_target : null);
    return `<label class="field"><span>${esc(label)}${tgt ? ` <em class="muted">target ${tgt}</em>` : ""}</span>
      <input inputmode="${x.type === "integer" ? "numeric" : "decimal"}" data-act="field" data-field="${x.field}" data-type="${x.type}" value="${esc(f[x.field] ?? "")}"></label>`;
  }).join("");
  const logCard = `
  <section class="card cat-log">
    <h3><span class="ico">📋</span>Daily log</h3>
    <div class="fields">${fieldsHtml}</div>
    <div class="status-row">
      <span class="pill ${f.skin_am_done ? "ok" : ""}">Skin AM ${f.skin_am_done ? "✓" : "–"}</span>
      <span class="pill ${f.skin_pm_done ? "ok" : ""}">Skin PM ${f.skin_pm_done ? "✓" : "–"}</span>
      <span class="pill ${f.workout_completed ? "ok" : ""}">Workout ${f.workout_completed ? "✓" : "–"}</span>
    </div>
  </section>`;

  // periodic + habits
  const periodicParts = [];
  if (per.waist) periodicParts.push(`<label class="field"><span>Waist at navel (cm), every 2 weeks</span><input inputmode="decimal" data-act="extra" data-k="waist_cm" value="${esc(log.waist_cm ?? "")}"></label>`);
  if (per.photo) periodicParts.push(chk("photo", 0, log.photo_taken, "Progress photos taken (front, side, face close-up)"));
  if (per.weeklyAverage) {
    const ws = P.weeklySummary(plan, S.getState().logs, date).weeks.find((x) => x.week === week);
    periodicParts.push(`<p>This week's average weight: <b>${ws?.avg ? ws.avg.toFixed(2) + " kg" : "no weigh-ins yet"}</b>${ws?.loss != null && ws?.avg ? ` (${ws.loss >= 0 ? "−" : "+"}${Math.abs(ws.loss).toFixed(2)} kg vs last week)` : ""}</p>`);
  }
  const habits = plan.daily_micro_habits;
  const habitsCard = `
  <section class="card cat-habit">
    <h3><span class="ico">🚶</span>Desk habits</h3>
    <div class="counter"><span>${esc(habits.find((h) => h.id === "hourly_walk")?.action || "Walk break")}</span>
      <button class="btn sm" data-act="walk" data-d="-1" aria-label="Remove one walk break">−</button><b>${log.walk_breaks || 0}</b><button class="btn sm" data-act="walk" data-d="1" aria-label="Add one walk break">+</button></div>
    <p class="small">${habits.map((h) => `• ${esc(h.action || h.note || "")}${h.hours ? ` (${h.hours} h)` : ""}`).join("<br>")}</p>
    <label class="toggle"><input type="checkbox" data-act="reminders" ${S.getSettings().reminders ? "checked" : ""}><span>Desk reminders while this tab is open (eyes every 20 min, walk every 60 min)</span></label>
  </section>`;

  // ---- tabs: only the selected section is shown
  const weeklyCard = periodicParts.length ? `<section class="card cat-week"><h3><span class="ico">📏</span>Weekly check</h3>${periodicParts.join("")}</section>` : "";
  const notesCard = `<section class="card cat-note"><h3><span class="ico">📝</span>Notes</h3><textarea data-act="notes" rows="3" placeholder="How did today go?">${esc(log.notes || "")}</textarea></section>`;
  const panels = {
    train: trainingCard,
    meals: mealsCard,
    skin: skinCard,
    log: `<div class="stack">${logCard}${weeklyCard}${notesCard}</div>`,
    habits: habitsCard,
  };
  const mealDone = meals.reduce((a, m) => a + (log.meals?.[m.id] || []).filter((t) => m.items.some((i) => i.text === t)).length, 0);
  const skinAll = [...skin.pre.map((x) => ["pre", x]), ...skin.am.map((x) => ["am", x]), ...skin.pm.map((x) => ["pm", x])];
  const skinDone = skinAll.filter(([k, x]) => log.skin?.[k]?.includes(x)).length + (skin.hygiene && log.hygiene_done ? 1 : 0);
  const skinTotal = skinAll.length + (skin.hygiene ? 1 : 0);
  const logFields = plan.tracking_schema.daily_log_fields.filter((x) => !HANDLED_ELSEWHERE.has(x.field) && x.type !== "boolean");
  const logDone = logFields.filter((x) => f[x.field] !== undefined && f[x.field] !== "").length;
  const tabDefs = [
    ["train", training.type === "rest" ? "🧘" : training.isRun ? "🏃" : "🏋️", "Training", f.workout_completed ? "✓" : "", f.workout_completed, "cat-train"],
    ["meals", "🥗", "Meals", `${mealDone}/${mealsTotal}`, mealsTotal && mealDone === mealsTotal, "cat-meal"],
    ["skin", "✨", "Skin", `${skinDone}/${skinTotal}`, skinTotal && skinDone === skinTotal, "cat-skin"],
    ["log", "📋", "Log", `${logDone}/${logFields.length}`, logDone === logFields.length, "cat-log", periodicParts.length && (per.waist || per.photo)],
    ["habits", "🚶", "Habits", String(log.walk_breaks || 0), false, "cat-habit"],
  ];
  if (!app.todayTab) {
    const h = new Date().getHours();
    app.todayTab = date !== P.todayStr() ? "train" : h < 8 ? "train" : h < 21 ? "meals" : "skin";
  }
  const tab = panels[app.todayTab] ? app.todayTab : "train";
  const tabsHtml = `<div class="tabs" role="tablist" aria-label="Today's sections">${tabDefs.map(([id, ic, label, badge, full, cat, dot]) => `
    <button class="tab ${cat} ${id === tab ? "active" : ""}" role="tab" id="tab-${id}" aria-selected="${id === tab}" aria-controls="panel-${id}"
      tabindex="${id === tab ? 0 : -1}" data-act="tab" data-tab="${id}">
      <span class="tab-ic">${ic}</span><span class="tab-l">${label}</span>
      ${badge ? `<span class="tab-b ${full ? "full" : ""}">${badge}</span>` : ""}${dot ? `<span class="tab-dot" title="Weekly check due"></span>` : ""}
    </button>`).join("")}</div>`;

  $("#view").innerHTML = `
  <div class="daybar">
    <button class="btn sm" data-act="day" data-d="-1" aria-label="Previous day">‹</button>
    <input type="date" id="date" value="${date}" aria-label="Date">
    <button class="btn sm" data-act="day" data-d="1" aria-label="Next day">›</button>
    <button class="btn sm ghost" data-act="today">Today</button>
  </div>
  <section class="hero">
    <div class="hero-ring">${ring(score || 0, "main", 132, 13)}<div class="ring-label"><b id="score-n">${score == null ? "0" : Math.round(score * 100)}%</b><span>done</span></div></div>
    <div class="hero-info">
      <div class="hero-kicker">${fmtDay(date, { weekday: "long" })}${date === P.todayStr() ? " · today" : ""}</div>
      <h2>${fmtDay(date, { day: "numeric", month: "long", year: "numeric" })}</h2>
      <div class="chips">
        <span class="chip c-week">📅 Week ${week < 1 ? "–" : Math.min(week, plan.meta.total_weeks)} / ${plan.meta.total_weeks}</span>
        <span class="chip c-phase">${phase.phase === "maintenance_reset" ? "🔄" : "🔥"} ${P.phaseLabel(phase)}</span>
        <span class="chip c-kcal">⚡ ${range(phase.target_intake_kcal)} kcal</span>
        <span class="chip c-prot">💪 ${range(phase.macros_g.protein)} g protein</span>
        ${(() => { const n = streak(date); return n ? `<span class="chip c-streak">🔥 ${n}-day streak</span>` : ""; })()}
      </div>
      <div class="minis" id="minis">${minisHtml(S.getLog(date), meals)}</div>
    </div>
  </section>
  ${alerts.map(([lvl, msg]) => `<div class="alert ${lvl}">${msg}</div>`).join("")}
  ${tabsHtml}
  <div class="tabpanel" role="tabpanel" id="panel-${tab}" aria-labelledby="tab-${tab}">
    ${panels[tab]}
  </div>`;
  maybeCelebrate(date, score);
}

/** Refresh the hero ring and mini rings without re-rendering (keeps input focus). */
function updateScore() {
  const c = app.current;
  if (!c) return;
  const sc = P.dayScore(app.plan, S.getLog(c.date), c.meals.reduce((a, m) => a + m.items.length, 0));
  const fg = $(".ring.main .ring-fg");
  if (fg) fg.setAttribute("stroke-dashoffset", (fg.getAttribute("stroke-dasharray") * (1 - (sc || 0))).toFixed(1));
  const n = $("#score-n");
  if (n) n.textContent = `${Math.round((sc || 0) * 100)}%`;
  const minis = $("#minis");
  if (minis) minis.innerHTML = minisHtml(S.getLog(c.date), c.meals);
  const lb = $('[data-tab="log"] .tab-b');
  if (lb) {
    const f = S.getLog(c.date)?.fields || {};
    const fields = app.plan.tracking_schema.daily_log_fields.filter((x) => !HANDLED_ELSEWHERE.has(x.field) && x.type !== "boolean");
    const n = fields.filter((x) => f[x.field] !== undefined && f[x.field] !== "").length;
    lb.textContent = `${n}/${fields.length}`;
    lb.classList.toggle("full", n === fields.length);
  }
  maybeCelebrate(c.date, sc);
}

/** Recompute derived booleans after checklist changes. */
function deriveFlags(log) {
  const c = app.current;
  if (!c) return;
  const all = (key, list) => list.length > 0 && list.every((s) => log.skin?.[key]?.includes(s));
  log.fields.skin_am_done = all("am", c.skin.am) && (c.skin.pre.length === 0 || all("pre", c.skin.pre));
  log.fields.skin_pm_done = all("pm", c.skin.pm);
  const total = c.meals.reduce((a, m) => a + m.items.length, 0);
  const checked = c.meals.reduce((a, m) => a + (log.meals?.[m.id] || []).filter((t) => m.items.some((i) => i.text === t)).length, 0);
  log.meals_total = total;
  if (total && checked === total) log.fields.mess_adherence = true;
}

function parseField(type, v) {
  if (v === "") return "";
  if (type === "integer") return Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : "";
  if (type === "float") return Number.isFinite(parseFloat(v)) ? parseFloat(v) : "";
  return v;
}

// ---------------------------------------------------------------- WEEK
function renderWeek() {
  const { plan } = app;
  const w = Math.min(Math.max(P.weekOf(plan, app.date), 1), plan.meta.total_weeks);
  const [s] = P.weekRange(plan, w);
  const summary = P.weeklySummary(plan, S.getState().logs, P.addDays(s, 6)).weeks.find((x) => x.week === w);
  const rows = P.DAYS.map((d, i) => {
    const date = P.addDays(s, i);
    const l = S.getLog(date), f = l?.fields || {};
    const t = P.trainingFor(plan, date);
    const checked = Object.values(l?.meals || {}).reduce((a, arr) => a + arr.length, 0);
    const sc = P.dayScore(plan, l);
    const mark = (b) => (b ? "✓" : "·");
    return `<tr data-act="goto" data-date="${date}" class="${date === P.todayStr() ? "is-today" : ""}">
      <td><b>${d.slice(0, 3)}</b> <span class="muted">${fmtDay(date, { day: "numeric", month: "short" })}</span></td>
      <td><span class="sess s-${t.type}">${t.type === "rest" ? "🧘" : t.isRun ? "🏃" : "🏋️"} ${esc(t.letter ? `Gym ${t.letter}` : pretty(t.type).replace("cardio ", "Run: "))}</span></td>
      <td class="c">${mark(f.workout_completed)}</td><td class="c">${checked || "·"}</td>
      <td class="c">${mark(f.skin_am_done)}/${mark(f.skin_pm_done)}</td>
      <td class="c">${f.water_liters ?? "·"}</td><td class="c">${f.steps ?? "·"}</td><td class="c">${f.sleep_hours ?? "·"}</td>
      <td class="c">${f.morning_weight_kg ?? "·"}</td>
      <td><div class="bar sm lvl${sc == null ? 0 : sc < 0.5 ? 1 : sc < 0.75 ? 2 : 3}"><div style="width:${Math.round((sc || 0) * 100)}%"></div></div></td></tr>`;
  }).join("");
  const r = plan.nutrition_config.rules;
  $("#view").innerHTML = `
  <div class="daybar">
    <button class="btn sm" data-act="week" data-d="-1" aria-label="Previous week">‹</button>
    <h2>Week ${w} <span class="muted small">${fmtDay(s)} – ${fmtDay(P.addDays(s, 6))} · ${P.phaseLabel(P.phaseFor(plan, w))}</span></h2>
    <button class="btn sm" data-act="week" data-d="1" aria-label="Next week">›</button>
  </div>
  <section class="card">
  <div class="table-wrap"><table class="tbl">
    <thead><tr><th>Day</th><th>Session</th><th>Done</th><th>Meal items</th><th>Skin AM/PM</th><th>Water</th><th>Steps</th><th>Sleep</th><th>Weight</th><th>Score</th></tr></thead>
    <tbody>${rows}</tbody></table></div>
  <p class="muted small">Tap a day to open it.</p>
  </section>
  <div class="tiles">
    <div class="tile t-blue"><i>⚖️</i><span>Average weight</span><b>${summary?.avg ? summary.avg.toFixed(2) + " kg" : "–"}</b><em>${summary?.n || 0} weigh-ins</em></div>
    <div class="tile t-green"><i>📉</i><span>Change vs last week</span><b>${summary?.loss != null && summary?.avg ? (summary.loss >= 0 ? "−" : "+") + Math.abs(summary.loss).toFixed(2) + " kg" : "–"}</b><em>goal ≈ 0.7 kg/week</em></div>
    <div class="tile t-orange"><i>🏋️</i><span>Workouts done</span><b>${summary?.workouts || 0} / 7</b></div>
    <div class="tile t-yellow ${summary?.outsideOver ? "warn" : ""}"><i>🍔</i><span>Outside meals</span><b>${summary?.outside || 0} / ${r.weekly_outside_meal_limit}</b>${summary?.outsideOver ? "<em>⚠ over the limit</em>" : ""}</div>
    <div class="tile t-violet"><i>🧠</i><span>Stress-eating episodes</span><b>${summary?.stress || 0}</b></div>
  </div>`;
}

// ---------------------------------------------------------------- PROGRESS
function renderProgress() {
  const { plan } = app;
  const logs = S.getState().logs;
  const daily = Object.keys(logs).sort().map((d) => ({ date: d, kg: Number(logs[d].fields?.morning_weight_kg) })).filter((p) => p.kg > 0);
  const lastLog = Object.keys(logs).sort().at(-1) || "";
  const upto = [P.todayStr(), plan.meta.start_date, lastLog].sort().at(-1);
  const { weeks, alerts } = P.weeklySummary(plan, logs, upto);
  const recent = daily.filter((p) => P.diffDays(daily.at(-1)?.date || upto, p.date) < 7);
  const curAvg = recent.length ? recent.reduce((a, b) => a + b.kg, 0) / recent.length : null;
  const start = plan.profile.start_weight_kg, goal = plan.profile.goal_weight_kg_stretch;
  const next = plan.tracking_schema.milestones.find((m) => m.date >= upto);
  const bmi = curAvg ? curAvg / (plan.profile.height_cm / 100) ** 2 : null;

  // heatmap
  const cells = [];
  for (let w = 1; w <= plan.meta.total_weeks; w++) {
    const [s] = P.weekRange(plan, w);
    const col = P.DAYS.map((d, i) => {
      const date = P.addDays(s, i);
      const sc = P.dayScore(plan, logs[date]);
      const lvl = sc == null ? "e" : sc < 0.25 ? 1 : sc < 0.5 ? 2 : sc < 0.75 ? 3 : 4;
      return `<button class="hm l${lvl}" data-act="goto" data-date="${date}" title="${fmtDay(date)}: ${sc == null ? "no log" : Math.round(sc * 100) + "%"}" aria-label="${fmtDay(date)} ${sc == null ? "no log" : Math.round(sc * 100) + " percent"}"></button>`;
    }).join("");
    cells.push(`<div class="hm-col"><span class="hm-w">${w}</span>${col}</div>`);
  }

  $("#view").innerHTML = `
  <h2>Progress</h2>
  ${alerts.map((a) => `<div class="alert ${a.level}"><b>${esc(a.title)}</b><ol>${a.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol></div>`).join("")}
  <div class="tiles">
    <div class="tile t-violet"><i>🚩</i><span>Start</span><b>${start} kg</b><em>BMI ${plan.profile.start_bmi}</em></div>
    <div class="tile t-blue"><i>⚖️</i><span>Current (7-day avg)</span><b>${curAvg ? curAvg.toFixed(1) + " kg" : "–"}</b><em>${bmi ? "BMI " + bmi.toFixed(1) : "log your weight"}</em></div>
    <div class="tile t-green"><i>📉</i><span>Lost so far</span><b>${curAvg ? (start - curAvg).toFixed(1) + " kg" : "–"}</b><em>of ${(start - goal).toFixed(0)} kg</em></div>
    <div class="tile t-orange"><i>🎯</i><span>Next milestone</span><b>${next ? next.target_weight_kg + " kg" : "–"}</b><em>${next ? `${fmtDay(next.date)} · wk ${next.week}` : ""}</em></div>
  </div>
  <section class="card cat-log goal">
    <div class="goal-h"><b>🏁 Journey to ${goal} kg</b><span>${curAvg ? Math.max(0, Math.min(100, ((start - curAvg) / (start - goal)) * 100)).toFixed(0) : 0}%</span></div>
    <div class="goal-bar"><div style="width:${curAvg ? Math.max(0, Math.min(100, ((start - curAvg) / (start - goal)) * 100)) : 0}%"></div>
      ${plan.tracking_schema.milestones.map((m) => `<span class="goal-m" style="left:${((start - m.target_weight_kg) / (start - goal)) * 100}%" title="Week ${m.week}: ${m.target_weight_kg} kg"></span>`).join("")}</div>
    <div class="goal-ends"><span>${start} kg</span><span>${goal} kg</span></div>
  </section>
  <section class="card cat-log">
    <h3><span class="ico">📈</span>Weight</h3>
    <div class="legend"><span><i class="lg-dot"></i>Daily weigh-in</span><span><i class="lg-line"></i>7-day average</span><span><i class="lg-dash"></i>Plan target (milestones)</span></div>
    <div id="chart"></div>
    ${daily.length ? "" : `<p class="muted small">No weigh-ins yet. The dashed line shows the planned path.</p>`}
  </section>
  <section class="card">
    <h3><span class="ico">🗓️</span>Daily completion, all 22 weeks</h3>
    <div class="heatmap"><div class="hm-col hm-days"><span class="hm-w"></span>${P.DAYS.map((d) => `<span>${d[0]}</span>`).join("")}</div>${cells.join("")}</div>
    <div class="legend small"><span>Less</span>${[1, 2, 3, 4].map((l) => `<i class="hm l${l}"></i>`).join("")}<span>More</span><span><i class="hm le"></i> no log</span></div>
  </section>
  <section class="card">
    <h3>Weekly table</h3>
    <div class="table-wrap"><table class="tbl">
      <thead><tr><th>Week</th><th>Phase</th><th>Avg kg</th><th>Change</th><th>Weigh-ins</th><th>Workouts</th><th>Outside</th><th>Stress</th></tr></thead>
      <tbody>${weeks.map((w) => `<tr><td>${w.week} <span class="muted">${fmtDay(w.start, { day: "numeric", month: "short" })}</span></td><td>${P.phaseLabel(w.phase)}</td>
        <td>${w.avg ? w.avg.toFixed(2) : "–"}</td><td>${w.loss != null && w.avg ? (w.loss >= 0 ? "−" : "+") + Math.abs(w.loss).toFixed(2) : "–"}</td>
        <td>${w.n}</td><td>${w.workouts}</td><td class="${w.outsideOver ? "bad" : ""}">${w.outside}</td><td>${w.stress}</td></tr>`).join("") || `<tr><td colspan="8" class="muted">The plan has not started yet.</td></tr>`}</tbody>
    </table></div>
  </section>
  <section class="card">
    <h3>Milestones</h3>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Week</th><th>Date</th><th>Target</th><th>Check</th><th>Actual (week avg)</th></tr></thead>
    <tbody>${plan.tracking_schema.milestones.map((m) => {
      const w = weeks.find((x) => x.week === m.week);
      const ok = w?.avg ? w.avg <= m.target_weight_kg + 0.3 : null;
      return `<tr><td>${m.week}</td><td>${fmtDay(m.date)}</td><td>${m.target_weight_kg} kg</td><td>${esc(m.check)}</td>
        <td class="${ok === true ? "good" : ok === false ? "bad" : ""}">${w?.avg ? w.avg.toFixed(1) + " kg " + (ok ? "✓ on track" : "behind") : "–"}</td></tr>`;
    }).join("")}</tbody></table></div>
  </section>`;
  app.chart = [daily, P.targetPath(plan)];
  weightChart($("#chart"), ...app.chart);
}

// ---------------------------------------------------------------- PLAN
async function renderPlan() {
  const { plan } = app;
  const nc = plan.nutrition_config, wl = plan.workout_library, sc = plan.skincare_config, ts = plan.tracking_schema;
  const idx = menuIndex();
  const selId = app.planMenu || P.menuFor(idx, app.date).entry?.id;
  const menu = await loadMenu(idx.menus.find((m) => m.id === selId));
  const checks = S.getState().checks;
  const list = (arr) => `<ul>${arr.map((x) => `<li>${esc(pretty(x))}</li>`).join("")}</ul>`;

  $("#view").innerHTML = `
  <h2>Plan reference <span class="muted small">${esc(plan.meta.plan_name)} · v${esc(plan.meta.version)}</span></h2>
  <div class="grid">
  <section class="card wide">
    <h3>Mess menu plan</h3>
    <label class="field inline"><span>Menu</span><select data-act="plan-menu">${idx.menus.map((m) => `<option value="${m.id}" ${m.id === selId ? "selected" : ""}>${esc(m.label)} (${m.valid_from} → ${m.valid_to})</option>`).join("")}</select></label>
    <div class="table-wrap"><table class="tbl menu"><thead><tr><th>Slot</th>${P.DAYS.map((d) => `<th>${d.slice(0, 3)}</th>`).join("")}</tr></thead><tbody>
    ${nc.daily_meal_slots.map((s) => `<tr><td><b>${esc(s.label)}</b><br><span class="muted">${s.time}</span></td>${P.DAYS.map((d) => {
      const x = menu?.days?.[d]?.[s.id] || {};
      const items = [...(x.items || []), ...(x.mess_items || []), ...(x.room_items || []).map((r) => `🏠 ${r}`)];
      return `<td>${items.map(esc).join("<br>")}${x.phase2_cut ? `<br><em class="muted">P2: ${esc(x.phase2_cut)}</em>` : ""}</td>`;
    }).join("")}</tr>`).join("")}
    </tbody></table></div>
  </section>
  <section class="card">
    <h3>Nutrition phases</h3>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Phase</th><th>Weeks</th><th>kcal</th><th>Protein</th><th>Fat</th><th>Carbs</th></tr></thead><tbody>
    ${nc.phases.map((p) => `<tr><td>${P.phaseLabel(p)}</td><td>${range(p.active_weeks)}</td><td>${range(p.target_intake_kcal)}</td><td>${range(p.macros_g.protein)}</td><td>${p.macros_g.fats ? range(p.macros_g.fats) : "–"}</td><td>${p.macros_g.carbs ? range(p.macros_g.carbs) : "–"}</td></tr>`).join("")}
    </tbody></table></div>
    <p class="small">Calorie floor ${nc.phases[0].calorie_floor_kcal} kcal · mess-oil buffer ${nc.phases[0].mess_oil_buffer_kcal} kcal</p>
    <h4>Rules</h4>
    <ul class="small"><li>Water ≥ ${nc.rules.water_liters_min} L · steps ${nc.rules.steps_target.toLocaleString()}</li>
    <li>Treats ≤ ${nc.rules.weekly_treat_limit}/week · outside meals ≤ ${nc.rules.weekly_outside_meal_limit}/week (${nc.rules.approved_outside_options.map(pretty).join(", ")})</li>
    <li>${esc(nc.rules.gravy_rule)}</li></ul>
    <h4>Adjustment triggers</h4>
    <ul class="small">${nc.adjustment_triggers.map((t) => `<li><b>${esc(t.condition)}</b>: ${esc([t.action_step_1, t.action_step_2, t.action, t.hard_limit].filter(Boolean).join(" → "))}</li>`).join("")}</ul>
  </section>
  <section class="card">
    <h3>Room stock</h3>
    ${Object.entries(nc.room_stock).map(([k, v]) => `<h4>${esc(pretty(k))}</h4>${list(v)}`).join("")}
  </section>
  <section class="card">
    <h3>Workouts</h3>
    ${Object.entries(wl.workouts).map(([k, ex]) => `<h4>Workout ${k}</h4><table class="tbl"><tbody>${ex.map((e) => `<tr><td>${esc(e.exercise)}</td><td>${e.sets} × ${esc(e.reps)}</td></tr>`).join("")}</tbody></table>`).join("")}
    <p class="small"><b>Rotation:</b> odd weeks Mon A · Wed B · Fri A; even weeks Mon B · Wed A · Fri B.<br>
    <b>Progression:</b> ${esc(wl.progression_rules.weeks_1_2)}. Double progression; add ${range(wl.progression_rules.load_increment_kg.dumbbells)} kg (dumbbells) or ${range(wl.progression_rules.load_increment_kg.machines)} kg (machines); rest ${range(wl.progression_rules.rest_seconds)} s.<br>
    <b>Warm-up:</b> ${wl.warmup_5min.map(esc).join(", ")}</p>
  </section>
  <section class="card">
    <h3>Skin care rollout</h3>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Weeks</th><th>AM active</th><th>Night</th></tr></thead><tbody>
    ${sc.rollout_by_week.map((r) => `<tr><td>${range(r.weeks)}</td><td>${r.am_actives.map(pretty).join(", ") || "–"}</td><td>${esc(pretty(r.pm_schedule))}</td></tr>`).join("")}
    </tbody></table></div>
    <h4>Safety</h4>${list(sc.safety_rules)}
  </section>
  <section class="card">
    <h3>Blood tests</h3>
    <p class="small">Tick when done; the date is saved. Repeat on ${fmtDay(ts.periodic_checks.blood_tests_repeat_date)}.</p>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Test</th><th>Baseline</th><th>Repeat</th></tr></thead><tbody>
    ${ts.periodic_checks.blood_tests_baseline.map((t, i) => `<tr><td>${esc(t)}</td>
      <td><label class="chk ${checks.blood?.[t] ? "on" : ""}"><input type="checkbox" data-act="blood" data-k="blood" data-i="${i}" ${checks.blood?.[t] ? "checked" : ""}><span>${checks.blood?.[t] ? fmtDay(checks.blood[t]) : ""}</span></label></td>
      <td><label class="chk ${checks.blood_repeat?.[t] ? "on" : ""}"><input type="checkbox" data-act="blood" data-k="blood_repeat" data-i="${i}" ${checks.blood_repeat?.[t] ? "checked" : ""}><span>${checks.blood_repeat?.[t] ? fmtDay(checks.blood_repeat[t]) : ""}</span></label></td></tr>`).join("")}
    </tbody></table></div>
  </section>
  </div>`;
}

// ---------------------------------------------------------------- SETTINGS
function renderSettings() {
  const cfg = Sync.syncConfig() || { owner: "", repo: "", branch: "main", path: "health-log.json", token: "", auto: true };
  const s = S.getSettings();
  const st = S.getState();
  const overrides = Object.values(st.menu_overrides || {});
  $("#view").innerHTML = `
  <h2>Settings &amp; data</h2>
  <div class="grid">
  ${installCardHtml()}
  <section class="card">
    <h3>Sync to a private GitHub repo</h3>
    <p class="small">Your log is saved in this browser automatically. To keep it safe and use it on several devices (phone and laptop), sync it to a JSON file in a <b>private</b> repository. The token stays on this device only. See README → "Data sync".</p>
    <form id="sync-form" class="fields">
      <label class="field"><span>Owner (GitHub username)</span><input name="owner" value="${esc(cfg.owner)}" autocomplete="off"></label>
      <label class="field"><span>Private data repo</span><input name="repo" value="${esc(cfg.repo)}" placeholder="health-data" autocomplete="off"></label>
      <label class="field"><span>Branch</span><input name="branch" value="${esc(cfg.branch || "main")}"></label>
      <label class="field"><span>File path</span><input name="path" value="${esc(cfg.path || "health-log.json")}"></label>
      <label class="field"><span>Fine-grained token (Contents: read &amp; write, this repo only)</span><input name="token" type="password" value="${esc(cfg.token)}" autocomplete="off"></label>
      <label class="toggle"><input type="checkbox" name="auto" ${cfg.auto ? "checked" : ""}><span>Auto-sync a few seconds after each change</span></label>
      <div class="row"><button class="btn" type="submit">Save</button><button class="btn" type="button" data-act="sync-now">Sync now</button></div>
    </form>
    <p class="muted small">Last sync: ${s.lastSync ? new Date(s.lastSync).toLocaleString() : "never"}</p>
  </section>
  <section class="card">
    <h3>Backup</h3>
    <p class="small">${Object.keys(st.logs).length} days logged.</p>
    <div class="row">
      <button class="btn" data-act="export-json">Download backup (JSON)</button>
      <button class="btn" data-act="export-csv">Download spreadsheet (CSV)</button>
    </div>
    <label class="field"><span>Restore / merge a backup</span><input type="file" accept=".json,application/json" data-act="import-json"></label>
  </section>
  <section class="card">
    <h3>Monthly menu</h3>
    <p class="small">The diet comes from <code>data/menus/</code>. When a new mess menu arrives, make a new month file (copy the template) and either commit it to the repo (best: every device gets it) or load it here for this browser only.</p>
    <div class="row">
      <button class="btn" data-act="menu-template">Download menu template</button>
      <button class="btn" data-act="menu-current">Download current menu</button>
    </div>
    <label class="field"><span>Load a menu file into this browser</span><input type="file" accept=".json,application/json" data-act="import-menu"></label>
    ${overrides.length ? `<h4>Menus loaded in this browser</h4><ul>${overrides.map((m) => `<li>${esc(m.label)} (${m.valid_from} → ${m.valid_to}) <button class="btn sm ghost" data-act="rm-menu" data-id="${esc(m.menu_id)}">Remove</button></li>`).join("")}</ul>` : ""}
    <h4>Menus in the repo</h4><ul>${app.index.menus.map((m) => `<li>${esc(m.label)} · ${m.valid_from} → ${m.valid_to}</li>`).join("")}</ul>
  </section>
  <section class="card">
    <h3>Danger zone</h3>
    <button class="btn danger" data-act="reset">Erase all data in this browser</button>
  </section>
  </div>`;

  $("#sync-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    Sync.setSyncConfig({ owner: fd.get("owner").trim(), repo: fd.get("repo").trim(), branch: fd.get("branch").trim() || "main",
      path: fd.get("path").trim() || "health-log.json", token: fd.get("token").trim(), auto: fd.get("auto") === "on" });
    toast("Sync settings saved");
    renderSyncBadge();
  });
}

function download(name, text, type = "application/json") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------- routing & events
const VIEWS = { today: renderToday, week: renderWeek, progress: renderProgress, plan: renderPlan, settings: renderSettings };

async function render() {
  const y = window.scrollY;
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.view === app.view));
  await VIEWS[app.view]();
  window.scrollTo(0, y);
  renderSyncBadge();
}

function route() {
  const [view, date] = location.hash.replace(/^#\/?/, "").split("/");
  app.view = VIEWS[view] ? view : "today";
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) app.date = date;
  render();
}
const go = (view, date) => { location.hash = `/${view}${date ? "/" + date : ""}`; };

function onClickOrChange(e) {
  const t = e.target.closest("[data-act]");
  if (!t) return;
  const act = t.dataset.act;
  const date = app.date;
  const isInput = t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA";
  if (e.type === "click" && isInput && t.type !== "checkbox") return;
  if (e.type === "change" && !isInput) return;
  if (e.type === "click" && t.type === "checkbox") return; // handled on change

  if (act === "day") return go("today", P.addDays(date, Number(t.dataset.d)));
  if (act === "today") return go("today", P.todayStr());
  if (act === "week") { app.date = P.addDays(date, 7 * Number(t.dataset.d)); return render(); }
  if (act === "goto") return go("today", t.dataset.date);
  if (act === "tab") {
    app.todayTab = t.dataset.tab;
    render().then(() => $(`#tab-${app.todayTab}`)?.focus({ preventScroll: true }));
    return;
  }
  if (act === "plan-menu") { app.planMenu = t.value; return render(); }

  const toggleIn = (arr, v, on) => { const s = new Set(arr || []); on ? s.add(v) : s.delete(v); return [...s]; };
  const c = app.current;

  if (act.startsWith("meal:")) {
    const slot = act.slice(5);
    const item = c.meals.find((m) => m.id === slot).items[Number(t.dataset.i)].text;
    S.updateLog(date, (l) => { l.meals = l.meals || {}; l.meals[slot] = toggleIn(l.meals[slot], item, t.checked); deriveFlags(l); });
    afterEdit(); return render();
  }
  if (act.startsWith("skin:")) {
    const key = act.slice(5);
    const item = c.skin[key][Number(t.dataset.i)];
    S.updateLog(date, (l) => { l.skin = l.skin || {}; l.skin[key] = toggleIn(l.skin[key], item, t.checked); deriveFlags(l); });
    afterEdit(); return render();
  }
  if (act === "warmup") {
    const item = c.training.warmup[Number(t.dataset.i)];
    S.updateLog(date, (l) => { l.warmup = toggleIn(l.warmup, item, t.checked); });
    afterEdit(); return render();
  }
  if (act === "hygiene") { S.updateLog(date, (l) => { l.hygiene_done = t.checked; }); afterEdit(); return render(); }
  if (act === "photo") { S.updateLog(date, (l) => { l.photo_taken = t.checked; }); afterEdit(); return render(); }
  if (act === "toggle-field") {
    S.updateLog(date, (l) => { l.fields[t.dataset.field] = !l.fields[t.dataset.field]; });
    afterEdit(); return render();
  }
  if (act === "bool") { S.updateLog(date, (l) => { l.fields[t.dataset.field] = t.checked; }); afterEdit(); return render(); }
  if (act === "field") {
    S.updateLog(date, (l) => { l.fields[t.dataset.field] = parseField(t.dataset.type, t.value.trim()); deriveFlags(l); });
    afterEdit(); return updateScore();
  }
  if (act === "extra") {
    S.updateLog(date, (l) => { l[t.dataset.k] = parseField("float", t.value.trim()); });
    afterEdit(); return;
  }
  if (act === "notes") { S.updateLog(date, (l) => { l.notes = t.value; }); afterEdit(); return; }
  if (act === "gym") {
    const ex = c.training.exercises[Number(t.dataset.ex)].exercise;
    S.updateLog(date, (l) => {
      l.gym = l.gym || {};
      const sets = l.gym[ex] || [];
      const i = Number(t.dataset.set);
      sets[i] = { ...(sets[i] || {}), [t.dataset.k]: parseField("float", t.value.trim()) };
      l.gym[ex] = Array.from(sets, (s) => s || {});
    });
    afterEdit(); return;
  }
  if (act === "walk") {
    S.updateLog(date, (l) => { l.walk_breaks = Math.max(0, (l.walk_breaks || 0) + Number(t.dataset.d)); });
    afterEdit(); return render();
  }
  if (act === "reminders") return setReminders(t.checked);
  if (act === "install") return promptInstall();
  if (act === "blood") {
    const test = app.plan.tracking_schema.periodic_checks.blood_tests_baseline[Number(t.dataset.i)];
    S.updateChecks((ch) => { ch[t.dataset.k] = ch[t.dataset.k] || {}; if (t.checked) ch[t.dataset.k][test] = P.todayStr(); else delete ch[t.dataset.k][test]; });
    afterEdit(); return render();
  }

  // settings actions
  if (act === "sync-now") {
    t.disabled = true;
    return Sync.syncNow().then((r) => { toast(`Synced ${r.days} days`); render(); })
      .catch((err) => toast(err.message, true)).finally(() => (t.disabled = false));
  }
  if (act === "export-json") return download(`health-log-${P.todayStr()}.json`, S.exportJSON());
  if (act === "export-csv") return download(`health-log-${P.todayStr()}.csv`, S.exportCSV(app.plan), "text/csv");
  if (act === "import-json" || act === "import-menu") {
    const file = t.files[0];
    if (!file) return;
    file.text().then((txt) => {
      if (act === "import-json") { S.importJSON(txt); toast("Backup merged"); afterEdit(); return render(); }
      const m = JSON.parse(txt);
      const errs = validateMenu(app.plan, m);
      if (errs.length) return toast(`Menu not loaded: ${errs.slice(0, 3).join("; ")}`, true);
      S.setMenuOverride(m); toast(`Loaded ${m.label}`); render();
    }).catch((err) => toast(err.message, true));
    return;
  }
  if (act === "menu-template") return fetch("data/menus/_TEMPLATE.json").then((r) => r.text()).then((x) => download("YYYY-MM.json", x));
  if (act === "menu-current") {
    const { entry } = P.menuFor(menuIndex(), app.date);
    return loadMenu(entry).then((m) => download(`${m.menu_id}.json`, JSON.stringify(m, null, 2)));
  }
  if (act === "rm-menu") { S.removeMenuOverride(t.dataset.id); return render(); }
  if (act === "reset") {
    if (confirm("Erase every log in this browser? (Synced data on GitHub is not touched.)")) { S.resetAll(); render(); }
  }
}

// ---------------------------------------------------------------- desk reminders
let reminderTimers = [];
function setReminders(on) {
  const s = S.getSettings(); s.reminders = on; S.saveSettings(s);
  reminderTimers.forEach(clearInterval); reminderTimers = [];
  if (!on) return;
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
  const notify = (msg) => {
    if ("Notification" in window && Notification.permission === "granted") new Notification("Health tracker", { body: msg });
    else toast(msg);
  };
  const h = Object.fromEntries(app.plan.daily_micro_habits.map((x) => [x.id, x]));
  if (h.eye_rule) reminderTimers.push(setInterval(() => notify(h.eye_rule.action), h.eye_rule.interval_min * 60000));
  if (h.hourly_walk) reminderTimers.push(setInterval(() => notify(h.hourly_walk.action), h.hourly_walk.interval_min * 60000));
}

// ---------------------------------------------------------------- install (PWA)
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
app.installEvent = null;

function setupInstall() {
  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW registration failed", e));
  }
  const btn = $("#install-btn");
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    app.installEvent = e;
    btn.hidden = isStandalone();
    if (app.view === "settings") render();
  });
  window.addEventListener("appinstalled", () => {
    app.installEvent = null;
    btn.hidden = true;
    toast("✅ Installed. Open Health Tracker from your home screen.");
  });
  btn.addEventListener("click", promptInstall);
}

async function promptInstall() {
  if (app.installEvent) {
    app.installEvent.prompt();
    await app.installEvent.userChoice;
    app.installEvent = null;
    $("#install-btn").hidden = true;
  } else {
    go("settings");
  }
}

function installCardHtml() {
  let status, steps;
  if (isStandalone()) {
    status = `<div class="alert info">✅ You're using the installed app.</div>`;
    steps = "";
  } else if (!window.isSecureContext) {
    status = `<div class="alert warning">This link is plain <b>http://</b>, so phones only allow a home-screen <b>shortcut</b> here (no offline mode, no full app install). For the full installable app, open the <b>https://</b> GitHub Pages link (rj041100.github.io/health-tracker).</div>`;
    steps = `<p class="small"><b>Shortcut now:</b> Android Chrome: ⋮ menu → <b>Add to Home screen</b>. iPhone Safari: Share ⬆️ → <b>Add to Home Screen</b>.</p>`;
  } else if (app.installEvent) {
    status = `<div class="alert info">This device can install the app.</div>`;
    steps = `<button class="btn big" data-act="install">⬇️ Install Health Tracker</button>`;
  } else if (isIOS()) {
    status = `<div class="alert info">On iPhone/iPad, install from Safari:</div>`;
    steps = `<ol class="small"><li>Open this page in <b>Safari</b>.</li><li>Tap <b>Share</b> ⬆️.</li><li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li></ol>`;
  } else {
    status = `<div class="alert info">Install from your browser menu:</div>`;
    steps = `<ol class="small"><li>Android Chrome: tap <b>⋮</b> → <b>Install app</b> (or <b>Add to Home screen</b>).</li><li>Desktop Chrome/Edge: click the install icon in the address bar.</li></ol>`;
  }
  return `<section class="card cat-habit"><h3><span class="ico">📲</span>Install on your phone</h3>${status}${steps}
    <p class="muted small">The installed app opens full-screen from your home screen, works offline (your logs save on the phone), and updates itself when you're online.</p></section>`;
}

// ---------------------------------------------------------------- boot
async function boot() {
  try {
    [app.plan, app.index] = await Promise.all([fetchJSON("data/plan.json"), fetchJSON("data/menus/index.json")]);
  } catch (err) {
    $("#view").innerHTML = `<div class="alert serious"><b>Could not load the plan data.</b><br>${esc(err.message)}<br>
      If you opened index.html directly from disk, run a local server instead: <code>python3 -m http.server</code> in this folder, then open http://localhost:8000.</div>`;
    return;
  }
  setupInstall();
  const hdr = $(".top");
  new ResizeObserver(() => document.documentElement.style.setProperty("--top-h", `${hdr.offsetHeight}px`)).observe(hdr);
  document.addEventListener("click", onClickOrChange);
  document.addEventListener("keydown", (e) => {
    const t = e.target.closest?.(".tab");
    if (!t || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const tabs = [...document.querySelectorAll(".tab")];
    const i = tabs.indexOf(t);
    const next = e.key === "Home" ? tabs[0] : e.key === "End" ? tabs.at(-1)
      : tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    e.preventDefault();
    next.click();
  });
  document.addEventListener("change", onClickOrChange);
  document.addEventListener("change", (e) => { if (e.target.id === "date" && e.target.value) go("today", e.target.value); });
  window.addEventListener("hashchange", route);
  let rz;
  window.addEventListener("resize", () => {
    clearTimeout(rz);
    rz = setTimeout(() => { if (app.view === "progress" && $("#chart") && app.chart) weightChart($("#chart"), ...app.chart); }, 150);
  });
  if (S.getSettings().reminders) setReminders(true);
  route();
  if (Sync.syncReady()) Sync.syncNow().then(() => render()).catch((e) => toast(`Sync failed: ${e.message}`, true));
}
boot();
