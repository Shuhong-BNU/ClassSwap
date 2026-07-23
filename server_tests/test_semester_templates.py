from __future__ import annotations

import csv
import io
import json
import threading
import unittest
import urllib.request
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

from server.app import create_server
from server.database import Database
from server.semester_templates import (
    SPECS,
    build_blank_template_zip,
    build_current_semester_reference_zip,
    build_template_zip,
    validate_template_zip,
)


def package_files(source: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def make_package(files: dict[str, bytes]) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return output.getvalue()


def csv_rows(content: bytes) -> list[list[str]]:
    return list(csv.reader(io.StringIO(content.decode("utf-8-sig"))))


def csv_bytes(rows: list[list[str]], *, bom: bool = True) -> bytes:
    output = io.StringIO(newline="")
    csv.writer(output, lineterminator="\n").writerows(rows)
    return output.getvalue().encode("utf-8-sig" if bom else "utf-8")


def mutate_csv(source: bytes, filename: str, callback) -> bytes:
    files = package_files(source)
    rows = csv_rows(files[filename])
    callback(rows)
    files[filename] = csv_bytes(rows)
    return make_package(files)


def codes(result: dict) -> set[str]:
    return {issue["error_code"] for issue in result["issues"]}


class SemesterTemplateTests(unittest.TestCase):
    def test_blank_template_is_header_only_and_revalidates(self) -> None:
        source = build_blank_template_zip()
        files = package_files(source)
        manifest = json.loads(files["template_manifest.json"].decode("utf-8"))
        self.assertEqual(set(files), {"template_manifest.json", *(spec.filename for spec in SPECS)})
        self.assertEqual(manifest["package_mode"], "blank")
        self.assertTrue(manifest["contains_base_schedule_only"])
        self.assertFalse(manifest["contains_operational_history"])
        for spec in SPECS:
            self.assertEqual(csv_rows(files[spec.filename]), [list(spec.columns)])
        self.assertTrue(validate_template_zip(source)["ok"])

    def test_current_semester_reference_uses_sqlite_base_data_and_effective_capabilities(self) -> None:
        with TemporaryDirectory() as temporary:
            database = Database(Path(temporary) / "scheduler.sqlite3")
            database.initialize()
            with database.transaction() as connection:
                teacher = connection.execute(
                    "SELECT teacher_id, subject_id, grade_id FROM teacher_capabilities WHERE semester_id='demo-2026-H1' ORDER BY rowid LIMIT 1"
                ).fetchone()
                subject_id = connection.execute(
                    "SELECT subject_id FROM subjects WHERE subject_id<>? ORDER BY rowid LIMIT 1",
                    (teacher["subject_id"],),
                ).fetchone()[0]
                grade_id = connection.execute(
                    "SELECT grade_id FROM grades WHERE grade_id<>? ORDER BY sort_order LIMIT 1",
                    (teacher["grade_id"],),
                ).fetchone()[0]
                connection.execute(
                    "INSERT INTO teacher_subject_overrides VALUES ('demo-2026-H1', ?, ?, 1, '学科范围')",
                    (teacher["teacher_id"], subject_id),
                )
                connection.execute(
                    "INSERT INTO teacher_grade_overrides VALUES ('demo-2026-H1', ?, ?, 1, '年级范围')",
                    (teacher["teacher_id"], grade_id),
                )
                connection.execute(
                    "INSERT INTO calendar_exceptions VALUES ('demo-2026-H1', '2026-02-16', 'holiday', NULL, '测试校历', '')"
                )
                connection.execute(
                    """
                    INSERT INTO schedule_versions(
                        version_id, semester_id, version_number, action_type,
                        source_draft_id, reverted_version_id, reason, notes,
                        state_snapshot_json, created_at_utc
                    ) VALUES ('version-export-test', 'demo-2026-H1', 'V-export', 'confirm', NULL, NULL, '', '', '{}', '2026-01-01T00:00:00Z')
                    """
                )
                connection.execute(
                    """
                    INSERT INTO schedule_version_moves(
                        version_id, sequence, occurrence_id, base_course_id,
                        teacher_id, subject_id, grade_id, from_date, from_period,
                        to_date, to_period
                    ) VALUES ('version-export-test', 1, 'C001@2026-01-05', 'C001', ?, '不应导出', ?, '2026-01-05', '第一节', '2026-01-06', '第二节')
                    """,
                    (teacher["teacher_id"], teacher["grade_id"]),
                )
            source, semester_id = build_current_semester_reference_zip(database)
            files = package_files(source)
            manifest = json.loads(files["template_manifest.json"].decode("utf-8"))
            self.assertEqual(set(files), {"template_manifest.json", *(spec.filename for spec in SPECS)})
            self.assertEqual(semester_id, "demo-2026-H1")
            self.assertEqual(manifest["package_mode"], "current_semester_reference")
            self.assertEqual(manifest["source_semester_id"], semester_id)
            self.assertTrue(manifest["generated_at_utc"].endswith("Z"))
            self.assertTrue(manifest["contains_base_schedule_only"])
            self.assertFalse(manifest["contains_operational_history"])
            self.assertTrue(validate_template_zip(source)["ok"])

            rows = {name: csv_rows(content)[1:] for name, content in files.items() if name.endswith(".csv")}
            with database.read() as connection:
                expected_counts = {
                    "teachers.csv": connection.execute("SELECT COUNT(*) FROM teachers").fetchone()[0],
                    "subjects.csv": connection.execute("SELECT COUNT(*) FROM subjects").fetchone()[0],
                    "grades.csv": connection.execute("SELECT COUNT(*) FROM grades").fetchone()[0],
                    "weekly_schedule.csv": connection.execute("SELECT COUNT(*) FROM weekly_courses WHERE semester_id=?", (semester_id,)).fetchone()[0],
                    "periods.csv": connection.execute("SELECT COUNT(*) FROM periods WHERE semester_id=?", (semester_id,)).fetchone()[0],
                    "school_calendar.csv": connection.execute("SELECT COUNT(*) FROM calendar_exceptions WHERE semester_id=?", (semester_id,)).fetchone()[0],
                    "blocked_slots.csv": connection.execute("SELECT COUNT(*) FROM blocked_slots WHERE semester_id=?", (semester_id,)).fetchone()[0],
                }
                expected_capability_sets: dict[str, dict[str, set[str]]] = {}
                for row in connection.execute(
                    "SELECT teacher_id, subject_id, grade_id FROM teacher_capabilities WHERE semester_id=? AND enabled=1",
                    (semester_id,),
                ):
                    record = expected_capability_sets.setdefault(row["teacher_id"], {"subjects": set(), "grades": set()})
                    record["subjects"].add(row["subject_id"])
                    record["grades"].add(row["grade_id"])
                for table, field, group in (
                    ("teacher_subject_overrides", "subject_id", "subjects"),
                    ("teacher_grade_overrides", "grade_id", "grades"),
                ):
                    for row in connection.execute(
                        f"SELECT teacher_id, {field} FROM {table} WHERE semester_id=? AND enabled=1",
                        (semester_id,),
                    ):
                        expected_capability_sets.setdefault(row["teacher_id"], {"subjects": set(), "grades": set()})[group].add(row[field])
                expected_capabilities = {
                    (teacher_id, subject, grade)
                    for teacher_id, values in expected_capability_sets.items()
                    for subject in values["subjects"]
                    for grade in values["grades"]
                }
            for filename, count in expected_counts.items():
                self.assertEqual(len(rows[filename]), count, filename)
            self.assertEqual(len(rows["weekly_schedule.csv"]), 168)
            self.assertEqual(rows["leave_requests.csv"], [])
            self.assertTrue(any(row[1:3] == ["星期五", "第五节"] for row in rows["blocked_slots.csv"]))
            self.assertFalse(any("不应导出" in field for data_rows in rows.values() for row in data_rows for field in row))
            capabilities = {tuple(row[1:4]) for row in rows["teacher_capabilities.csv"]}
            self.assertEqual(capabilities, expected_capabilities)
            self.assertIn((teacher["teacher_id"], subject_id, teacher["grade_id"]), capabilities)
            self.assertIn((teacher["teacher_id"], teacher["subject_id"], grade_id), capabilities)
            self.assertIn((teacher["teacher_id"], subject_id, grade_id), capabilities)
            self.assertEqual(len(capabilities), len(rows["teacher_capabilities.csv"]))

    def test_generated_zip_has_all_templates_and_revalidates(self) -> None:
        source = build_template_zip()
        result = validate_template_zip(source, include_rows=True)
        self.assertTrue(result["ok"], result["issues"])
        self.assertEqual(result["summary"], {"files": 10, "rows": 9, "errors": 0, "warnings": 0})
        self.assertEqual(result["rows"]["teachers.csv"][0]["teacher_name"], "教师01")

    def test_template_download_endpoints_return_revalidatable_zip(self) -> None:
        with TemporaryDirectory() as temporary:
            server = create_server("127.0.0.1", 0, Path(temporary))
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                port = server.server_address[1]
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/templates/blank") as response:
                    self.assertEqual(response.headers.get_content_type(), "application/zip")
                    self.assertIn("classswap-blank-semester-template-v1.zip", response.headers["Content-Disposition"])
                    self.assertTrue(validate_template_zip(response.read())["ok"])
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/templates/current-semester") as response:
                    self.assertEqual(response.headers.get_content_type(), "application/zip")
                    self.assertIn("classswap-current-semester-template-demo-2026-H1.zip", response.headers["Content-Disposition"])
                    self.assertTrue(validate_template_zip(response.read())["ok"])
            finally:
                server.shutdown()
                server.server_close()
                thread.join(timeout=2)

    def test_missing_file_and_column_are_reported(self) -> None:
        files = package_files(build_template_zip())
        files.pop("subjects.csv")
        rows = csv_rows(files["teachers.csv"])
        rows[0].remove("teacher_name")
        rows[1].pop(1)
        files["teachers.csv"] = csv_bytes(rows)
        result = validate_template_zip(make_package(files))
        self.assertFalse(result["ok"])
        self.assertTrue({"missing_file", "missing_column"}.issubset(codes(result)))

    def test_every_csv_template_reports_its_missing_column(self) -> None:
        for filename in [name for name in package_files(build_template_zip()) if name.endswith(".csv")]:
            with self.subTest(filename=filename):
                files = package_files(build_template_zip())
                rows = csv_rows(files[filename])
                removed = rows[0].pop(0)
                if len(rows) > 1 and rows[1]:
                    rows[1].pop(0)
                files[filename] = csv_bytes(rows)
                result = validate_template_zip(make_package(files))
                self.assertTrue(any(issue["file"] == filename and issue["field"] == removed and issue["error_code"] == "missing_column" for issue in result["issues"]))

    def test_required_empty_value_reports_row_and_field(self) -> None:
        source = mutate_csv(build_template_zip(), "teachers.csv", lambda rows: rows[1].__setitem__(1, ""))
        result = validate_template_zip(source)
        issue = next(issue for issue in result["issues"] if issue["error_code"] == "required_value_missing")
        self.assertEqual((issue["file"], issue["row"], issue["field"]), ("teachers.csv", 2, "teacher_name"))

    def test_duplicate_primary_record_is_rejected(self) -> None:
        source = mutate_csv(build_template_zip(), "teachers.csv", lambda rows: rows.append(rows[1].copy()))
        result = validate_template_zip(source)
        self.assertIn("duplicate_key", codes(result))

    def test_unknown_reference_is_rejected(self) -> None:
        source = mutate_csv(build_template_zip(), "weekly_schedule.csv", lambda rows: rows[1].__setitem__(5, "UNKNOWN"))
        result = validate_template_zip(source)
        issue = next(issue for issue in result["issues"] if issue["error_code"] == "unknown_reference" and issue["field"] == "teacher_id")
        self.assertEqual(issue["value"], "UNKNOWN")

    def test_teacher_and_grade_slot_conflicts_are_rejected(self) -> None:
        def add_conflicts(rows: list[list[str]]) -> None:
            teacher_conflict = rows[1].copy()
            teacher_conflict[1] = "C002"
            grade_conflict = rows[1].copy()
            grade_conflict[1] = "C003"
            rows.extend((teacher_conflict, grade_conflict))

        result = validate_template_zip(mutate_csv(build_template_zip(), "weekly_schedule.csv", add_conflicts))
        self.assertTrue({"teacher_slot_conflict", "grade_slot_conflict"}.issubset(codes(result)))

    def test_invalid_and_overlapping_period_times_are_rejected(self) -> None:
        def add_periods(rows: list[list[str]]) -> None:
            rows[1][3] = "8:20"
            rows.append(["demo-2026-H2", "P2", "第二节", "08:50", "09:40", "morning", "2", "1"])

        result = validate_template_zip(mutate_csv(build_template_zip(), "periods.csv", add_periods))
        self.assertIn("invalid_time", codes(result))

        def overlap(rows: list[list[str]]) -> None:
            rows.append(["demo-2026-H2", "P2", "第二节", "08:50", "09:40", "morning", "2", "1"])

        overlap_result = validate_template_zip(mutate_csv(build_template_zip(), "periods.csv", overlap))
        self.assertIn("period_time_conflict", codes(overlap_result))

    def test_disabled_and_blocked_course_slots_are_rejected(self) -> None:
        disabled = mutate_csv(build_template_zip(), "periods.csv", lambda rows: rows[1].__setitem__(7, "0"))
        self.assertIn("disabled_period_course", codes(validate_template_zip(disabled)))

        def block_monday(rows: list[list[str]]) -> None:
            rows[1][1] = "星期一"

        blocked = mutate_csv(build_template_zip(), "blocked_slots.csv", block_monday)
        self.assertIn("blocked_course_conflict", codes(validate_template_zip(blocked)))

    def test_utf8_bom_and_chinese_content_are_supported(self) -> None:
        files = package_files(build_template_zip())
        rows = csv_rows(files["teachers.csv"])
        rows[1][1] = "teacher-07（示例）"
        files["teachers.csv"] = csv_bytes(rows, bom=True)
        result = validate_template_zip(make_package(files), include_rows=True)
        self.assertTrue(result["ok"], result["issues"])
        self.assertEqual(result["rows"]["teachers.csv"][0]["teacher_name"], "teacher-07（示例）")

        files["teachers.csv"] = csv_bytes(rows, bom=False)
        without_bom = validate_template_zip(make_package(files), include_rows=True)
        self.assertTrue(without_bom["ok"], without_bom["issues"])
        self.assertEqual(without_bom["rows"]["teachers.csv"][0]["teacher_name"], "teacher-07（示例）")

    def test_frozen_meeting_capability_calendar_and_leave_rules(self) -> None:
        def friday_fifth(rows: list[list[str]]) -> None:
            rows[1][2] = "星期五"
            rows[1][3] = "第五节"

        source = mutate_csv(build_template_zip(), "periods.csv", lambda rows: rows[1].__setitem__(1, "第五节"))
        source = mutate_csv(source, "weekly_schedule.csv", friday_fifth)
        source = mutate_csv(source, "blocked_slots.csv", lambda rows: rows[1].__setitem__(2, "第五节"))
        self.assertIn("friday_meeting_conflict", codes(validate_template_zip(source)))

        capability_files = package_files(build_template_zip())
        capability_rows = csv_rows(capability_files["teacher_capabilities.csv"])
        capability_rows.pop(1)
        capability_files["teacher_capabilities.csv"] = csv_bytes(capability_rows)
        self.assertIn("capability_mismatch", codes(validate_template_zip(make_package(capability_files))))

        calendar = mutate_csv(build_template_zip(), "school_calendar.csv", lambda rows: rows[1].__setitem__(2, "makeup_workday"))
        self.assertIn("calendar_override_required", codes(validate_template_zip(calendar)))

        def duplicate_leave(rows: list[list[str]]) -> None:
            rows.append(["demo-2026-H2", "L1", "T001", "2026-09-07", "P1", "2026-09-07", "P1", "", ""])
            rows.append(["demo-2026-H2", "L2", "T001", "2026-09-07", "P1", "2026-09-07", "P1", "", ""])

        leaves = mutate_csv(build_template_zip(), "leave_requests.csv", duplicate_leave)
        self.assertIn("duplicate_leave_range", codes(validate_template_zip(leaves)))

    def test_unsupported_manifest_version_is_rejected(self) -> None:
        files = package_files(build_template_zip())
        manifest = json.loads(files["template_manifest.json"].decode("utf-8"))
        manifest["template_version"] = "999"
        files["template_manifest.json"] = json.dumps(manifest, ensure_ascii=False).encode("utf-8")
        result = validate_template_zip(make_package(files))
        self.assertIn("unsupported_template_version", codes(result))


if __name__ == "__main__":
    unittest.main()
