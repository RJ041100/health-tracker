// Local persistence (localStorage) + import/export + merge.
// Shape of the stored state (also the shape of the synced health-log.json):
// {
//   schema_version: 1,
//   updated_at: ISO,
//   logs: { "YYYY-MM-DD": { updated_at, fields:{...tracking_schema fields}, meals:{slot:[item text]},
//           warmup:[..], gym:{exercise:[{kg,reps}]}, skin:{pre:[],am:[],pm:[]}, hygiene_done,
//           walk_breaks, waist_cm, photo_taken, notes } },
//   checks: { updated_at, blood:{ "<test>": "YYYY-MM-DD" }, blood_repeat:{...} },
//   menu_overrides: { "<menu_id>": {...menu json} }   // optional, local menus imported in-app
// }

const KEY = "rjhealth.state.v1";
const SETTINGS_KEY = "rjhealth.settings.v1";

const empty = () => ({ schema_version: 1, updated_at: null, logs: {}, checks: { updated_at: null, blood: {}, blood_repeat: {} }, menu_overrides: {} });

let state = load();
const listeners = new Set();

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    return s && s.schema_version === 1 ? { ...empty(), ...s } : empty();
  } catch { return empty(); }
}
function persist() {
  state.updated_at = new Date().toISOString();
  localStorage.setItem(KEY, JSON.stringify(state));
  listeners.forEach((fn) => fn(state));
}

export const onChange = (fn) => listeners.add(fn);
export const getState = () => state;
export const getLog = (date) => state.logs[date] || null;

/** Update one day's log with a mutator function; stamps updated_at for merge. */
export function updateLog(date, mutate) {
  const log = state.logs[date] || { fields: {}, meals: {}, skin: { pre: [], am: [], pm: [] }, gym: {}, warmup: [] };
  mutate(log);
  log.updated_at = new Date().toISOString();
  state.logs[date] = log;
  persist();
  return log;
}
export function updateChecks(mutate) {
  mutate(state.checks);
  state.checks.updated_at = new Date().toISOString();
  persist();
}
export function setMenuOverride(menu) {
  state.menu_overrides[menu.menu_id] = menu;
  persist();
}
export function removeMenuOverride(id) {
  delete state.menu_overrides[id];
  persist();
}

/** Merge another state into ours: per-day last-writer-wins on updated_at. */
export function mergeState(a, b) {
  const out = empty();
  const dates = new Set([...Object.keys(a.logs || {}), ...Object.keys(b.logs || {})]);
  for (const d of dates) {
    const x = a.logs?.[d], y = b.logs?.[d];
    out.logs[d] = !x ? y : !y ? x : (y.updated_at || "") > (x.updated_at || "") ? y : x;
  }
  const ca = a.checks || {}, cb = b.checks || {};
  out.checks = (cb.updated_at || "") > (ca.updated_at || "") ? cb : ca;
  out.menu_overrides = { ...(b.menu_overrides || {}), ...(a.menu_overrides || {}) };
  out.updated_at = new Date().toISOString();
  return out;
}

export function replaceState(next) {
  state = { ...empty(), ...next };
  persist();
}

export function importJSON(text) {
  const incoming = JSON.parse(text);
  if (incoming.schema_version !== 1 || typeof incoming.logs !== "object") throw new Error("Not a tracker backup file");
  replaceState(mergeState(state, incoming));
}

export function exportJSON() {
  return JSON.stringify(state, null, 2);
}

/** CSV of the tracking_schema fields + a few extras, one row per logged day. */
export function exportCSV(plan) {
  const fields = plan.tracking_schema.daily_log_fields.map((f) => f.field).filter((f) => f !== "date");
  const extra = ["waist_cm", "photo_taken", "walk_breaks", "meal_items_checked", "notes"];
  const rows = [["date", ...fields, ...extra].join(",")];
  for (const d of Object.keys(state.logs).sort()) {
    const l = state.logs[d], f = l.fields || {};
    const checked = Object.values(l.meals || {}).reduce((a, arr) => a + arr.length, 0);
    const vals = [d, ...fields.map((k) => f[k] ?? ""), l.waist_cm ?? "", l.photo_taken ?? "", l.walk_breaks ?? "", checked,
      `"${String(l.notes || "").replace(/"/g, '""').replace(/\n/g, " ")}"`];
    rows.push(vals.join(","));
  }
  return rows.join("\n") + "\n";
}

export function resetAll() {
  state = empty();
  persist();
}

// ----- settings (device-local only: never synced, never committed) -----
export function getSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; }
}
export function saveSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}
