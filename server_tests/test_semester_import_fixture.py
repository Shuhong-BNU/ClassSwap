from __future__ import annotations

import unittest
import zipfile
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from server.backup import PortableBackupManager
from server.database import Database
from server.semester_import import SemesterImportService
from server.semester_templates import validate_template_zip


FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
EXPECTED_MEMBERS = {
    "template_manifest.json",
    "semesters.csv",
    "teachers.csv",
    "subjects.csv",
    "grades.csv",
    "teacher_capabilities.csv",
    "weekly_schedule.csv",
    "periods.csv",
    "school_calendar.csv",
    "blocked_slots.csv",
    "leave_requests.csv",
}


class SemesterImportFixtureTests(unittest.TestCase):
    def test_h1_and_h2_packages_are_independent_complete_and_valid(self) -> None:
        expected_semesters = (
            ("demo-2026-H1", "ClassSwap 2026 上半年演示学期", "2026-01-01", "2026-06-30"),
            ("demo-2026-H2", "ClassSwap 2026 下半年演示学期", "2026-09-01", "2027-01-30"),
        )
        for semester_id, semester_name, start_date, end_date in expected_semesters:
            package = FIXTURES / f"classswap-semester-import-{semester_id}.zip"
            self.assertTrue(package.is_file())
            with zipfile.ZipFile(package) as archive:
                self.assertEqual(set(archive.namelist()), EXPECTED_MEMBERS)
                self.assertTrue(all("/" not in name for name in archive.namelist()))
            result = validate_template_zip(package.read_bytes(), include_rows=True)
            self.assertTrue(result["ok"], result["issues"])
            self.assertEqual(result["rows"]["semesters.csv"], [{
                "semester_id": semester_id,
                "semester_name": semester_name,
                "start_date": start_date,
                "end_date": end_date,
                "notes": "ClassSwap 合成导入包",
            }])
            self.assertEqual(len(result["rows"]["weekly_schedule.csv"]), 168)
            self.assertEqual(len(result["rows"]["leave_requests.csv"]), 0)
            calendar = result["rows"]["school_calendar.csv"]
            if semester_id == "demo-2026-H1":
                self.assertEqual(calendar, [])
            else:
                self.assertEqual(len(calendar), 13)
                by_date = {row["date"]: row for row in calendar}
                self.assertEqual(by_date["2026-09-20"]["weekday_override"], "星期五")
                self.assertEqual(by_date["2026-09-25"]["description"], "中秋节假期")
                self.assertEqual(by_date["2026-10-07"]["day_type"], "holiday")
                self.assertEqual(by_date["2026-10-10"]["weekday_override"], "星期三")
                self.assertEqual(by_date["2027-01-01"]["description"], "元旦假期")

    def test_h1_package_can_import_without_reading_the_runtime_database(self) -> None:
        with TemporaryDirectory() as temporary:
            data_dir = Path(temporary)
            seed = json.loads((Path(__file__).resolve().parents[1] / "data" / "seed.json").read_text(encoding="utf-8"))
            seed["term"] = {
                "id": "2025-H2", "name": "2025年下半年", "status": "current",
                "startDate": "2025-09-01", "endDate": "2026-01-30", "isTechnicalDefault": True,
            }
            seed_path = data_dir / "independent-source-seed.json"
            seed_path.write_text(json.dumps(seed, ensure_ascii=False), encoding="utf-8")
            database = Database(data_dir / "classswap_demo.sqlite3", seed_path)
            database.initialize()
            service = SemesterImportService(database, PortableBackupManager(database.path))
            validated = service.validate_upload((FIXTURES / "classswap-semester-import-demo-2026-H1.zip").read_bytes())
            self.assertTrue(validated["ok"], validated["issues"])
            committed = service.commit(validated["import_job_id"], database.data_revision())
            self.assertFalse(committed["active"])
            self.assertEqual(database.active_semester_id(), "2025-H2")
            with database.read() as connection:
                self.assertEqual(connection.execute("SELECT COUNT(*) FROM weekly_courses WHERE semester_id='demo-2026-H1'").fetchone()[0], 168)


if __name__ == "__main__":
    unittest.main()
