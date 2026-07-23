"""Transactional semester import jobs built on the shared template validator."""

from __future__ import annotations

import json
import uuid
from datetime import date, timedelta
from pathlib import Path

from . import APPLICATION_VERSION
from .backup import PortableBackupManager
from .database import Database
from .migrations import utc_now
from .semester_templates import TEMPLATE_VERSION, build_template_zip, build_template_zip_from_text_files, validate_template_zip
from .state_store import RevisionConflictError, StateValidationError


class SemesterImportService:
    def __init__(self, database: Database, backup_manager: PortableBackupManager) -> None:
        self.database = database
        self.backup_manager = backup_manager
        self.import_dir = database.path.parent / "imports"
        self.backup_dir = database.path.parent / "backups"

    def validate_upload(self, source: bytes) -> dict:
        result = validate_template_zip(source)
        if not result["ok"]:
            return result
        job_id = "import-" + uuid.uuid4().hex
        self.import_dir.mkdir(parents=True, exist_ok=True)
        package_path = self.import_dir / f"{job_id}.zip"
        package_path.write_bytes(source)
        try:
            with self.database.transaction() as connection:
                connection.execute(
                    """
                    INSERT INTO import_jobs(
                        import_job_id, template_version, semester_id, status,
                        warnings_confirmed, source_summary_json, created_at_utc
                    ) VALUES (?, ?, NULL, 'validated', 0, ?, ?)
                    """,
                    (job_id, TEMPLATE_VERSION, json.dumps(result["summary"], ensure_ascii=False), utc_now()),
                )
                connection.executemany(
                    """
                    INSERT INTO import_files(import_job_id, filename, sha256, row_count)
                    VALUES (?, ?, ?, ?)
                    """,
                    [(job_id, item["filename"], item["sha256"], item["row_count"]) for item in result["files"]],
                )
        except Exception:
            package_path.unlink(missing_ok=True)
            raise
        return {**result, "import_job_id": job_id, "status": "validated"}

    def validate_files(self, files: dict[str, str]) -> dict:
        try:
            source = build_template_zip_from_text_files(files)
        except ValueError as error:
            raise StateValidationError(str(error)) from error
        return self.validate_upload(source)

    def copy_current(self, semester_info: dict) -> dict:
        for field in ("semester_id", "semester_name", "start_date", "end_date"):
            if not isinstance(semester_info.get(field), str) or not semester_info[field].strip():
                raise StateValidationError(f"{field} 不能为空。")
        semester_id = semester_info["semester_id"].strip()
        with self.database.read() as connection:
            active = connection.execute("SELECT semester_id FROM semesters WHERE is_active=1").fetchone()
            if not active:
                raise StateValidationError("当前没有可复制的活动学期。")
            source_id = active["semester_id"]
            teacher_ids = {
                row[0] for row in connection.execute(
                    """
                    SELECT teacher_id FROM weekly_courses WHERE semester_id=? AND status='active'
                    UNION SELECT teacher_id FROM teacher_capabilities WHERE semester_id=? AND enabled=1
                    """,
                    (source_id, source_id),
                )
            }
            subject_ids = {row[0] for row in connection.execute("SELECT subject_id FROM weekly_courses WHERE semester_id=? AND status='active' UNION SELECT subject_id FROM teacher_capabilities WHERE semester_id=? AND enabled=1", (source_id, source_id))}
            grade_ids = {row[0] for row in connection.execute("SELECT grade_id FROM weekly_courses WHERE semester_id=? AND status='active' UNION SELECT grade_id FROM teacher_capabilities WHERE semester_id=? AND enabled=1", (source_id, source_id))}
            rows = {
                "semesters.csv": [[semester_id, semester_info["semester_name"].strip(), semester_info["start_date"], semester_info["end_date"], "从当前学期复制基础主数据"]],
                "teachers.csv": [[row["teacher_id"], row["teacher_name"], row["status"], row["notes"]] for row in connection.execute("SELECT teacher_id, teacher_name, status, notes FROM teachers ORDER BY display_order, rowid") if row["teacher_id"] in teacher_ids],
                "subjects.csv": [[row["subject_id"], row["subject_name"], row["status"], row["notes"]] for row in connection.execute("SELECT * FROM subjects ORDER BY rowid") if row["subject_id"] in subject_ids],
                "grades.csv": [[row["grade_id"], row["grade_name"], str(row["sort_order"]), row["status"], row["notes"]] for row in connection.execute("SELECT * FROM grades ORDER BY sort_order") if row["grade_id"] in grade_ids],
                "teacher_capabilities.csv": [[semester_id, row["teacher_id"], row["subject_id"], row["grade_id"], str(row["enabled"]), row["notes"]] for row in connection.execute("SELECT * FROM teacher_capabilities WHERE semester_id=? ORDER BY teacher_id, subject_id, grade_id", (source_id,))],
                "weekly_schedule.csv": [[semester_id, row["course_id"], row["weekday"], row["period"], row["grade_id"], row["teacher_id"], row["subject_id"], row["status"], row["notes"]] for row in connection.execute("SELECT * FROM weekly_courses WHERE semester_id=? ORDER BY rowid", (source_id,))],
                "periods.csv": [[semester_id, row["period"], row["period_name"], row["start_time"], row["end_time"], row["continuous_group"], str(row["sort_order"]), str(row["enabled"])] for row in connection.execute("SELECT * FROM periods WHERE semester_id=? ORDER BY sort_order", (source_id,))],
                "school_calendar.csv": [],
                "blocked_slots.csv": [[semester_id, row["weekday"], row["period"], row["grade_id"], row["reason"], str(row["enabled"])] for row in connection.execute("SELECT * FROM blocked_slots WHERE semester_id=? ORDER BY weekday, period, grade_id", (source_id,))],
                "leave_requests.csv": [],
            }
        return self.validate_upload(build_template_zip(rows))

    def preview(self, job_id: str) -> dict:
        validation = self._validated_job(job_id, include_rows=True)
        rows = validation["rows"]
        semester = self._single_semester(rows)
        with self.database.read() as connection:
            existing = connection.execute(
                "SELECT semester_name, start_date, end_date, is_active FROM semesters WHERE semester_id=?",
                (semester["semester_id"],),
            ).fetchone()
            active = connection.execute(
                "SELECT semester_id, semester_name FROM semesters WHERE is_active=1"
            ).fetchone()
            current_teachers = {
                row["teacher_id"]: (row["teacher_name"], row["status"])
                for row in connection.execute("SELECT teacher_id, teacher_name, status FROM teachers")
            }
            current_subjects = {
                row["subject_id"]: (row["subject_name"], row["status"])
                for row in connection.execute("SELECT subject_id, subject_name, status FROM subjects")
            }
            current_grades = {
                row["grade_id"]: row["grade_name"]
                for row in connection.execute("SELECT grade_id, grade_name FROM grades")
            }
        counts = {filename.removesuffix(".csv"): len(items) for filename, items in rows.items()}
        differences = {
            "teachers": self._master_diff(rows["teachers.csv"], "teacher_id", "teacher_name", current_teachers),
            "subjects": self._master_diff(rows["subjects.csv"], "subject_id", "subject_name", current_subjects),
            "grades": self._master_diff(rows["grades.csv"], "grade_id", "grade_name", current_grades),
            "capabilities": len(rows["teacher_capabilities.csv"]),
            "weekly_courses": len(rows["weekly_schedule.csv"]),
            "teacher_conflicts": sum(item["error_code"] == "teacher_slot_conflict" for item in validation["issues"]),
            "grade_conflicts": sum(item["error_code"] == "grade_slot_conflict" for item in validation["issues"]),
            "periods": len(rows["periods.csv"]),
            "calendar_exceptions": len(rows["school_calendar.csv"]),
            "blocked_slots": len(rows["blocked_slots.csv"]),
            "leave_requests": len(rows.get("leave_requests.csv", [])),
        }
        return {
            "ok": True,
            "import_job_id": job_id,
            "status": "previewed",
            "semester": semester,
            "current_active_semester": dict(active) if active else None,
            "existing_target": dict(existing) if existing else None,
            "can_commit": existing is None,
            "counts": counts,
            "differences": differences,
            "issues": validation["issues"],
            "summary": validation["summary"],
        }

    @staticmethod
    def _master_diff(rows: list[dict], id_field: str, name_field: str, current: dict) -> dict:
        incoming = {row[id_field]: row for row in rows}
        added = [item_id for item_id in incoming if item_id not in current]
        modified = [
            item_id for item_id, row in incoming.items()
            if item_id in current and row[name_field] != (current[item_id][0] if isinstance(current[item_id], tuple) else current[item_id])
        ]
        inactive = [item_id for item_id, row in incoming.items() if row.get("status") == "inactive"]
        return {"added": added, "modified": modified, "inactive": inactive}

    def commit(self, job_id: str, expected_revision: int, confirm_warnings: bool = False) -> dict:
        validation = self._validated_job(job_id, include_rows=True)
        rows = validation["rows"]
        semester = self._single_semester(rows)
        warnings = [item for item in validation["issues"] if item["level"] == "warning"]
        if warnings and not confirm_warnings:
            raise StateValidationError("导入仍有警告，必须明确确认后才能提交。")
        backup_id = "backup-" + uuid.uuid4().hex
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        backup_path = self.backup_dir / f"before-semester-import-{backup_id}.zip"
        with self.database.exclusive():
            current = self.database.data_revision()
            if current != expected_revision:
                raise RevisionConflictError(current)
            manifest = self.backup_manager.export_package(backup_path)
            package_hash = _file_sha256(backup_path)
            try:
                with self.database.transaction() as connection:
                    self._check_revision(connection, expected_revision)
                    if connection.execute(
                        "SELECT 1 FROM semesters WHERE semester_id=?", (semester["semester_id"],)
                    ).fetchone():
                        raise StateValidationError("目标学期已存在，不能静默覆盖。")
                    self._insert_rows(connection, rows)
                    self._post_import_validate(connection, semester["semester_id"])
                    next_revision = expected_revision + 1
                    timestamp = utc_now()
                    connection.execute(
                        "UPDATE app_meta SET value=?, updated_at_utc=? WHERE key='data_revision'",
                        (str(next_revision), timestamp),
                    )
                    connection.execute(
                        """
                        INSERT INTO backups(
                            backup_id, filename, sha256, schema_version,
                            application_version, reason, created_at_utc
                        ) VALUES (?, ?, ?, ?, ?, 'before_semester_import', ?)
                        """,
                        (backup_id, str(backup_path.relative_to(self.database.path.parent)), package_hash, manifest["schema_version"], APPLICATION_VERSION, timestamp),
                    )
                    connection.execute(
                        """
                        UPDATE import_jobs
                        SET semester_id=?, status='committed', warnings_confirmed=?,
                            backup_id=?, completed_at_utc=?
                        WHERE import_job_id=?
                        """,
                        (semester["semester_id"], 1 if confirm_warnings else 0, backup_id, timestamp, job_id),
                    )
            except Exception:
                backup_path.unlink(missing_ok=True)
                raise
        return {
            "ok": True,
            "import_job_id": job_id,
            "status": "committed",
            "semester_id": semester["semester_id"],
            "active": False,
            "backup_id": backup_id,
            "data_revision": expected_revision + 1,
        }

    def activate(self, semester_id: str, expected_revision: int) -> dict:
        activation_id = "semester-activation-" + uuid.uuid4().hex
        with self.database.exclusive():
            backup_id, backup_path, manifest, package_hash = self._export_before_operation(
                expected_revision, "before_semester_activation"
            )
            try:
                with self.database.transaction() as connection:
                    self._check_revision(connection, expected_revision)
                    target = connection.execute(
                        "SELECT semester_id, semester_name FROM semesters WHERE semester_id=?", (semester_id,)
                    ).fetchone()
                    if not target:
                        raise StateValidationError("要激活的学期不存在。")
                    previous = connection.execute(
                        "SELECT semester_id, semester_name FROM semesters WHERE is_active=1"
                    ).fetchone()
                    if previous and previous["semester_id"] == semester_id:
                        raise StateValidationError("目标学期已经是当前活动学期。")
                    timestamp = utc_now()
                    connection.execute("UPDATE semesters SET is_active=0 WHERE is_active=1")
                    connection.execute("UPDATE semesters SET is_active=1 WHERE semester_id=?", (semester_id,))
                    if not connection.execute(
                        "SELECT 1 FROM schedule_versions WHERE semester_id=?", (semester_id,)
                    ).fetchone():
                        connection.execute(
                            """
                            INSERT INTO schedule_versions(
                                version_id, semester_id, version_number, action_type,
                                reason, notes, state_snapshot_json, created_at_utc
                            ) VALUES (?, ?, 'V1', 'initial', '新学期激活', '', '{}', ?)
                            """,
                            ("version-" + uuid.uuid4().hex, semester_id, timestamp),
                        )
                    next_revision = expected_revision + 1
                    self._record_backup(connection, backup_id, backup_path, package_hash, manifest, "before_semester_activation", timestamp)
                    if previous:
                        connection.execute(
                            """
                            INSERT INTO semester_activation_history(
                                activation_id, target_semester_id, previous_semester_id, status,
                                backup_id, activated_at_utc, activated_revision
                            ) VALUES (?, ?, ?, 'active', ?, ?, ?)
                            """,
                            (activation_id, semester_id, previous["semester_id"], backup_id, timestamp, next_revision),
                        )
                    self._set_revision(connection, next_revision, timestamp)
            except Exception:
                backup_path.unlink(missing_ok=True)
                raise
        snapshot = self._snapshot()
        return {
            **snapshot,
            "import_status": "activated",
            "backup_id": backup_id,
            "activation": self._activation_payload(activation_id) if previous else None,
        }

    def rollback_activation(self, activation_id: str, expected_revision: int) -> dict:
        if not isinstance(activation_id, str) or not activation_id.startswith("semester-activation-"):
            raise StateValidationError("activation_id 无效。")
        with self.database.exclusive():
            backup_id, backup_path, manifest, package_hash = self._export_before_operation(
                expected_revision, "before_semester_activation_rollback"
            )
            try:
                with self.database.transaction() as connection:
                    self._check_revision(connection, expected_revision)
                    activation = connection.execute(
                        """
                        SELECT history.activation_id, history.target_semester_id, history.previous_semester_id,
                               history.status, target.semester_name AS target_semester_name,
                               previous.semester_name AS previous_semester_name
                        FROM semester_activation_history history
                        JOIN semesters target ON target.semester_id=history.target_semester_id
                        JOIN semesters previous ON previous.semester_id=history.previous_semester_id
                        WHERE history.activation_id=?
                        """,
                        (activation_id,),
                    ).fetchone()
                    if not activation:
                        raise StateValidationError("找不到可撤回的学期激活记录。")
                    if activation["status"] != "active":
                        raise StateValidationError("这次激活已经撤回，不能重复撤回。")
                    active = connection.execute(
                        "SELECT semester_id FROM semesters WHERE is_active=1"
                    ).fetchone()
                    if not active or active["semester_id"] != activation["target_semester_id"]:
                        raise StateValidationError("当前活动学期已变化，不能安全撤回这次激活。")
                    timestamp = utc_now()
                    connection.execute("UPDATE semesters SET is_active=0 WHERE is_active=1")
                    connection.execute(
                        "UPDATE semesters SET is_active=1 WHERE semester_id=?",
                        (activation["previous_semester_id"],),
                    )
                    next_revision = expected_revision + 1
                    self._record_backup(connection, backup_id, backup_path, package_hash, manifest, "before_semester_activation_rollback", timestamp)
                    connection.execute(
                        """
                        UPDATE semester_activation_history
                        SET status='reverted', rollback_backup_id=?, reverted_at_utc=?, reverted_revision=?
                        WHERE activation_id=?
                        """,
                        (backup_id, timestamp, next_revision, activation_id),
                    )
                    self._set_revision(connection, next_revision, timestamp)
            except Exception:
                backup_path.unlink(missing_ok=True)
                raise
        snapshot = self._snapshot()
        return {
            **snapshot,
            "import_status": "activation_reverted",
            "backup_id": backup_id,
            "activation": self._activation_payload(activation_id),
        }

    def activation_status(self) -> dict:
        with self.database.read() as connection:
            row = connection.execute(
                """
                SELECT activation_id FROM semester_activation_history
                WHERE status='active'
                ORDER BY activated_at_utc DESC, rowid DESC LIMIT 1
                """
            ).fetchone()
            semesters = self._semester_summaries(connection)
        return {
            "ok": True,
            "activation": self._activation_payload(row["activation_id"]) if row else None,
            "semesters": semesters,
        }

    def delete_semester(self, semester_id: str, confirmation_semester_id: str, expected_revision: int) -> dict:
        if not isinstance(semester_id, str) or not semester_id:
            raise StateValidationError("semester_id 不能为空。")
        if confirmation_semester_id != semester_id:
            raise StateValidationError("请完整输入学期 ID 以确认删除。")
        with self.database.exclusive():
            backup_id, backup_path, manifest, package_hash = self._export_before_operation(
                expected_revision, "before_semester_delete"
            )
            try:
                with self.database.transaction() as connection:
                    self._check_revision(connection, expected_revision)
                    summaries = self._semester_summaries(connection, semester_id)
                    if not summaries:
                        raise StateValidationError("要删除的学期不存在。")
                    semester = summaries[0]
                    if semester["is_active"]:
                        raise StateValidationError("当前活动学期不能直接删除。")
                    if semester["has_business_history"]:
                        raise StateValidationError("该学期含请假、方案、版本或激活历史，不能删除；请保留或后续归档。")
                    self._delete_empty_semester_rows(connection, semester_id)
                    self._post_delete_validate(connection)
                    timestamp = utc_now()
                    next_revision = expected_revision + 1
                    self._record_backup(
                        connection, backup_id, backup_path, package_hash, manifest,
                        "before_semester_delete", timestamp,
                    )
                    self._set_revision(connection, next_revision, timestamp)
            except Exception:
                backup_path.unlink(missing_ok=True)
                raise
        return {
            "ok": True,
            "semester_id": semester_id,
            "backup_id": backup_id,
            "data_revision": expected_revision + 1,
        }

    def clear_all_semesters(self, expected_revision: int) -> dict:
        """Remove every term-scoped record from the isolated acceptance database."""
        with self.database.exclusive():
            backup_id, backup_path, manifest, package_hash = self._export_before_operation(
                expected_revision, "before_manual_test_semester_clear"
            )
            try:
                with self.database.transaction() as connection:
                    self._check_revision(connection, expected_revision)
                    self._delete_all_semester_rows(connection)
                    self._post_delete_validate(connection)
                    timestamp = utc_now()
                    next_revision = expected_revision + 1
                    self._record_backup(
                        connection, backup_id, backup_path, package_hash, manifest,
                        "before_manual_test_semester_clear", timestamp,
                    )
                    self._set_revision(connection, next_revision, timestamp)
            except Exception:
                backup_path.unlink(missing_ok=True)
                raise
        return {"ok": True, "backup_id": backup_id, "data_revision": expected_revision + 1}

    @staticmethod
    def _semester_summaries(connection, semester_id: str | None = None) -> list[dict]:
        where = "WHERE semesters.semester_id=?" if semester_id else ""
        parameters = (semester_id,) if semester_id else ()
        rows = connection.execute(
            f"""
            SELECT semesters.semester_id, semesters.semester_name, semesters.start_date,
                   semesters.end_date, semesters.is_active,
                   (SELECT COUNT(*) FROM weekly_courses WHERE semester_id=semesters.semester_id) AS base_course_count,
                   (SELECT COUNT(*) FROM leave_items items
                    JOIN leave_batches batches ON batches.batch_id=items.batch_id
                    WHERE batches.semester_id=semesters.semester_id) AS leave_count,
                   (SELECT COUNT(*) FROM plans WHERE semester_id=semesters.semester_id) AS plan_count,
                   (SELECT COUNT(*) FROM plans WHERE semester_id=semesters.semester_id AND status='draft') AS draft_count,
                   (SELECT COUNT(*) FROM plans WHERE semester_id=semesters.semester_id AND status='confirmed') AS confirmed_plan_count,
                   (SELECT COUNT(*) FROM schedule_versions WHERE semester_id=semesters.semester_id) AS version_count,
                   (SELECT COUNT(*) FROM semester_activation_history
                    WHERE target_semester_id=semesters.semester_id OR previous_semester_id=semesters.semester_id) AS activation_history_count,
                   (SELECT COUNT(*) FROM audit_events WHERE object_id=semesters.semester_id) AS audit_count,
                   (SELECT MAX(completed_at_utc) FROM import_jobs WHERE semester_id=semesters.semester_id AND status='committed') AS imported_at_utc
            FROM semesters
            {where}
            ORDER BY semesters.start_date, semesters.semester_id
            """,
            parameters,
        ).fetchall()
        summaries = []
        for row in rows:
            summary = dict(row)
            summary["is_active"] = bool(summary["is_active"])
            for key in (
                "base_course_count", "leave_count", "plan_count", "draft_count",
                "confirmed_plan_count", "version_count", "activation_history_count", "audit_count",
            ):
                summary[key] = int(summary[key])
            summary["has_business_history"] = any(
                summary[key] > 0
                for key in ("leave_count", "plan_count", "version_count", "activation_history_count")
            )
            summary["can_delete"] = not summary["is_active"] and not summary["has_business_history"]
            summaries.append(summary)
        return summaries

    @staticmethod
    def _delete_empty_semester_rows(connection, semester_id: str) -> None:
        for table in (
            "calendar_exceptions",
            "blocked_slots",
            "weekly_courses",
            "teacher_capabilities",
            "teacher_subject_overrides",
            "teacher_grade_overrides",
            "periods",
        ):
            connection.execute(f"DELETE FROM {table} WHERE semester_id=?", (semester_id,))
        connection.execute("DELETE FROM semesters WHERE semester_id=?", (semester_id,))

    @staticmethod
    def _delete_all_semester_rows(connection) -> None:
        for table in (
            "semester_activation_history",
            "schedule_version_moves",
            "schedule_versions",
            "plan_leave_items",
            "plan_moves",
            "plans",
            "leave_items",
            "leave_batches",
            "calendar_exceptions",
            "blocked_slots",
            "weekly_courses",
            "teacher_capabilities",
            "teacher_subject_overrides",
            "teacher_grade_overrides",
            "periods",
            "semesters",
        ):
            connection.execute(f"DELETE FROM {table}")

    @staticmethod
    def _post_delete_validate(connection) -> None:
        if connection.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise StateValidationError("删除后外键完整性校验失败。")
        if connection.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise StateValidationError("删除后数据库完整性校验失败。")

    def _export_before_operation(self, expected_revision: int, reason: str) -> tuple[str, Path, dict, str]:
        backup_id = "backup-" + uuid.uuid4().hex
        self.backup_dir.mkdir(parents=True, exist_ok=True)
        backup_path = self.backup_dir / f"{reason}-{backup_id}.zip"
        current = self.database.data_revision()
        if current != expected_revision:
            raise RevisionConflictError(current)
        manifest = self.backup_manager.export_package(backup_path)
        return backup_id, backup_path, manifest, _file_sha256(backup_path)

    def _activation_payload(self, activation_id: str) -> dict:
        with self.database.read() as connection:
            row = connection.execute(
                """
                SELECT history.activation_id, history.status, history.backup_id,
                       history.rollback_backup_id, history.activated_at_utc, history.reverted_at_utc,
                       target.semester_id AS target_semester_id, target.semester_name AS target_semester_name,
                       previous.semester_id AS previous_semester_id, previous.semester_name AS previous_semester_name
                FROM semester_activation_history history
                JOIN semesters target ON target.semester_id=history.target_semester_id
                JOIN semesters previous ON previous.semester_id=history.previous_semester_id
                WHERE history.activation_id=?
                """,
                (activation_id,),
            ).fetchone()
        if not row:
            raise StateValidationError("学期激活记录不存在。")
        return {
            "activation_id": row["activation_id"],
            "status": row["status"],
            "backup_id": row["backup_id"],
            "rollback_backup_id": row["rollback_backup_id"],
            "activated_at_utc": row["activated_at_utc"],
            "reverted_at_utc": row["reverted_at_utc"],
            "target_semester": {"semester_id": row["target_semester_id"], "semester_name": row["target_semester_name"]},
            "previous_semester": {"semester_id": row["previous_semester_id"], "semester_name": row["previous_semester_name"]},
        }

    def _record_backup(self, connection, backup_id: str, backup_path: Path, package_hash: str, manifest: dict, reason: str, timestamp: str) -> None:
        connection.execute(
            """
            INSERT INTO backups(
                backup_id, filename, sha256, schema_version,
                application_version, reason, created_at_utc
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (backup_id, str(backup_path.relative_to(self.database.path.parent)), package_hash, manifest["schema_version"], APPLICATION_VERSION, reason, timestamp),
        )

    @staticmethod
    def _set_revision(connection, revision: int, timestamp: str) -> None:
        connection.execute(
            "UPDATE app_meta SET value=?, updated_at_utc=? WHERE key='data_revision'",
            (str(revision), timestamp),
        )

    def _snapshot(self) -> dict:
        from .state_store import StateStore

        return StateStore(self.database).read_snapshot()

    def _validated_job(self, job_id: str, *, include_rows: bool) -> dict:
        if not isinstance(job_id, str) or not job_id.startswith("import-"):
            raise StateValidationError("import_job_id 无效。")
        with self.database.read() as connection:
            job = connection.execute(
                "SELECT status FROM import_jobs WHERE import_job_id=?", (job_id,)
            ).fetchone()
        if not job:
            raise StateValidationError("导入作业不存在。")
        if job["status"] not in {"validated", "committed"}:
            raise StateValidationError("导入作业状态不允许当前操作。")
        path = self.import_dir / f"{job_id}.zip"
        if not path.is_file():
            raise StateValidationError("导入作业源文件不存在。")
        result = validate_template_zip(path.read_bytes(), include_rows=include_rows)
        if not result["ok"]:
            raise StateValidationError("导入文件重新校验失败，现有数据未改变。")
        return result

    @staticmethod
    def _single_semester(rows: dict[str, list[dict]]) -> dict:
        semesters = rows.get("semesters.csv", [])
        if len(semesters) != 1:
            raise StateValidationError("每次导入必须且只能包含一个学期。")
        semester_id = semesters[0]["semester_id"]
        for filename, items in rows.items():
            for row in items:
                if "semester_id" in row and row["semester_id"] != semester_id:
                    raise StateValidationError(f"{filename} 包含其他学期的数据。")
        return semesters[0]

    @staticmethod
    def _check_revision(connection, expected: int) -> None:
        current = int(connection.execute(
            "SELECT value FROM app_meta WHERE key='data_revision'"
        ).fetchone()[0])
        if current != expected:
            raise RevisionConflictError(current)

    @staticmethod
    def _insert_rows(connection, rows: dict[str, list[dict]]) -> None:
        semester = rows["semesters.csv"][0]
        semester_id = semester["semester_id"]
        timestamp = utc_now()
        connection.execute(
            "INSERT INTO semesters VALUES (?, ?, ?, ?, 0, ?)",
            (semester_id, semester["semester_name"], semester["start_date"], semester["end_date"], semester["notes"]),
        )
        for order, row in enumerate(rows["teachers.csv"]):
            connection.execute(
                """
                INSERT INTO teachers(teacher_id, teacher_name, status, notes, created_at_utc, updated_at_utc, display_order)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(teacher_id) DO UPDATE SET
                    teacher_name=excluded.teacher_name, status=excluded.status,
                    notes=excluded.notes, updated_at_utc=excluded.updated_at_utc
                """,
                (row["teacher_id"], row["teacher_name"], row["status"], row["notes"], timestamp, timestamp, order),
            )
        for row in rows["subjects.csv"]:
            connection.execute(
                """
                INSERT INTO subjects VALUES (?, ?, ?, ?)
                ON CONFLICT(subject_id) DO UPDATE SET subject_name=excluded.subject_name,
                    status=excluded.status, notes=excluded.notes
                """,
                (row["subject_id"], row["subject_name"], row["status"], row["notes"]),
            )
        for row in rows["grades.csv"]:
            connection.execute(
                """
                INSERT INTO grades VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(grade_id) DO UPDATE SET grade_name=excluded.grade_name,
                    sort_order=excluded.sort_order, status=excluded.status, notes=excluded.notes
                """,
                (row["grade_id"], row["grade_name"], int(row["sort_order"]), row["status"], row["notes"]),
            )
        connection.executemany(
            "INSERT INTO periods VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [(semester_id, row["period_id"], row["period_name"], row["start_time"], row["end_time"], row["continuous_group"], int(row["sort_order"]), int(row["enabled"])) for row in rows["periods.csv"]],
        )
        connection.executemany(
            "INSERT INTO teacher_capabilities VALUES (?, ?, ?, ?, ?, ?)",
            [(semester_id, row["teacher_id"], row["subject_id"], row["grade_id"], int(row["enabled"]), row["notes"]) for row in rows["teacher_capabilities.csv"]],
        )
        connection.executemany(
            "INSERT INTO weekly_courses VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [(semester_id, row["course_id"], row["weekday"], row["period_id"], row["grade_id"], row["teacher_id"], row["subject_id"], row["status"], row["notes"]) for row in rows["weekly_schedule.csv"]],
        )
        connection.executemany(
            "INSERT INTO calendar_exceptions VALUES (?, ?, ?, ?, ?, ?)",
            [(semester_id, row["date"], row["day_type"], row["weekday_override"] or None, row["description"], row["notes"]) for row in rows["school_calendar.csv"]],
        )
        connection.executemany(
            "INSERT INTO blocked_slots VALUES (?, ?, ?, ?, ?, ?)",
            [(semester_id, row["weekday"], row["period_id"], row["grade_id"], row["reason"], int(row["enabled"])) for row in rows["blocked_slots.csv"]],
        )
        leaves = rows.get("leave_requests.csv", [])
        if leaves:
            batch_id = "import-batch-" + uuid.uuid4().hex
            connection.execute(
                "INSERT INTO leave_batches VALUES (?, ?, 'pending', '学期模板批量导入', '', ?, ?)",
                (batch_id, semester_id, timestamp, timestamp),
            )
            for order, row in enumerate(leaves):
                leave_id = row["leave_id"]
                affected = SemesterImportService._affected_for_leave(rows, row)
                connection.execute(
                    """
                    INSERT INTO leave_items(
                        leave_item_id, batch_id, external_leave_id, teacher_id,
                        start_datetime, end_datetime, status, reason, notes, created_at_utc,
                        start_date, start_period, end_date, end_period,
                        affected_occurrence_ids_json, affected_json, updated_at_utc, client_order
                    ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (leave_id, batch_id, leave_id, row["teacher_id"], f'{row["start_date"]}T00:00:00', f'{row["end_date"]}T23:59:59', row["reason"], row["notes"], timestamp, row["start_date"], row["start_period_id"], row["end_date"], row["end_period_id"], json.dumps([item["occurrenceId"] for item in affected], ensure_ascii=False), json.dumps(affected, ensure_ascii=False), timestamp, order),
                )

    @staticmethod
    def _post_import_validate(connection, semester_id: str) -> None:
        if connection.execute("PRAGMA foreign_key_check").fetchone():
            raise StateValidationError("导入后外键完整性校验失败。")
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise StateValidationError("导入后数据库完整性校验失败。")
        checks = (
            (
                """
                SELECT 1 FROM weekly_courses wc
                JOIN periods p ON p.semester_id=wc.semester_id AND p.period=wc.period
                WHERE wc.semester_id=? AND wc.status='active' AND p.enabled=0 LIMIT 1
                """,
                "导入后发现普通课程占用停用节次。",
            ),
            (
                """
                SELECT 1 FROM weekly_courses wc
                JOIN periods p ON p.semester_id=wc.semester_id AND p.period=wc.period
                WHERE wc.semester_id=? AND wc.status='active' AND wc.weekday='星期五'
                  AND (p.period='第五节' OR p.period_name='第五节' OR p.sort_order=5) LIMIT 1
                """,
                "导入后发现星期五第五节普通课程。",
            ),
            (
                """
                SELECT 1 FROM weekly_courses wc
                LEFT JOIN teacher_capabilities tc
                  ON tc.semester_id=wc.semester_id AND tc.teacher_id=wc.teacher_id
                 AND tc.subject_id=wc.subject_id AND tc.grade_id=wc.grade_id AND tc.enabled=1
                WHERE wc.semester_id=? AND wc.status='active' AND tc.teacher_id IS NULL LIMIT 1
                """,
                "导入后发现课程与教师能力不匹配。",
            ),
            (
                """
                SELECT 1 FROM weekly_courses wc
                JOIN blocked_slots bs
                  ON bs.semester_id=wc.semester_id AND bs.weekday=wc.weekday
                 AND bs.period=wc.period AND bs.enabled=1
                 AND (bs.grade_id='ALL' OR bs.grade_id=wc.grade_id)
                WHERE wc.semester_id=? AND wc.status='active' LIMIT 1
                """,
                "导入后发现课程与禁用时段冲突。",
            ),
            (
                """
                SELECT 1 FROM calendar_exceptions ce
                JOIN semesters s ON s.semester_id=ce.semester_id
                WHERE ce.semester_id=? AND (
                  ce.date<s.start_date OR ce.date>s.end_date OR
                  (ce.day_type='makeup_workday' AND ce.weekday_override IS NULL)
                ) LIMIT 1
                """,
                "导入后校历校验失败。",
            ),
        )
        for query, message in checks:
            if connection.execute(query, (semester_id,)).fetchone():
                raise StateValidationError(message)
        periods = list(connection.execute(
            "SELECT start_time, end_time FROM periods WHERE semester_id=? AND enabled=1 ORDER BY start_time",
            (semester_id,),
        ))
        if any(current["start_time"] < previous["end_time"] for previous, current in zip(periods, periods[1:])):
            raise StateValidationError("导入后节次时间重叠校验失败。")

    @staticmethod
    def _affected_for_leave(rows: dict[str, list[dict]], leave: dict) -> list[dict]:
        weekday_names = ("星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日")
        periods = sorted(rows["periods.csv"], key=lambda item: int(item["sort_order"]))
        period_order = {item["period_id"]: index for index, item in enumerate(periods)}
        enabled_periods = {item["period_id"] for item in periods if item["enabled"] == "1"}
        calendar = {item["date"]: item for item in rows["school_calendar.csv"]}
        blocked = {
            (item["weekday"], item["period_id"], item["grade_id"])
            for item in rows["blocked_slots.csv"]
            if item["enabled"] == "1"
        }
        courses = [
            item for item in rows["weekly_schedule.csv"]
            if item["status"] == "active" and item["teacher_id"] == leave["teacher_id"]
        ]
        current = date.fromisoformat(leave["start_date"])
        end = date.fromisoformat(leave["end_date"])
        affected: list[dict] = []
        while current <= end:
            date_text = current.isoformat()
            exception = calendar.get(date_text)
            if exception and exception["day_type"] in {"holiday", "no_class", "exam", "school_event"}:
                weekday = None
            elif exception and exception["weekday_override"]:
                weekday = exception["weekday_override"]
            else:
                weekday = weekday_names[current.weekday()] if current.weekday() < 5 else None
            if weekday:
                for course in courses:
                    order = period_order.get(course["period_id"], -1)
                    if course["weekday"] != weekday or course["period_id"] not in enabled_periods:
                        continue
                    if date_text == leave["start_date"] and order < period_order[leave["start_period_id"]]:
                        continue
                    if date_text == leave["end_date"] and order > period_order[leave["end_period_id"]]:
                        continue
                    if (weekday, course["period_id"], "ALL") in blocked or (weekday, course["period_id"], course["grade_id"]) in blocked:
                        continue
                    affected.append({
                        "occurrenceId": course["course_id"] + "@" + date_text,
                        "baseCourseId": course["course_id"],
                        "date": date_text,
                        "weekday": weekday,
                        "period": course["period_id"],
                        "teacher": course["teacher_id"],
                        "subject": course["subject_id"],
                        "grade": course["grade_id"],
                    })
            current += timedelta(days=1)
        return affected


def _file_sha256(path: Path) -> str:
    digest = __import__("hashlib").sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()
