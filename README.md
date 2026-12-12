# Health Tracker

A static web app (no build step, no server) for following the 22-week fat-loss, fitness and skin plan
and logging every day of it. Hosted on **GitHub Pages** and installable on your phone as an app. Your data is
saved on the device and can be synced to a **private** GitHub repo. It is never part of this repo or the site.

| View | What it does |
|---|---|
| **Today** | That day's training (Workout A/B resolved for the week, warm-up, set logging with last-session numbers and "add weight" hints, run distance), every meal item from the current month's menu, the skin routine for that week and night (BHA / azelaic / niacinamide), the daily log fields, the weekly checks (waist, photos, weekly average), desk-habit counter and reminders, and notes. |
| **Week** | 7-day table (done, meals, skin, water, steps, sleep, weight, score), weekly average weight, change vs last week, outside-meal limit. |
| **Progress** | Weight chart (daily, 7-day average, planned path through milestones), 22-week completion heatmap, weekly table, milestones, and automatic **adjustment-trigger alerts** from the plan. |
| **Plan** | The full plan as reference: menu grid for any month, phases and macros, rules, room stock, workouts, skin rollout, blood-test checklist. |
| **Settings** | GitHub sync, backup/restore (JSON), spreadsheet export (CSV), monthly menu tools. |

## Folder structure

```
index.html                 app shell
manifest.webmanifest, sw.js, icons/   installable-app (PWA) files: app identity, offline cache, icons
_headers                   Cloudflare Pages response headers (no-index, no-cache for sw.js and data)
css/styles.css             styles (light + dark mode, mobile-first)
js/plan.js                 schedule logic: week number, phase, A/B rotation, skin actives, menus, scoring
js/app.js                  views and interactions
js/store.js                browser storage, merge, import/export
js/sync.js                 optional GitHub sync (contents API)
js/charts.js               weight chart (SVG)
data/plan.json             FIXED plan: training, skincare, rules, tracking schema, milestones
data/menus/index.json      list of monthly menus and the dates each covers
data/menus/2026-12.json    the diet for December 2026, by weekday and meal slot
data/menus/_TEMPLATE.json  blank month to copy
tools/split_schedule.py    rebuild plan.json + a month file from a master weekly_health_schedule.json
tools/validate_menus.py    check menus before committing (also runs on GitHub Actions)
```

**Why the diet is separate:** everything that stays fixed for the 22 weeks lives in `plan.json`.
The mess menu changes monthly, so each month's diet is its own file. The app picks the file whose
`valid_from`–`valid_to` covers the day being viewed. If no file covers it yet, it shows the most recent
menu with a yellow banner, so a late menu never breaks the app. Your old logs keep the exact item
text you ticked, so changing menus never changes history.

## Run it locally

