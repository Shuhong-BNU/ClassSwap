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
    MIGRATIONS,
    apply_migrations,
)


ROOT = Path(__file__).resolve().parents[1]


class DatabaseTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.path = Path(self.temporary.name) / "nested" / "classswap_demo.sqlite3"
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

    def test_schema_four_upgrades_to_parent_scoped_resource_indexes(self) -> None:
        connection = sqlite3.connect(Path(self.temporary.name) / "schema-four.sqlite3")
        try:
            self.assertEqual(apply_migrations(connection, MIGRATIONS[:4]), 4)
            self.assertEqual(apply_migrations(connection), 5)
            self.assertEqual(apply_migrations(connection), 5)
            indexes = dict(connection.execute(
                "SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL"
            ))
            self.assertNotIn("plan_moves_target_slot", indexes)
            self.assertNotIn("schedule_version_moves_target_slot", indexes)
            self.assertEqual(
                " ".join(indexes["plan_moves_teacher_target_slot"].split()),
                "CREATE UNIQUE INDEX plan_moves_teacher_target_slot ON plan_moves(plan_id, teacher_id, to_date, to_period)",
            )
            self.assertEqual(
                " ".join(indexes["plan_moves_grade_target_slot"].split()),
                "CREATE UNIQUE INDEX plan_moves_grade_target_slot ON plan_moves(plan_id, grade_id, to_date, to_period)",
            )
            self.assertEqual(
                " ".join(indexes["schedule_version_moves_teacher_target_slot"].split()),
                "CREATE UNIQUE INDEX schedule_version_moves_teacher_target_slot ON schedule_version_moves(version_id, teacher_id, to_date, to_period)",
            )
            self.assertEqual(
                " ".join(indexes["schedule_version_moves_grade_target_slot"].split()),
                "CREATE UNIQUE INDEX schedule_version_moves_grade_target_slot ON schedule_version_moves(version_id, grade_id, to_date, to_period)",
            )
        finally:
            connection.close()

    def test_schema_five_indexes_do_not_conflict_across_parent_objects(self) -> None:
        self.database.initialize()
        with self.database.transaction() as connection:
            timestamp = "2026-07-24T00:00:00Z"
            connection.execute(
                "INSERT INTO leave_batches VALUES ('batch-index', 'demo-2026-H1', 'pending', '', '', ?, ?)",
                (timestamp, timestamp),
            )
            for plan_id in ("plan-a", "plan-b"):
                connection.execute(
                    "INSERT INTO plans(plan_id, semester_id, batch_id, status, score_summary_json, unresolved_json, reason, notes, created_at_utc, updated_at_utc, client_order, reverted) VALUES (?, 'demo-2026-H1', 'batch-index', 'draft', '{}', '[]', '', '', ?, ?, 0, 0)",
                    (plan_id, timestamp, timestamp),
                )
                connection.execute(
                    "INSERT INTO plan_moves VALUES (?, 0, ?, 'demo-course-001', 'teacher-01', '语文', '三年级', '2026-01-05', '第一节', '2026-01-05', '第二节')",
                    (plan_id, "occurrence-" + plan_id),
                )
            for version_id, number in (("version-a", "V101"), ("version-b", "V102")):
                connection.execute(
                    "INSERT INTO schedule_versions(version_id, semester_id, version_number, action_type, source_draft_id, reverted_version_id, reason, notes, state_snapshot_json, created_at_utc, leave_request_ids_json) VALUES (?, 'demo-2026-H1', ?, 'confirm', NULL, NULL, '', '', '{}', ?, '[]')",
                    (version_id, number, timestamp),
                )
                connection.execute(
                    "INSERT INTO schedule_version_moves VALUES (?, 0, ?, 'demo-course-001', 'teacher-01', '语文', '三年级', '2026-01-05', '第一节', '2026-01-05', '第二节')",
                    (version_id, "occurrence-" + version_id),
                )

    def test_schema_five_constraint_failure_rolls_back_without_rewriting_moves(self) -> None:
        connection = sqlite3.connect(Path(self.temporary.name) / "conflict.sqlite3")
        try:
            self.assertEqual(apply_migrations(connection, MIGRATIONS[:4]), 4)
            connection.execute("DROP INDEX plan_moves_target_slot")
            timestamp = "2026-07-24T00:00:00Z"
            connection.execute("INSERT INTO semesters VALUES ('S', 'S', '2026-01-01', '2026-12-31', 1, '')")
            connection.execute(
                "INSERT INTO leave_batches VALUES ('B', 'S', 'pending', '', '', ?, ?)",
                (timestamp, timestamp),
            )
            connection.execute(
                "INSERT INTO plans(plan_id, semester_id, batch_id, status, score_summary_json, unresolved_json, reason, notes, created_at_utc, updated_at_utc, client_order, reverted) VALUES ('P', 'S', 'B', 'draft', '{}', '[]', '', '', ?, ?, 0, 0)",
                (timestamp, timestamp),
            )
            rows = (
                ("P", 0, "O1", None, "T", "SUB1", "G1", "2026-01-01", "P1", "2026-01-02", "P2"),
                ("P", 1, "O2", None, "T", "SUB2", "G2", "2026-01-01", "P2", "2026-01-02", "P2"),
            )
            connection.executemany("INSERT INTO plan_moves VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
            connection.commit()
            with self.assertRaises(DatabaseCompatibilityError):
                apply_migrations(connection)
            self.assertEqual(connection.execute("SELECT MAX(schema_version) FROM schema_meta").fetchone()[0], 4)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM plan_moves").fetchone()[0], 2)
            self.assertIsNone(connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='index' AND name='plan_moves_teacher_target_slot'"
            ).fetchone())
        finally:
            connection.close()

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
        # SQLite's Python 3.9 binding exposes this multi-statement failure as
        # sqlite3.Warning; newer bindings use an Error subclass.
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
