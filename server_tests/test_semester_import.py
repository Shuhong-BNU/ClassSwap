from __future__ import annotations

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from server.backup import PortableBackupManager
from server.database import Database
from server.semester_import import SemesterImportService
from server.semester_templates import build_template_zip
from server.state_store import RevisionConflictError, StateStore
from server.state_store import StateValidationError
from server_tests.test_semester_templates import make_package, mutate_csv, package_files


class SemesterImportTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = TemporaryDirectory()
        self.data_dir = Path(self.temporary.name)
        self.database = Database(self.data_dir / "classswap_demo.sqlite3")
        self.database.initialize()
        self.service = SemesterImportService(
            self.database, PortableBackupManager(self.database.path)
        )

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def validated_job(self, source: bytes | None = None) -> str:
        result = self.service.validate_upload(source or build_template_zip())
        self.assertTrue(result["ok"], result["issues"])
        return result["import_job_id"]

    def test_validate_and_preview_do_not_change_active_state_or_revision(self) -> None:
        before = self.database.data_revision()
        job_id = self.validated_job()
        preview = self.service.preview(job_id)
        self.assertTrue(preview["can_commit"])
        self.assertEqual(preview["semester"]["semester_id"], "demo-2026-H2")
        self.assertEqual(preview["current_active_semester"]["semester_id"], "demo-2026-H1")
        self.assertEqual(self.database.data_revision(), before)
        self.assertEqual(self.database.active_semester_id(), "demo-2026-H1")

    def test_individual_csv_uploads_use_same_validator(self) -> None:
        files = package_files(build_template_zip())
        text_files = {
            name: content.decode("utf-8-sig")
            for name, content in files.items()
            if name.endswith(".csv")
        }
        result = self.service.validate_files(text_files)
        self.assertTrue(result["ok"], result["issues"])
        self.assertEqual(self.service.preview(result["import_job_id"])["counts"]["weekly_schedule"], 1)

    def test_copy_current_master_data_creates_valid_inactive_import_job(self) -> None:
        result = self.service.copy_current({
            "semester_id": "2027-H1",
            "semester_name": "2027年上半年",
            "start_date": "2027-02-01",
            "end_date": "2027-06-30",
        })
        self.assertTrue(result["ok"], result["issues"])
        preview = self.service.preview(result["import_job_id"])
        self.assertEqual(preview["counts"]["weekly_schedule"], 168)
        self.assertEqual(preview["counts"]["periods"], 5)
        committed = self.service.commit(result["import_job_id"], self.database.data_revision())
        self.assertFalse(committed["active"])
        self.assertEqual(self.database.active_semester_id(), "demo-2026-H1")

    def test_commit_creates_backup_and_inactive_semester_without_deleting_old_data(self) -> None:
        with self.database.transaction() as connection:
            connection.execute(
                """
                INSERT INTO schedule_versions(
                    version_id, semester_id, version_number, action_type,
                    reason, notes, state_snapshot_json, created_at_utc
                ) VALUES ('old-version', 'demo-2026-H1', 'V1', 'initial', '', '', '{}', '2026-01-01T00:00:00Z')
                """
            )
        job_id = self.validated_job()
        result = self.service.commit(job_id, self.database.data_revision())
        self.assertEqual(result["status"], "committed")
        self.assertFalse(result["active"])
        self.assertEqual(self.database.active_semester_id(), "demo-2026-H1")
        with self.database.read() as connection:
            semester = connection.execute(
                "SELECT is_active FROM semesters WHERE semester_id='demo-2026-H2'"
            ).fetchone()
            self.assertEqual(semester["is_active"], 0)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM weekly_courses WHERE semester_id='demo-2026-H1'").fetchone()[0], 168)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM schedule_versions WHERE version_id='old-version'").fetchone()[0], 1)
            backup = connection.execute("SELECT filename, reason FROM backups WHERE backup_id=?", (result["backup_id"],)).fetchone()
            self.assertEqual(backup["reason"], "before_semester_import")
            self.assertTrue((self.data_dir / backup["filename"]).is_file())

    def test_activate_is_separate_and_projects_calendar_periods_blocks_and_courses(self) -> None:
        job_id = self.validated_job()
        committed = self.service.commit(job_id, self.database.data_revision())
        snapshot = self.service.activate("demo-2026-H2", committed["data_revision"])
        self.assertEqual(self.database.active_semester_id(), "demo-2026-H2")
        self.assertEqual(snapshot["model_data"]["term"]["id"], "demo-2026-H2")
        self.assertEqual(snapshot["model_data"]["periods"][0]["id"], "P1")
        self.assertEqual(snapshot["model_data"]["courses"][0]["id"], "C001")
        self.assertEqual(snapshot["model_data"]["termTeacherIds"], [f"teacher-{index:02d}" for index in range(1, 18)])
        self.assertEqual([teacher["id"] for teacher in snapshot["model_data"]["teachers"]], [f"teacher-{index:02d}" for index in range(1, 18)])
        self.assertEqual(snapshot["model_data"]["subjects"], ["S001"])
        self.assertEqual(snapshot["model_data"]["grades"], ["G01"])
        self.assertEqual(snapshot["model_data"]["subjectNames"], {"S001": "数学"})
        self.assertEqual(snapshot["model_data"]["gradeNames"], {"G01": "一年级"})
        self.assertEqual(snapshot["state"]["versions"][0]["actionType"], "initial")
        round_trip = StateStore(self.database).write_state(
            snapshot["data_revision"],
            snapshot["state"],
            snapshot["active_leave_batch"],
            snapshot["generated_plans"],
        )
        self.assertEqual(round_trip["state"]["versions"][0]["actionType"], "initial")
        self.assertEqual(snapshot["model_data"]["calendarExceptions"][0]["dayType"], "holiday")
        self.assertEqual(snapshot["model_data"]["unavailableSlots"][0]["label"], "固定禁用时段")
        with self.database.read() as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM semesters").fetchone()[0], 2)
            self.assertEqual(connection.execute("SELECT is_active FROM semesters WHERE semester_id='demo-2026-H1'").fetchone()[0], 0)

    def test_activation_can_be_reverted_without_deleting_the_new_semester(self) -> None:
        job_id = self.validated_job()
        committed = self.service.commit(job_id, self.database.data_revision())
        activated = self.service.activate("demo-2026-H2", committed["data_revision"])
        activation = activated["activation"]
        self.assertEqual(activation["previous_semester"]["semester_id"], "demo-2026-H1")
        self.assertEqual(activation["target_semester"]["semester_id"], "demo-2026-H2")
        self.assertEqual(self.database.active_semester_id(), "demo-2026-H2")
        reverted = self.service.rollback_activation(activation["activation_id"], activated["data_revision"])
        self.assertEqual(reverted["activation"]["status"], "reverted")
        self.assertEqual(self.database.active_semester_id(), "demo-2026-H1")
        with self.database.read() as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM semesters WHERE is_active=1").fetchone()[0], 1)
            self.assertEqual(connection.execute("SELECT is_active FROM semesters WHERE semester_id='demo-2026-H2'").fetchone()[0], 0)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM weekly_courses WHERE semester_id='demo-2026-H2'").fetchone()[0], 1)
            reasons = {row[0] for row in connection.execute("SELECT reason FROM backups")}
            self.assertTrue({"before_semester_activation", "before_semester_activation_rollback"}.issubset(reasons))

    def test_stale_revision_rejects_commit_and_activation(self) -> None:
        job_id = self.validated_job()
        with self.assertRaises(RevisionConflictError):
            self.service.commit(job_id, 0)
        committed = self.service.commit(job_id, self.database.data_revision())
        with self.assertRaises(RevisionConflictError):
            self.service.activate("demo-2026-H2", committed["data_revision"] - 1)
        self.assertEqual(self.database.active_semester_id(), "demo-2026-H1")

    def test_warning_requires_explicit_confirmation(self) -> None:
        files = package_files(build_template_zip())
        files.pop("leave_requests.csv")
        result = self.service.validate_upload(make_package(files))
        self.assertTrue(result["ok"])
        self.assertEqual(result["summary"]["warnings"], 1)
        with self.assertRaisesRegex(StateValidationError, "警告"):
            self.service.commit(result["import_job_id"], self.database.data_revision(), False)
        committed = self.service.commit(result["import_job_id"], self.database.data_revision(), True)
        self.assertEqual(committed["status"], "committed")

    def test_import_failure_rolls_back_all_rows_and_revision(self) -> None:
        job_id = self.validated_job()
        before = self.database.data_revision()

        def partial_then_fail(connection, rows) -> None:
            semester = rows["semesters.csv"][0]
            connection.execute(
                "INSERT INTO semesters VALUES (?, ?, ?, ?, 0, '')",
                (semester["semester_id"], semester["semester_name"], semester["start_date"], semester["end_date"]),
            )
            raise RuntimeError("injected import failure")

        with patch.object(self.service, "_insert_rows", side_effect=partial_then_fail):
            with self.assertRaisesRegex(RuntimeError, "injected"):
                self.service.commit(job_id, before)
        self.assertEqual(self.database.data_revision(), before)
        with self.database.read() as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM semesters WHERE semester_id='demo-2026-H2'").fetchone()[0], 0)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM backups WHERE reason='before_semester_import'").fetchone()[0], 0)

    def test_optional_batch_leave_requests_are_imported_for_new_semester(self) -> None:
        source = mutate_csv(
            build_template_zip(),
            "leave_requests.csv",
            lambda rows: rows.append(["demo-2026-H2", "L001", "teacher-01", "2026-09-07", "P1", "2026-09-07", "P1", "培训", "批量导入"]),
        )
        job_id = self.validated_job(source)
        committed = self.service.commit(job_id, self.database.data_revision())
        self.service.activate("demo-2026-H2", committed["data_revision"])
        with self.database.read() as connection:
            leave = connection.execute("SELECT external_leave_id, start_period, reason, affected_occurrence_ids_json FROM leave_items WHERE external_leave_id='L001'").fetchone()
            self.assertEqual(leave["external_leave_id"], "L001")
            self.assertEqual(leave["start_period"], "P1")
            self.assertEqual(leave["reason"], "培训")
            self.assertEqual(json.loads(leave["affected_occurrence_ids_json"]), ["C001@2026-09-07"])


if __name__ == "__main__":
    unittest.main()
