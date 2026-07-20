from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from server.database import Database
from server.migrations import (
    DatabaseCompatibilityError,
    LATEST_SCHEMA_VERSION,
    apply_migrations,
)


ROOT = Path(__file__).resolve().parents[1]


class DatabaseTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.path = Path(self.temporary.name) / "nested" / "course_scheduler.sqlite3"
        self.database = Database(self.path, ROOT / "data" / "seed.json")

    def test_first_start_initializes_schema_and_seed(self) -> None:
        version = self.database.initialize()
        self.assertEqual(version, LATEST_SCHEMA_VERSION)
        self.assertTrue(self.path.exists())
        with self.database.read() as connection:
            self.assertEqual(connection.execute("PRAGMA foreign_keys").fetchone()[0], 1)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM weekly_courses").fetchone()[0], 168)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM semesters WHERE is_active=1").fetchone()[0], 1)
            blocked = connection.execute(
                "SELECT reason FROM blocked_slots WHERE weekday='星期五' AND period='第五节'"
            ).fetchone()
            self.assertIsNotNone(blocked)
        self.assertEqual(self.database.data_revision(), 1)

    def test_sqlite_courses_match_canonical_seed_row_by_row(self) -> None:
        self.database.initialize()
        seed = json.loads((ROOT / "data" / "seed.json").read_text(encoding="utf-8"))
        expected = {
            item["id"]: {
                "teacher": item["teacher"],
                "subject": item["subject"],
                "grade": item["grade"],
                "weekday": item["weekday"],
                "period": item["period"],
            }
            for item in seed["courses"]
        }
        with self.database.read() as connection:
            rows = connection.execute(
                """
                SELECT course_id, teacher_id, subject_id, grade_id, weekday, period
                FROM weekly_courses
                WHERE semester_id = ?
                """,
                (seed["term"]["id"],),
            ).fetchall()
        actual = {
            row["course_id"]: {
                "teacher": row["teacher_id"],
                "subject": row["subject_id"],
                "grade": row["grade_id"],
                "weekday": row["weekday"],
                "period": row["period"],
            }
            for row in rows
        }
        self.assertEqual(actual, expected)

    def test_repeated_start_and_migration_are_idempotent(self) -> None:
        self.database.initialize()
        self.database.initialize()
        with self.database.read() as connection:
            self.assertEqual(
                connection.execute("SELECT COUNT(*) FROM schema_meta").fetchone()[0],
                LATEST_SCHEMA_VERSION,
            )
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM weekly_courses").fetchone()[0], 168)

    def test_transaction_rolls_back_all_changes(self) -> None:
        self.database.initialize()
        with self.assertRaises(RuntimeError):
            with self.database.transaction() as connection:
                connection.execute(
                    "INSERT INTO subjects VALUES ('rollback', 'rollback', 'active', '')"
                )
                raise RuntimeError("force rollback")
        with self.database.read() as connection:
            self.assertIsNone(
                connection.execute("SELECT 1 FROM subjects WHERE subject_id='rollback'").fetchone()
            )

    def test_failed_migration_rolls_back_schema(self) -> None:
        connection = sqlite3.connect(Path(self.temporary.name) / "failed.sqlite3")
        bad_migrations = ((1, "CREATE TABLE schema_meta(schema_version INTEGER PRIMARY KEY, applied_at_utc TEXT NOT NULL); CREATE TABLE marker(id INTEGER); INVALID SQL;"),)
        # SQLite's bundled driver raises Warning for this multi-statement
        # failure on Python 3.9 and ProgrammingError on newer runtimes.
        with self.assertRaises((sqlite3.Error, sqlite3.Warning)):
            apply_migrations(connection, bad_migrations)
        tables = [row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")]
        connection.close()
        self.assertNotIn("marker", tables)
        self.assertNotIn("schema_meta", tables)

    def test_unknown_existing_database_is_not_rebuilt(self) -> None:
        self.path.parent.mkdir(parents=True)
        connection = sqlite3.connect(self.path)
        connection.execute("CREATE TABLE unknown_user_data(id INTEGER)")
        connection.commit()
        connection.close()
        with self.assertRaises(DatabaseCompatibilityError):
            self.database.initialize()
        connection = sqlite3.connect(self.path)
        self.assertIsNotNone(
            connection.execute("SELECT name FROM sqlite_master WHERE name='unknown_user_data'").fetchone()
        )
        connection.close()

    def test_newer_schema_is_rejected_without_deletion(self) -> None:
        self.path.parent.mkdir(parents=True)
        connection = sqlite3.connect(self.path)
        connection.execute("CREATE TABLE schema_meta(schema_version INTEGER PRIMARY KEY, applied_at_utc TEXT NOT NULL)")
        connection.execute("INSERT INTO schema_meta VALUES (999, 'future')")
        connection.commit()
        connection.close()
        with self.assertRaises(DatabaseCompatibilityError):
            self.database.initialize()
        self.assertTrue(self.path.exists())


if __name__ == "__main__":
    unittest.main()
