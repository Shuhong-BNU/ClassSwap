#!/usr/bin/env python3
"""Generate deterministic, synthetic demonstration data for ClassSwap."""

from __future__ import annotations

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SEED_PATH = ROOT / "data" / "seed.json"
INITIAL_DATA_PATH = ROOT / "js" / "initial-data.js"

WEEKDAYS = ["星期一", "星期二", "星期三", "星期四", "星期五"]
PERIODS = [
    {"id": "第一节", "name": "第一节", "startTime": "08:20", "endTime": "09:00", "allowsOrdinaryCourse": True, "order": 1},
    {"id": "第二节", "name": "第二节", "startTime": "09:10", "endTime": "09:50", "allowsOrdinaryCourse": True, "order": 2},
    {"id": "第三节", "name": "第三节", "startTime": "10:00", "endTime": "10:40", "allowsOrdinaryCourse": True, "order": 3},
    {"id": "第四节", "name": "第四节", "startTime": "10:50", "endTime": "11:30", "allowsOrdinaryCourse": True, "order": 4},
    {"id": "第五节", "name": "第五节", "startTime": "14:00", "endTime": "14:40", "allowsOrdinaryCourse": True, "order": 5},
]
SUBJECTS = ["语文", "数学", "英语", "体育", "音乐", "美术", "信息技术", "科学", "道德与法治", "历史", "地理", "物理", "化学", "生物"]
GRADES = ["三年级", "四年级", "五年级", "六年级", "七年级", "八年级", "九年级"]


def build_seed() -> dict:
    teachers = [
        {
            "id": f"teacher-{index:02d}",
            "name": f"教师{index:02d}",
            "active": True,
            "additionalCapabilities": {"subjects": [], "grades": []},
        }
        for index in range(1, 18)
    ]
    slots = [
        (weekday, period["id"])
        for weekday in WEEKDAYS
        for period in PERIODS
        if not (weekday == "星期五" and period["id"] == "第五节")
    ]
    courses = []
    for grade_index, grade in enumerate(GRADES):
        for slot_index, (weekday, period) in enumerate(slots):
            teacher_index = (grade_index + slot_index * 7) % len(teachers)
            courses.append(
                {
                    "id": f"demo-course-{len(courses) + 1:03d}",
                    "teacher": teachers[teacher_index]["id"],
                    "subject": SUBJECTS[(grade_index * 3 + slot_index) % len(SUBJECTS)],
                    "grade": grade,
                    "weekday": weekday,
                    "period": period,
                }
            )
    return {
        "term": {
            "id": "demo-2026-H1",
            "name": "2026 演示学期",
            "status": "current",
            "startDate": "2026-01-01",
            "endDate": "2026-06-30",
            "isTechnicalDefault": True,
        },
        "weekdays": WEEKDAYS,
        "periods": PERIODS,
        "subjects": SUBJECTS,
        "grades": GRADES,
        "teachers": teachers,
        "courses": courses,
        "unavailableSlots": [{"weekday": "星期五", "period": "第五节", "label": "班会课"}],
        "seedVersion": "classswap-demo-1",
    }


def write_initial_data(seed: dict) -> None:
    payload = json.dumps(seed, ensure_ascii=False, indent=2)
    INITIAL_DATA_PATH.write_text(
        "// Generated from data/seed.json by tools/generate-initial-data.py.\n"
        "// Do not edit this derived file by hand.\n"
        "(function (app) {\n"
        "  'use strict';\n\n"
        f"  app.initialData = {payload};\n"
        "}(window.CourseScheduler));\n",
        encoding="utf-8",
    )


def main() -> None:
    seed = build_seed()
    if len(seed["courses"]) != 168:
        raise RuntimeError("The demonstration timetable must contain 168 courses.")
    SEED_PATH.write_text(json.dumps(seed, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_initial_data(seed)


if __name__ == "__main__":
    main()
