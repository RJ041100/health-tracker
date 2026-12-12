#!/usr/bin/env python3
"""Check every menu in data/menus/ against plan.json before you commit.

    python3 tools/validate_menus.py

Exits non-zero (and prints what is wrong) if a menu file is malformed, is missing a
day or meal slot, is not listed in index.json, or overlaps another month.
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def main():
    plan = json.loads((ROOT / "data/plan.json").read_text())
    slots = [s["id"] for s in plan["nutrition_config"]["daily_meal_slots"]]
    index = json.loads((ROOT / "data/menus/index.json").read_text())
    errors = []

    listed = {m["file"]: m for m in index["menus"]}
    for f in sorted((ROOT / "data/menus").glob("*.json")):
        if f.name in ("index.json", "_TEMPLATE.json"):
            continue
        if f.name not in listed:
            errors.append(f"{f.name}: not listed in index.json")
    for entry in index["menus"]:
        path = ROOT / "data/menus" / entry["file"]
        if not path.exists():
            errors.append(f"index.json lists {entry['file']} but the file is missing")
            continue
        try:
            m = json.loads(path.read_text())
        except json.JSONDecodeError as e:
            errors.append(f"{entry['file']}: invalid JSON ({e})")
            continue
        for k in ("menu_id", "label", "valid_from", "valid_to", "days"):
            if k not in m:
                errors.append(f"{entry['file']}: missing '{k}'")
        for k in ("valid_from", "valid_to"):
            if k in m and not DATE.match(m[k]):
                errors.append(f"{entry['file']}: {k} must be YYYY-MM-DD")
            if m.get(k) != entry.get(k):
                errors.append(f"{entry['file']}: {k} differs from index.json")
        for d in DAYS:
            day = m.get("days", {}).get(d)
            if not day:
                errors.append(f"{entry['file']}: missing day {d}")
                continue
            for s in slots:
                if s not in day:
                    errors.append(f"{entry['file']}: {d} missing slot '{s}'")
                elif not any(day[s].get(k) for k in ("items", "mess_items", "room_items")):
                    errors.append(f"{entry['file']}: {d}/{s} has no items")
                text = json.dumps(day.get(s, {}))
                if "<" in text and ">" in text:
                    errors.append(f"{entry['file']}: {d}/{s} still has template placeholders")

    ranges = sorted((m["valid_from"], m["valid_to"], m["file"]) for m in index["menus"])
    for (a0, a1, af), (b0, b1, bf) in zip(ranges, ranges[1:]):
        if b0 <= a1:
            errors.append(f"{af} and {bf} overlap")

    if errors:
        print("Menu problems:\n  - " + "\n  - ".join(errors))
        sys.exit(1)
    print(f"OK: {len(index['menus'])} menu(s) valid")


if __name__ == "__main__":
    main()
