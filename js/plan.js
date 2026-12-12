// Pure functions that turn plan.json + a menu file into "what to do on date X".
// No DOM access here, so the logic can be tested with node.

export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const DAY_MS = 86400000;

// Dates are handled as "YYYY-MM-DD" strings; arithmetic is done in UTC to avoid DST drift.
export const toUTC = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
export const fromUTC = (t) => new Date(t).toISOString().slice(0, 10);
export const addDays = (s, n) => fromUTC(toUTC(s) + n * DAY_MS);
export const diffDays = (a, b) => Math.round((toUTC(a) - toUTC(b)) / DAY_MS);
export const dayName = (s) => DAYS[(new Date(toUTC(s)).getUTCDay() + 6) % 7];
export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
export const weekStart = (s) => addDays(s, -DAYS.indexOf(dayName(s)));

/** Plan week number: 1 on the start date's week. <=0 before the plan, > total_weeks after. */
export function weekOf(plan, date) {
  return Math.floor(diffDays(date, plan.meta.start_date) / 7) + 1;
}
export const weekRange = (plan, w) => {
  const s = addDays(plan.meta.start_date, (w - 1) * 7);
  return [s, addDays(s, 6)];
};

export function phaseFor(plan, week) {
  const phases = plan.nutrition_config.phases;
  const w = Math.min(Math.max(week, 1), plan.meta.total_weeks);
  return phases.find((p) => w >= p.active_weeks[0] && w <= p.active_weeks[1]) || phases[0];
}
export const phaseLabel = (p) => (p.phase === "maintenance_reset" ? "Maintenance reset" : `Phase ${p.phase}`);

// ---------- training ----------
export function gymLetter(plan, date) {
  const w = weekOf(plan, date);
  const rule = plan.workout_library.rotation_rule[w % 2 === 1 ? "odd_weeks" : "even_weeks"];
  return rule[dayName(date)] || null;
}

export function trainingFor(plan, date) {
  const day = dayName(date);
  const t = { ...plan.weekly_schedule[day].training };
  const w = Math.max(weekOf(plan, date), 1);
  t.day = day;
  t.warmup = t.warmup_required ? plan.workout_library.warmup_5min : [];
  t.letter = t.type === "strength" ? gymLetter(plan, date) : null;
  t.exercises = t.letter ? plan.workout_library.workouts[t.letter] : [];
  if (t.type === "cardio_long") t.target = `This week: ${Math.min(5 + 0.5 * (w - 1), 10)} km`;
  if (t.type === "cardio_intervals")
    t.target = w <= 2 ? "This week: 5–6 × 400 m" : `This week: ${Math.min(6 + Math.floor((w - 1) / 2), 10)} × 400 m`;
  if (t.type === "cardio_easy") t.target = "4–5 km, conversational pace";
  t.isRun = t.type.startsWith("cardio");
  return t;
}

/** Parse a rep spec ("10", "10-12", "30-45s", "10/leg") into its top target. */
export function repTop(spec) {
  const nums = String(spec).match(/\d+/g);
  return nums ? Number(nums[nums.length - 1]) : null;
}
export function equipmentOf(name) {
  if (/plank|dead bug|leg raise|lunge|split squat/i.test(name)) return "bodyweight";
  if (/dumbbell|goblet/i.test(name)) return "dumbbells";
  return "machines";
}

/** Double-progression hint from the last logged sets of one exercise. */
export function progressionHint(plan, ex, lastSets) {
  if (!lastSets || !lastSets.length) return "";
  const top = repTop(ex.reps);
  const done = lastSets.filter((s) => s && s.reps !== "" && s.reps != null);
  if (done.length < ex.sets || top == null) return "";
  const allTop = done.every((s) => Number(s.reps) >= top);
  if (!allTop) return `Aim for ${top} reps on every set before adding load.`;
  const eq = equipmentOf(ex.exercise);
  if (eq === "bodyweight") return "All sets at the top of the range: add time/reps or a harder variation.";
  const inc = plan.workout_library.progression_rules.load_increment_kg[eq];
  return `All sets hit ${top}: add ${inc[0]}–${inc[1]} kg today.`;
}

// ---------- skincare ----------
export function skincareFor(plan, date) {
  const sc = plan.skincare_config;
  const day = dayName(date);
  const w = Math.min(Math.max(weekOf(plan, date), 1), plan.meta.total_weeks);
  const roll = sc.rollout_by_week.find((r) => w >= r.weeks[0] && w <= r.weeks[1]) || sc.rollout_by_week[0];
  const def = sc.pm_schedule_definitions[roll.pm_schedule] || { default: null };
  const active = day in def ? def[day] : def.default;
  const month = Number(date.slice(5, 7));
  const uvSeason = month >= 3 && month <= 5;

  const pre = sc.daily_steps.pre_workout_0600.filter((s) => !/SPF/i.test(s) || uvSeason);
  const am = sc.daily_steps.am_post_shower_0730.filter((s) => !/niacinamide/i.test(s) || roll.am_actives.length);
  const pm = sc.daily_steps.pm_2200
    .map((s) => (/nightly active/i.test(s) ? (active ? `${active} (tonight's active)` : null) : s))
    .filter(Boolean);
  return {
    pre, am, pm, active,
    note: def.note || null,
    hygiene: plan.weekly_schedule[day].skincare.hygiene_task,
    week: w,
  };
}

