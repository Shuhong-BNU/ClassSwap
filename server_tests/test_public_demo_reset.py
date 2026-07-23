from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from server.database import Database
from tools.reset_public_demo import reset_public_baseline, reset_public_demo


ROOT = Path(__file__).resolve().parents[1]


class PublicDemoResetTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.data_dir = Path(self.temporary.name) / "runtime"
        self.database = Database(self.data_dir / "classswap_demo.sqlite3", ROOT / "data" / "seed.json")

    def _counts(self) -> dict[str, int]:
        with self.database.read() as connection:
            return {
                "semesters": connection.execute("SELECT COUNT(*) FROM semesters").fetchone()[0],
                "teachers": connection.execute("SELECT COUNT(*) FROM teachers").fetchone()[0],
                "subjects": connection.execute("SELECT COUNT(*) FROM subjects").fetchone()[0],
                "grades": connection.execute("SELECT COUNT(*) FROM grades").fetchone()[0],
                "courses": connection.execute("SELECT COUNT(*) FROM weekly_courses").fetchone()[0],
                "leaves": connection.execute("SELECT COUNT(*) FROM leave_items").fetchone()[0],
                "plans": connection.execute("SELECT COUNT(*) FROM plans").fetchone()[0],
                "versions": connection.execute("SELECT COUNT(*) FROM schedule_versions").fetchone()[0],
                "calendar": connection.execute("SELECT COUNT(*) FROM calendar_exceptions").fetchone()[0],
            }

    def _checks_are_clean(self) -> None:
        with self.database.read() as connection:
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_baseline_is_repeatable_and_contains_only_synthetic_h1(self) -> None:
        first = reset_public_baseline(self.data_dir, self.database)
        self.assertEqual(first["mode"], "synthetic-baseline")
        self.assertEqual(self.database.active_semester_id(), "demo-2026-H1")
        self.assertEqual(self._counts(), {
            "semesters": 1, "teachers": 17, "subjects": 14, "grades": 7, "courses": 168,
            "leaves": 0, "plans": 0, "versions": 0, "calendar": 0,
        })
        self._checks_are_clean()

        second = reset_public_baseline(self.data_dir, self.database)
        self.assertIsNotNone(second["backup_path"])
        self.assertEqual(self._counts()["courses"], 168)
        self._checks_are_clean()

    def test_demo_is_repeatable_and_retains_h2_calendar_and_history(self) -> None:
        first = reset_public_demo(self.data_dir, self.database)
        self.assertEqual(first["mode"], "synthetic-demo")
        self.assertEqual(self.database.active_semester_id(), "demo-2026-H2")
        self.assertEqual(self._counts(), {
            "semesters": 2, "teachers": 17, "subjects": 14, "grades": 7, "courses": 336,
            "leaves": 3, "plans": 3, "versions": 3, "calendar": 13,
        })
        self._checks_are_clean()

        second = reset_public_demo(self.data_dir, self.database)
        self.assertIsNotNone(second["backup_path"])
        self.assertEqual(self.database.active_semester_id(), "demo-2026-H2")
        self.assertEqual(self._counts()["versions"], 3)
        self._checks_are_clean()


if __name__ == "__main__":
    unittest.main()