```bash
cd health-tracker
python3 -m http.server 8000
# open http://localhost:8000
```
(Opening `index.html` by double-clicking won't work: browsers block loading the JSON files from disk.)

## Host it on GitHub Pages

1. The repo must be **public** (free accounts can't serve Pages from a private repo):
   GitHub → `health-tracker` → **Settings → General → Danger Zone → Change visibility → Public**.
2. **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch `main`, folder `/ (root)` → Save**.
3. After about a minute the site is live at **https://rj041100.github.io/health-tracker/**. Every `git push` to `main`
   redeploys it.

**What is public and what isn't:**
- Public: the app code, the training/skin plan, the monthly mess menus, and `plan.json`'s minimal profile
  (height, start/goal weight, start BMI). Age, sex and skin profile are **not published**:
  `tools/split_schedule.py` copies only `PUBLIC_PROFILE_KEYS` from the master file.
- Never public: your **daily logs** (weights, notes, ticks). They live on your device and, if you enable sync, in
  your **private** `health-data` repo. Anyone else who opens the link just gets an empty tracker in their own browser.
- The page asks search engines not to index it.

**Want the site itself private instead?** Use Cloudflare Pages + Cloudflare Access (free; only your email can open it).
Keep this repo private, connect it in Cloudflare → Workers & Pages → Pages → Connect to Git (Framework None, build
command empty, output `/`), then add a Zero Trust → Access self-hosted application for the `*.pages.dev` domain with
an "Allow → Emails → you" policy and One-time PIN login. The `_headers` file is used there; GitHub Pages ignores it.

## Install as an app (phone)

The tracker is a **Progressive Web App**: once it is served over **https://**, phones can install it like a normal
app. It gets a home-screen icon, opens full-screen, works **offline** (logs save on the phone), and updates
itself when online. (`sw.js` is the service worker; `manifest.webmanifest` and `icons/` describe the app.)

1. Host it (section above). That gives an **https** link: `https://rj041100.github.io/health-tracker/`.
2. Open that link on the phone, then:
   - **Android (Chrome):** tap **⬇️ Install app** in the top bar (or ⋮ → **Install app**).
   - **iPhone (Safari):** Share ⬆️ → **Add to Home Screen** → Add.
3. Open **Health** from the home screen. If you use more than one device, set up sync (below) inside the installed app.

Over a plain `http://` link (e.g. the laptop's local server) phones only allow a home-screen
**shortcut**: no offline mode and no real install, because browsers require https for app features.
Settings → "Install on your phone" tells you which case you are in.

Each browser/app keeps its own data: logs entered in the phone's browser tab do **not** move into the installed
app automatically. Turn on sync (or Backup → Restore) to carry them over.

Want a real Android APK (Play-Store style)? Want a real Android APK? Paste the https link into https://www.pwabuilder.com → Package for stores → Android.
It wraps this same app into an APK you can sideload.

## Data sync (continuous data collection)

By default every edit is saved instantly in the browser (localStorage). To keep the data safe and use it
on several devices, sync it to a JSON file in a **separate private repo**:

1. Create a **private** repo, e.g. `health-data` (tick "Add a README" so it has a `main` branch).
2. Create a fine-grained token: GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate:
   - Repository access: **Only select repositories → `health-data`**
   - Permissions → Repository → **Contents: Read and write** (nothing else)
   - Set an expiry (e.g. 6 months) and copy the token.
3. In the app: **Settings → Sync**: owner = your username, repo = `health-data`, branch = `main`,
   path = `health-log.json`, paste the token, keep "Auto-sync" on, **Save**, then **Sync now**.
4. Repeat step 3 on each device.

How it works: the app pulls `health-log.json`, merges it with this browser's data (for each day, the most
recently edited version wins), and pushes the result. It syncs when the app opens and ~8 seconds after
your last edit. Each sync is a commit, so the private repo also keeps a full history of your data.

The token is stored only in that browser's localStorage. It is never written to either repo. Because
it can only touch `health-data`, a leaked token cannot affect anything else. Revoke it on GitHub if a
device is lost.

You can also **Download spreadsheet (CSV)** any time for analysis in Excel/Sheets, or to send to your
doctor or dietitian.

## Every month: add the new mess menu

1. Copy `data/menus/_TEMPLATE.json` (or last month's file) to `data/menus/2027-01.json`.
2. Set `menu_id`, `label`, `valid_from` (`2027-01-01`), `valid_to` (`2027-01-31`), and fill each weekday's
   meal slots: `items` (generic), `mess_items` (from the mess), `room_items` (from room stock), and an
   optional `phase2_cut`. Keep the same slot ids: `post_workout`, `breakfast`, `lunch`, `afternoon_snack`, `dinner`.
3. Add the month to `data/menus/index.json`:
   ```json
   { "id": "2027-01", "label": "January 2027", "file": "2027-01.json",
     "valid_from": "2027-01-01", "valid_to": "2027-01-31" }
   ```
4. Check it: `python3 tools/validate_menus.py`
5. `git add data/menus && git commit -m "Menu: January 2027" && git push`. Every device picks it up.

**Shortcut:** give Claude the new mess-menu PDF plus last month's JSON and ask for the next month's file in the
same format.
**Trying a menu before committing:** Settings → Monthly menu → "Load a menu file into this browser". This
overrides the repo menu on that device only, and you can remove it later.

## Changing the fixed plan

Edit `data/plan.json` directly. Or, if you maintain the master `weekly_health_schedule.json`, regenerate:

```bash
python3 tools/split_schedule.py ../weekly_health_schedule.json --month 2026-12 \
  --source "Mess Menu December'2026 - Menu.pdf"
```
This rewrites `plan.json` and that month's menu file (other months are untouched). Logged data is not affected.

**Two interpretations made when splitting the master file** (edit them in `split_schedule.py` if you disagree):
- Phase weeks overlap in the master (`[1,10]`, `[10,11]`, `[11,22]`). The app uses **Phase 1 = weeks 1–9,
  maintenance reset = week 10, Phase 2 = weeks 11–22**, matching the week-10 milestone (21 Feb 2027).
- Skin weeks 13–22 say "consult dermatologist for adapalene" without a nightly active. The app **continues the
  week 6–12 routine** (BHA Tue/Sat, azelaic Thu, niacinamide other nights) and shows the dermatologist reminder.

## Data format (`health-log.json`)

```json
{
  "schema_version": 1,
  "logs": {
    "2026-12-14": {
      "updated_at": "…",
      "fields": { "morning_weight_kg": 82.8, "workout_completed": true, "run_distance_km": "", "steps": 12000,
                  "mess_adherence": true, "water_liters": 3.6, "sleep_hours": 8,
                  "skin_am_done": true, "skin_pm_done": true, "stress_eating_episode": false, "outside_food": false },
      "meals": { "breakfast": ["1 aloo paratha", "curd"] },
      "gym": { "Goblet squat": [{ "kg": 12, "reps": 10 }] },
      "skin": { "pre": [], "am": [], "pm": [] },
      "warmup": [], "hygiene_done": false, "walk_breaks": 6, "waist_cm": 96, "photo_taken": false, "notes": ""
    }
  },
  "checks": { "blood": { "TSH": "2026-12-20" }, "blood_repeat": {} }
}
```
The fields come from `tracking_schema.daily_log_fields` in `plan.json`. Add a field there and it appears in
the Daily log card and the CSV export automatically.
