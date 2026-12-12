// Optional sync of the whole tracker state to a JSON file in a PRIVATE GitHub repo,
// using the GitHub REST "contents" API and a fine-grained personal access token.
// The token is kept in this browser's localStorage only.

import { getState, mergeState, replaceState, getSettings, saveSettings } from "./store.js";

const API = "https://api.github.com";

const b64encode = (str) => {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const b64decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, "")), (c) => c.charCodeAt(0)));

export function syncConfig() {
  const s = getSettings();
  return s.sync || null;
}
export function setSyncConfig(cfg) {
  const s = getSettings();
  s.sync = cfg;
  saveSettings(s);
}
export const syncReady = () => {
  const c = syncConfig();
  return !!(c && c.owner && c.repo && c.token && c.path);
};

async function gh(cfg, method, body) {
  const url = `${API}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${cfg.path.split("/").map(encodeURIComponent).join("/")}`
    + (method === "GET" ? `?ref=${encodeURIComponent(cfg.branch || "main")}` : "");
  const res = await fetch(url, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${cfg.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  return res;
}

/** Pull remote, merge with local (per-day newest wins), push the result. */
export async function syncNow() {
  const cfg = syncConfig();
  if (!syncReady()) throw new Error("Sync is not configured");
  let sha, remote = null;
  const get = await gh(cfg, "GET");
  if (get.status === 200) {
    const j = await get.json();
    sha = j.sha;
    remote = JSON.parse(b64decode(j.content));
  } else if (get.status !== 404) {
    throw new Error(`GitHub GET failed: ${get.status} ${(await get.text()).slice(0, 200)}`);
  }
  const merged = remote ? mergeState(getState(), remote) : getState();
  const put = await gh(cfg, "PUT", {
    message: `tracker sync ${new Date().toISOString()}`,
    content: b64encode(JSON.stringify(merged, null, 2)),
    branch: cfg.branch || "main",
    ...(sha ? { sha } : {}),
  });
  if (put.status === 409 || put.status === 422) throw new Error("Remote changed during sync, try again");
  if (!put.ok) throw new Error(`GitHub PUT failed: ${put.status} ${(await put.text()).slice(0, 200)}`);
  replaceState(merged);
  const s = getSettings();
  s.lastSync = new Date().toISOString();
  saveSettings(s);
  return { days: Object.keys(merged.logs).length };
}

let timer = null;
/** Debounced auto-sync after edits (if enabled). */
export function scheduleAutoSync(onDone) {
  const cfg = syncConfig();
  if (!syncReady() || !cfg.auto) return;
  clearTimeout(timer);
  timer = setTimeout(() => syncNow().then((r) => onDone && onDone(null, r)).catch((e) => onDone && onDone(e)), 8000);
}
