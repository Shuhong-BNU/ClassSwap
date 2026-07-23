#!/usr/bin/env python3
"""Build deterministic synthetic ClassSwap semester-import packages.

The package is derived only from the versioned seed fixture in this repository;
it never reads a runtime SQLite database.  Run this script after intentionally
changing the seed schedule, then commit the regenerated ZIP with the script.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from server.semester_templates import build_template_zip


SEED_PATH = ROOT / "data" / "seed.json"
PACKAGES = (
    ("demo-2026-H1", "ClassSwap 2026 上半年演示学期", "2026-01-01", "2026-06-30"),
    ("demo-2026-H2", "ClassSwap 2026 下半年演示学期", "2026-09-01", "2027-01-30"),
)

H2_LEGAL_CALENDAR = (
    ("2026-09-20", "makeup_workday", "星期五", "国庆节调休补课"),
    ("2026-09-25", "holiday", "", "中秋节假期"),
    ("2026-10-01", "holiday", "", "国庆节假期"),
    ("2026-10-02", "holiday", "", "国庆节假期"),
    ("2026-10-03", "holiday", "", "国庆节假期"),
    ("2026-10-04", "holiday", "", "国庆节假期"),
    ("2026-10-05", "holiday", "", "国庆节假期"),
    ("2026-10-06", "holiday", "", "国庆节假期"),
    ("2026-10-07", "holiday", "", "国庆节假期"),
    ("2026-10-10", "makeup_workday", "星期三", "国庆节调休补课"),
    ("2027-01-01", "holiday", "", "元旦假期"),
    ("2027-01-02", "holiday", "", "元旦假期"),
    ("2027-01-03", "holiday", "", "元旦假期"),
)


def build_rows(seed: dict, semester_id: str, semester_name: str, start_date: str, end_date: str) -> dict[str, list[list[str]]]:
    capabilities = sorted({
        (course["teacher"], course["subject"], course["grade"])
        for course in seed["courses"]
    })
    return {
        "semesters.csv": [[semester_id, semester_name, start_date, end_date, "ClassSwap 合成导入包"]],
        "teachers.csv": [
            [teacher["id"], teacher["name"], "active" if teacher.get("active", True) else "inactive", ""]
            for teacher in seed["teachers"]
        ],
        "subjects.csv": [[subject, subject, "active", ""] for subject in seed["subjects"]],
        "grades.csv": [[grade, grade, str(index), "active", ""] for index, grade in enumerate(seed["grades"], start=1)],
        "teacher_capabilities.csv": [
            [semester_id, teacher_id, subject_id, grade_id, "1", ""]
            for teacher_id, subject_id, grade_id in capabilities
        ],
        "weekly_schedule.csv": [
            [
                semester_id, course["id"], course["weekday"], course["period"],
                course["grade"], course["teacher"], course["subject"], "active", "",
            ]
            for course in seed["courses"]
        ],
        "periods.csv": [
            [
                semester_id, period["id"], period["name"], period["startTime"], period["endTime"],
                "morning" if int(period["order"]) <= 4 else "afternoon", str(period["order"]),
                "1" if period.get("allowsOrdinaryCourse", True) else "0",
            ]
            for period in seed["periods"]
        ],
        "school_calendar.csv": [
            [semester_id, day, day_type, weekday_override, description, ""]
            for day, day_type, weekday_override, description in H2_LEGAL_CALENDAR
        ] if semester_id == "demo-2026-H2" else [],
        "blocked_slots.csv": [
            [semester_id, item["weekday"], item["period"], "ALL", item.get("label", "禁用时段"), "1"]
            for item in seed.get("unavailableSlots", [])
        ],
        "leave_requests.csv": [],
    }


def main() -> None:
    seed = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    fixtures = ROOT / "fixtures"
    fixtures.mkdir(parents=True, exist_ok=True)
    for semester_id, semester_name, start_date, end_date in PACKAGES:
        output_path = fixtures / f"classswap-semester-import-{semester_id}.zip"
        output_path.write_bytes(build_template_zip(build_rows(seed, semester_id, semester_name, start_date, end_date)))
        print(output_path)


if __name__ == "__main__":
    main()