// ---------- diet ----------
/** Pick the menu valid for date; otherwise the latest one that started before it (fallback). */
export function menuFor(index, date) {
  const list = [...index.menus].sort((a, b) => a.valid_from.localeCompare(b.valid_from));
  const exact = list.find((m) => date >= m.valid_from && date <= m.valid_to);
  if (exact) return { entry: exact, fallback: false };
  const before = list.filter((m) => m.valid_from <= date).pop() || list[0];
  return { entry: before || null, fallback: true };
}

export function mealsFor(plan, menu, date) {
  const day = dayName(date);
  const diet = (menu && menu.days && menu.days[day]) || {};
  const phase = phaseFor(plan, weekOf(plan, date));
  return plan.nutrition_config.daily_meal_slots.map((slot) => {
    const d = diet[slot.id] || {};
    const items = [
      ...(d.items || []).map((text) => ({ text, src: "" })),
      ...(d.mess_items || []).map((text) => ({ text, src: "mess" })),
      ...(d.room_items || []).map((text) => ({ text, src: "room" })),
    ];
    return {
      ...slot,
      items,
      note: d.phase2_cut && phase.phase === 2 ? d.phase2_cut : null,
    };
  });
}

// ---------- periodic checks ----------
export function periodicFor(plan, date) {
  const w = weekOf(plan, date);
  const sunday = dayName(date) === "Sunday";
  const inPlan = w >= 1 && w <= plan.meta.total_weeks;
  const milestone = plan.tracking_schema.milestones.find((m) => m.date === date) || null;
  return {
    waist: inPlan && sunday && w % 2 === 0,
    photo: inPlan && sunday && w % 4 === 0,
    weeklyAverage: sunday,
    bloodRepeat: date === plan.tracking_schema.periodic_checks.blood_tests_repeat_date,
    milestone,
  };
}

// ---------- scoring & analysis ----------
const num = (v) => (v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v));

/** Daily adherence score 0..1, or null if nothing was logged. */
export function dayScore(plan, log, mealsTotal) {
  if (!log) return null;
  const f = log.fields || {};
  const targets = Object.fromEntries(plan.tracking_schema.daily_log_fields.filter((x) => x.target).map((x) => [x.field, x.target]));
  const checked = Object.values(log.meals || {}).reduce((a, arr) => a + arr.length, 0);
  mealsTotal = mealsTotal || log.meals_total || 0;
  const parts = [
    f.workout_completed ? 1 : 0,
    mealsTotal ? Math.min(checked / mealsTotal, 1) : 0,
    f.skin_am_done ? 1 : 0,
    f.skin_pm_done ? 1 : 0,
    num(f.water_liters) >= targets.water_liters ? 1 : 0,
    num(f.sleep_hours) >= targets.sleep_hours ? 1 : 0,
    num(f.steps) >= plan.nutrition_config.rules.steps_target ? 1 : 0,
    num(f.morning_weight_kg) ? 1 : 0,
  ];
  return parts.reduce((a, b) => a + b, 0) / parts.length;
}

/** Weekly averages + adjustment-trigger evaluation. logs: {date: log}. */
export function weeklySummary(plan, logs, uptoDate) {
  const lastWeek = Math.min(weekOf(plan, uptoDate), plan.meta.total_weeks);
  const weeks = [];
  let prevAvg = plan.profile.start_weight_kg;
  for (let w = 1; w <= lastWeek; w++) {
    const [s] = weekRange(plan, w);
    const ws = [];
    let outside = 0, stress = 0, workouts = 0;
    for (let i = 0; i < 7; i++) {
      const l = logs[addDays(s, i)];
      if (!l) continue;
      const f = l.fields || {};
      if (num(f.morning_weight_kg)) ws.push(num(f.morning_weight_kg));
      if (f.outside_food) outside++;
      if (f.stress_eating_episode) stress++;
      if (f.workout_completed) workouts++;
    }
    const avg = ws.length ? ws.reduce((a, b) => a + b, 0) / ws.length : null;
    const complete = addDays(s, 6) < uptoDate || (addDays(s, 6) === uptoDate);
    const loss = avg != null && prevAvg != null ? prevAvg - avg : null;
    weeks.push({ week: w, start: s, avg, n: ws.length, loss, outside, stress, workouts, complete,
      phase: phaseFor(plan, w) });
    if (avg != null) prevAvg = avg;
  }

  const alerts = [];
  const trig = plan.nutrition_config.adjustment_triggers;
  const done = weeks.filter((x) => x.complete && x.n >= 3 && x.loss != null && x.phase.phase !== "maintenance_reset");
  const last2 = done.slice(-2), last3 = done.slice(-3);
  if (last2.length === 2 && last2.every((x) => x.loss < 0.5))
    alerts.push({ level: "warning", title: "Loss under 0.5 kg/week for 2 weeks",
      steps: [trig[0].action_step_1, trig[0].action_step_2, trig[0].hard_limit] });
  if (last3.length === 3 && last3.every((x) => x.loss > 1.0))
    alerts.push({ level: "serious", title: "Loss over 1 kg/week for 3 weeks", steps: [trig[1].action] });
  for (const w of weeks) if (w.outside > plan.nutrition_config.rules.weekly_outside_meal_limit)
    w.outsideOver = true;
  return { weeks, alerts };
}

/** Straight-line target path through the milestones (for the chart). */
export function targetPath(plan) {
  const pts = [{ date: plan.meta.start_date, kg: plan.profile.start_weight_kg }];
  for (const m of plan.tracking_schema.milestones) pts.push({ date: m.date, kg: m.target_weight_kg, label: `Wk ${m.week}` });
  return pts;
}
