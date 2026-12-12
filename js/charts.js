// Small hand-rolled SVG charts (no dependencies).
import { toUTC, fromUTC } from "./plan.js";

const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};
const fmtDate = (s) => new Date(toUTC(s)).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * Weight over time: daily weigh-ins (dots), 7-day rolling average (line), plan target path (dashed).
 * daily: [{date, kg}] sorted; target: [{date, kg, label}]
 */
export function weightChart(host, daily, target) {
  host.innerHTML = "";
  const W = Math.max(host.clientWidth || 640, 320), H = 280;
  const m = { t: 16, r: 16, b: 28, l: 40 };
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: H, role: "img",
    "aria-label": "Weight over time with 7-day average and target path" }, host);

  const avg = daily.map((p, i) => {
    const t = toUTC(p.date);
    const win = daily.filter((q) => toUTC(q.date) <= t && toUTC(q.date) > t - 7 * 86400000);
    return { date: p.date, kg: win.reduce((a, b) => a + b.kg, 0) / win.length };
  });

  const xs = [...daily, ...target].map((p) => toUTC(p.date));
  const ys = [...daily, ...target].map((p) => p.kg);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = Math.floor(Math.min(...ys) - 1), y1 = Math.ceil(Math.max(...ys) + 1);
  const X = (d) => m.l + ((toUTC(d) - x0) / Math.max(x1 - x0, 1)) * (W - m.l - m.r);
  const Y = (kg) => m.t + (1 - (kg - y0) / Math.max(y1 - y0, 1)) * (H - m.t - m.b);

  // grid + y axis labels (recessive)
  const step = y1 - y0 > 12 ? 4 : 2;
  for (let v = Math.ceil(y0 / step) * step; v <= y1; v += step) {
    el("line", { x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v), class: "c-grid" }, svg);
    el("text", { x: m.l - 6, y: Y(v) + 4, "text-anchor": "end", class: "c-axis" }, svg).textContent = v;
  }
  // x labels: first of each month
  for (let t = x0; t <= x1; t += 86400000) {
    const s = fromUTC(t);
    if (s.endsWith("-01") || t === x0)
      el("text", { x: X(s), y: H - 8, "text-anchor": "middle", class: "c-axis" }, svg).textContent = fmtDate(s);
  }

  const path = (pts) => pts.map((p, i) => `${i ? "L" : "M"}${X(p.date).toFixed(1)},${Y(p.kg).toFixed(1)}`).join("");
  el("path", { d: path(target), class: "c-target" }, svg);
  for (const p of target.slice(1))
    el("circle", { cx: X(p.date), cy: Y(p.kg), r: 3, class: "c-target-pt" }, svg);
  for (const p of daily) el("circle", { cx: X(p.date), cy: Y(p.kg), r: 3, class: "c-dot" }, svg);
  if (avg.length > 1) el("path", { d: path(avg), class: "c-avg" }, svg);

  // hover: crosshair + tooltip
  const cross = el("line", { y1: m.t, y2: H - m.b, class: "c-cross", visibility: "hidden" }, svg);
  const hit = el("rect", { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, fill: "transparent" }, svg);
  const tip = document.createElement("div");
  tip.className = "c-tip";
  tip.hidden = true;
  host.style.position = "relative";
  host.appendChild(tip);
  const all = daily.length ? daily : target;
  hit.addEventListener("pointermove", (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    let best = all[0];
    for (const p of all) if (Math.abs(X(p.date) - px) < Math.abs(X(best.date) - px)) best = p;
    const a = avg.find((q) => q.date === best.date);
    cross.setAttribute("x1", X(best.date)); cross.setAttribute("x2", X(best.date));
    cross.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.innerHTML = `<b>${fmtDate(best.date)}</b>` +
      (daily.length ? `<div>Weigh-in: ${best.kg.toFixed(1)} kg</div>` : "") +
      (a ? `<div>7-day avg: ${a.kg.toFixed(1)} kg</div>` : "");
    const left = (X(best.date) / W) * r.width;
    tip.style.left = `${Math.min(left + 10, r.width - 150)}px`;
    tip.style.top = "8px";
  });
  hit.addEventListener("pointerleave", () => { cross.setAttribute("visibility", "hidden"); tip.hidden = true; });
}
