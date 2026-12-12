#!/usr/bin/env python3
"""Split a master weekly_health_schedule.json into the tracker's data files.

    python3 tools/split_schedule.py ../weekly_health_schedule.json --month 2026-12

Writes:
  data/plan.json             everything that stays fixed for the 22 weeks
                             (training, skincare, rules, tracking schema ...)
  data/menus/<month>.json    the diet for every weekday, valid for that month
  data/menus/index.json      list of available menus (entry added/updated)

The master file is never modified.
"""
import argparse
import calendar
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

# Explicit, inclusive week ranges for each nutrition phase. The master file uses
# overlapping boundaries ([1,10], [10,11], [11,22]); milestone week 10 is the reset.
ACTIVE_WEEKS = {"1": [1, 9], "maintenance_reset": [10, 10], "2": [11, 22]}

# Only these profile fields are published (the site may be public). Everything else in the
# master profile (age, sex, skin profile, ...) stays in the master file only.
PUBLIC_PROFILE_KEYS = ["height_cm", "start_weight_kg", "goal_weight_kg_stretch",
                       "goal_weight_kg_realistic", "start_bmi"]

# How each skincare pm_schedule code maps to a nightly active, per weekday.
PM_DEFINITIONS = {
    "cleanser_moisturizer_only": {"default": None},
    "niacinamide_5pct_nightly": {"default": "Niacinamide 5%"},
    "bha_2pct_tue_sat_else_niacinamide": {
        "default": "Niacinamide 5%", "Tuesday": "BHA 2% serum", "Saturday": "BHA 2% serum"},
    "bha_2pct_tue_sat_azelaic_10pct_thu_else_niacinamide": {
        "default": "Niacinamide 5%", "Tuesday": "BHA 2% serum", "Saturday": "BHA 2% serum",
        "Thursday": "Azelaic acid 10%"},
    "consult_dermatologist_for_adapalene_0.1pct": {
        "default": "Niacinamide 5%", "Tuesday": "BHA 2% serum", "Saturday": "BHA 2% serum",
        "Thursday": "Azelaic acid 10%",
        "note": "Continue the weeks 6-12 routine; see a dermatologist about adapalene 0.1%."},
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("master", help="path to weekly_health_schedule.json")
    ap.add_argument("--month", required=True, help="menu month, YYYY-MM")
    ap.add_argument("--label", help="display label, e.g. 'December 2026'")
    ap.add_argument("--source", default="", help="name of the mess menu PDF")
    args = ap.parse_args()

    master = json.loads(pathlib.Path(args.master).read_text())
    year, month = map(int, args.month.split("-"))
    last = calendar.monthrange(year, month)[1]

    plan = {k: v for k, v in master.items() if k != "weekly_schedule"}
    plan["profile"] = {k: master["profile"][k] for k in PUBLIC_PROFILE_KEYS if k in master["profile"]}
    for ph in plan["nutrition_config"]["phases"]:
        ph["active_weeks"] = ACTIVE_WEEKS[str(ph["phase"])]
    plan["skincare_config"]["pm_schedule_definitions"] = PM_DEFINITIONS
    plan["weekly_schedule"] = {
        d: {"training": master["weekly_schedule"][d]["training"],
            "skincare": master["weekly_schedule"][d]["skincare"]} for d in DAYS}

    menu = {
        "menu_id": args.month,
        "label": args.label or f"{calendar.month_name[month]} {year}",
        "valid_from": f"{args.month}-01",
        "valid_to": f"{args.month}-{last:02d}",
        "source": args.source,
        "days": {d: master["weekly_schedule"][d]["diet"] for d in DAYS},
    }

    data = ROOT / "data"
    (data / "menus").mkdir(parents=True, exist_ok=True)
    (data / "plan.json").write_text(json.dumps(plan, indent=2, ensure_ascii=False) + "\n")
    (data / "menus" / f"{args.month}.json").write_text(
        json.dumps(menu, indent=2, ensure_ascii=False) + "\n")

    idx_path = data / "menus" / "index.json"
    idx = json.loads(idx_path.read_text()) if idx_path.exists() else {"menus": []}
    idx["menus"] = [m for m in idx["menus"] if m["id"] != args.month]
    idx["menus"].append({"id": args.month, "label": menu["label"], "file": f"{args.month}.json",
                         "valid_from": menu["valid_from"], "valid_to": menu["valid_to"]})
    idx["menus"].sort(key=lambda m: m["valid_from"])
    idx_path.write_text(json.dumps(idx, indent=2, ensure_ascii=False) + "\n")
    print(f"wrote plan.json, menus/{args.month}.json, menus/index.json")


if __name__ == "__main__":
    main()
