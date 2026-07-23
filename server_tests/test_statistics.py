from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from server.database import Database
from server.statistics import StatisticsService


ROOT = Path(__file__).resolve().parents[1]


class StatisticsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.database = Database(Path(self.temporary.name) / "statistics.sqlite3", ROOT / "data" / "seed.json")
        self.database.initialize()
        self.service = StatisticsService(self.database)

    def _leave(
        self, leave_id: str, teacher: str, date: str, period: str,
        leave_type: str = "personal", reason_code: str = "sick", batch_id: str | None = None,
        reason: str = "", notes: str = "",
    ) -> None:
        batch_id = batch_id or "batch-" + leave_id
        with self.database.transaction() as connection:
            connection.execute(
                "INSERT OR IGNORE INTO leave_batches VALUES (?, 'demo-2026-H1', 'history', '', '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                (batch_id,),
            )
            connection.execute(
                """INSERT INTO leave_items(
                    leave_item_id, batch_id, teacher_id, start_datetime, end_datetime,
                    status, reason, notes, created_at_utc, start_date, start_period,
                    end_date, end_period, affected_occurrence_ids_json, affected_json,
                    updated_at_utc, client_order, leave_type, reason_code
                ) VALUES (?, ?, ?, ?, ?, 'recorded', ?, ?, '2026-01-01T00:00:00Z', ?, ?, ?, ?, '[]', '[]', '2026-01-01T00:00:00Z', 0, ?, ?)""",
                (leave_id, batch_id, teacher, date + "T00:00:00", date + "T23:59:59", reason, notes, date, period, date, period, leave_type, reason_code),
            )

    def _move(self, course_id: str, from_date: str, to_date: str, to_period: str) -> dict:
        with self.database.read() as connection:
            course = connection.execute(
                "SELECT course_id, teacher_id, subject_id, grade_id, period FROM weekly_courses WHERE semester_id='demo-2026-H1' AND course_id=?",
                (course_id,),
            ).fetchone()
        self.assertIsNotNone(course, "测试基础课不存在")
        return {
            "occurrenceId": course_id + "@" + from_date,
            "baseCourseId": course_id,
            "teacher": course["teacher_id"],
            "subject": course["subject_id"],
            "grade": course["grade_id"],
            "fromDate": from_date,
            "fromPeriod": course["period"],
            "toDate": to_date,
            "toPeriod": to_period,
        }

    def _version(
        self, number: str, action: str, leave_ids: list[str], moves: list[dict], active_moves: list[dict],
        reverted_version: str | None = None,
    ) -> None:
        version_id = "version:demo-2026-H1:" + number
        with self.database.transaction() as connection:
            connection.execute(
                """INSERT INTO schedule_versions(
                    version_id, semester_id, version_number, action_type, source_draft_id,
                    reverted_version_id, reason, notes, state_snapshot_json, created_at_utc,
                    leave_request_ids_json
                ) VALUES (?, 'demo-2026-H1', ?, ?, NULL, ?, '', '', ?, ?, ?)""",
                (version_id, number, action, reverted_version, json.dumps({"activeMoves": active_moves}, ensure_ascii=False), "2026-01-%02dT00:00:00Z" % (int(number[1:]) + 1), json.dumps(leave_ids, ensure_ascii=False)),
            )
            for sequence, move in enumerate(moves):
                connection.execute(
                    """INSERT INTO schedule_version_moves(
                        version_id, sequence, occurrence_id, base_course_id, teacher_id, subject_id,
                        grade_id, from_date, from_period, to_date, to_period
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (version_id, sequence, move["occurrenceId"], move["baseCourseId"], move["teacher"], move["subject"], move["grade"], move["fromDate"], move["fromPeriod"], move["toDate"], move["toPeriod"]),
                )

    def _legacy_plan(self, plan_id: str, leave_id: str, status: str) -> None:
        with self.database.transaction() as connection:
            connection.execute(
                """INSERT INTO plans(
                    plan_id, batch_id, status, created_at_utc, updated_at_utc,
                    client_plan_id, semester_id, leave_request_ids_json, explanation_json,
                    version_number, reverted, client_order
                ) VALUES (?, NULL, ?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', ?, 'demo-2026-H1', ?, '{}', NULL, 0, 0)""",
                (plan_id, status, plan_id, json.dumps([leave_id])),
            )

    def _draft_with_move(self, plan_id: str, leave_id: str, move: dict) -> None:
        self._legacy_plan(plan_id, leave_id, "draft")
        with self.database.transaction() as connection:
            connection.execute(
                """INSERT INTO plan_moves VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (plan_id, move["occurrenceId"], move["baseCourseId"], move["teacher"], move["subject"], move["grade"], move["fromDate"], move["fromPeriod"], move["toDate"], move["toPeriod"]),
            )

    def test_empty_statistics_are_zero(self) -> None:
        report = self.service.report({"semester_id": "demo-2026-H1"})
        self.assertEqual(report["overview"]["leave_records"], 0)
        self.assertEqual(report["leave_statistics"], [])
        self.assertEqual(report["collaboration_statistics"], [])

    def test_candidate_and_draft_plans_do_not_count_as_confirmed_resolution(self) -> None:
        self._leave("leave-a", "teacher-01", "2026-01-05", "第一节")
        self._legacy_plan("candidate", "leave-a", "generated")
        self._legacy_plan("draft", "leave-a", "draft")
        report = self.service.report({"semester_id": "demo-2026-H1"})
        self.assertEqual(report["overview"]["affected_periods"], 1)
        self.assertEqual(report["overview"]["resolved_periods"], 0)
        self.assertEqual(report["overview"]["collaborator_count"], 0)
        self.assertEqual(report["leave_details"][0]["processing_status"], "draft_pending")

    def test_confirmed_version_snapshot_counts_without_confirmed_plan_links(self) -> None:
        self._leave("leave-a", "teacher-01", "2026-01-05", "第一节")
        move = self._move("demo-course-001", "2026-01-05", "2026-01-06", "第三节")
        self._version("V1", "initial", [], [], [])
        self._version("V2", "confirm", ["leave-a"], [move], [move])
        # This reproduces the actual defect: the derived confirmed plan has no leave links.
        self._legacy_plan("confirmed-without-links", "leave-a", "confirmed")
        report = self.service.report({"semester_id": "demo-2026-H1"})
        self.assertEqual(report["overview"]["affected_periods"], 1)
        self.assertEqual(report["overview"]["resolved_periods"], 1)
        self.assertEqual(report["overview"]["unresolved_periods"], 0)

    def test_multi_leave_batch_excludes_every_leave_teacher_from_collaboration(self) -> None:
        self._leave("leave-a", "teacher-01", "2026-01-05", "第一节", batch_id="batch-multi")
        self._leave("leave-b", "teacher-02", "2026-01-05", "第一节", "official", "training", "batch-multi")
        moved_leave_a = self._move("demo-course-001", "2026-01-05", "2026-01-06", "第三节")
        moved_leave_b = self._move("demo-course-025", "2026-01-05", "2026-01-06", "第一节")
        collaborator = self._move("demo-course-049", "2026-01-05", "2026-01-06", "第四节")
        self._version("V1", "confirm", ["leave-a", "leave-b"], [moved_leave_a, moved_leave_b, collaborator], [moved_leave_a, moved_leave_b, collaborator])
        report = self.service.report({"semester_id": "demo-2026-H1"})
        self.assertEqual(report["overview"]["resolved_periods"], 2)
        self.assertEqual(report["overview"]["collaborator_count"], 1)
        self.assertEqual([row["teacher_id"] for row in report["collaboration_statistics"]], ["teacher-03"])
        self.assertEqual(report["collaboration_statistics"][0]["adjusted_periods"], 1)

    def test_final_snapshot_dedupes_course_instances_and_ring_exchange(self) -> None:
        self._leave("leave-a", "teacher-01", "2026-01-05", "第一节")
        resolved = self._move("demo-course-001", "2026-01-05", "2026-01-06", "第三节")
        collaborator_a = self._move("demo-course-025", "2026-01-05", "2026-01-06", "第一节")
        collaborator_b = self._move("demo-course-049", "2026-01-05", "2026-01-06", "第四节")
        replacement = dict(resolved)
        replacement["toDate"] = "2026-01-07"
        self._version("V1", "confirm", ["leave-a"], [resolved, collaborator_a, collaborator_b], [resolved, collaborator_a, collaborator_b])
        self._version("V2", "confirm", ["leave-a"], [replacement], [resolved, collaborator_a, collaborator_b, replacement])
        report = self.service.report({"semester_id": "demo-2026-H1"})
        self.assertEqual(report["overview"]["resolved_periods"], 1)
        collaboration = {row["teacher_id"]: row for row in report["collaboration_statistics"]}
        self.assertEqual(collaboration["teacher-02"]["adjusted_periods"], 1)
        self.assertEqual(collaboration["teacher-03"]["adjusted_periods"], 1)

    def test_later_confirm_accumulates_current_effective_versions(self) -> None:
        self._leave("leave-a", "teacher-01", "2026-01-05", "第一节")
        self._leave("leave-b", "teacher-02", "2026-01-05", "第一节", "official", "training")
        first = self._move("demo-course-001", "2026-01-05", "2026-01-06", "第三节")
        second = self._move("demo-course-025", "2026-01-05", "2026-01-06", "第一节")
        self._version("V1", "confirm", ["leave-a"], [first], [first])
        self._version("V2", "confirm", ["leave-b"], [second], [first, second])
        report = self.service.report({"semester_id": "demo-2026-H1"})
        self.assertEqual(report["overview"]["affected_periods"], 2)
        self.assertEqual(report["overview"]["resolved_periods"], 2)

    def test_revert_removes_current_effect_and_keeps_historical_involvement(self) -> None:
        self._leave("leave-a", "teacher-01", "2026-01-05", "第一节")
        resolved = self._move("demo-course-001", "2026-01-05", "2026-01-06", "第三节")
        collaborator = self._move("demo-course-049", "2026-01-05", "2026-01-06", "第四节")
        self._version("V1", "confirm", ["leave-a"], [resolved, collaborator], [resolved, collaborator])
        self._version("V2", "revert", [], [], [], "V1")
        report = self.service.report({"semester_id": "demo-2026-H1"})
        self.assertEqual(report["overview"]["resolved_periods"], 0)
        self.assertEqual(report["overview"]["unresolved_periods"], 1)
        self.assertEqual(report["overview"]["collaborator_count"], 0)
        self.assertEqual(report["collaboration_statistics"][0]["teacher_id"], "teacher-03")
        self.assertEqual(report["collaboration_statistics"][0]["reverted_involvements"], 1)

    def test_filters_and_makeup_workday_are_semester_scoped(self) -> None:
        self._leave("leave-makeup", "teacher-01", "2026-01-11", "第二节", "official", "business_trip")
        with self.database.transaction() as connection:
            connection.execute("INSERT INTO calendar_exceptions VALUES ('demo-2026-H1', '2026-01-11', 'makeup_workday', '星期五', '调休补课', '')")
        report = self.service.report({"semester_id": "demo-2026-H1", "leave_type": "official", "reason_code": "business_trip"})
        self.assertEqual(report["overview"]["leave_records"], 1)
        self.assertEqual(report["overview"]["affected_periods"], 1)
        self.assertEqual(report["leave_statistics"][0]["official_count"], 1)

    def test_leave_ledger_keeps_notes_unclassified_reason_and_draft_out_of_confirmed_counts(self) -> None:
        self._leave("leave-draft", "teacher-01", "2026-01-05", "第一节", "personal", "sick", reason="病假", notes="需协调,\"调课\"\n次日确认")
        move = self._move("demo-course-001", "2026-01-05", "2026-01-06", "第三节")
        self._draft_with_move("draft-with-move", "leave-draft", move)
        self._leave("leave-legacy", "teacher-02", "2026-01-05", "第一节", "unclassified", "", reason="原始请假原因")

        report = self.service.report({"semester_id": "demo-2026-H1"})
        details = {row["leave_item_id"]: row for row in report["leave_details"]}
        draft = details["leave-draft"]
        self.assertEqual(draft["processing_status"], "draft_pending")
        self.assertEqual(draft["resolved_periods"], 0)
        self.assertEqual(draft["course_details"][0]["status"], "draft")
        self.assertEqual(draft["notes"], "需协调,\"调课\"\n次日确认")
        self.assertEqual(details["leave-legacy"]["leave_type_label"], "未分类")
        self.assertEqual(details["leave-legacy"]["reason_label"], "原始请假原因")

    def test_leave_ledger_reports_confirmed_course_once_and_filters_by_status(self) -> None:
        self._leave("leave-a", "teacher-01", "2026-01-05", "第一节", reason="病假")
        self._leave("leave-pending", "teacher-01", "2026-01-12", "第一节", reason="病假")
        move = self._move("demo-course-001", "2026-01-05", "2026-01-06", "第三节")
        self._version("V1", "initial", [], [], [])
        self._version("V2", "confirm", ["leave-a"], [move], [move])
        report = self.service.report({"semester_id": "demo-2026-H1", "processing_status": "confirmed_complete"})
        detail = report["leave_details"][0]
        self.assertEqual(detail["processing_status"], "confirmed_complete")
        self.assertEqual(detail["related_version"], "V2")
        self.assertEqual(report["version_timestamps"]["V2"], "2026-01-03T00:00:00Z")
        self.assertEqual(detail["absence_days"], 1)
        self.assertEqual(detail["course_details"], [
            {
                "occurrence_id": "demo-course-001@2026-01-05", "original_date": "2026-01-05", "original_period": "第一节",
                "grade": "三年级", "subject": "语文", "teacher": "教师01", "status": "confirmed_resolved",
                "status_label": "已确认解决", "adjusted_date": "2026-01-06", "adjusted_period": "第三节",
                "adjusted_grade": "三年级", "adjusted_subject": "语文", "adjusted_teacher": "教师01", "confirmed_version": "V2",
            }
        ])
        self.assertEqual(report["leave_statistics"][0]["absence_days"], 1)
        pending = self.service.report({"semester_id": "demo-2026-H1", "processing_status": "pending"})
        self.assertEqual([row["leave_item_id"] for row in pending["leave_details"]], ["leave-pending"])
        self.assertEqual(pending["leave_statistics"][0]["absence_days"], 1)

    def test_leave_ledger_marks_reverted_solution_and_groups_multi_teacher_batch(self) -> None:
        self._leave("leave-a", "teacher-01", "2026-01-05", "第一节", batch_id="batch-multi")
        self._leave("leave-b", "teacher-02", "2026-01-05", "第一节", batch_id="batch-multi")
        first = self._move("demo-course-001", "2026-01-05", "2026-01-06", "第三节")
        second = self._move("demo-course-025", "2026-01-05", "2026-01-06", "第一节")
        self._version("V1", "confirm", ["leave-a", "leave-b"], [first, second], [first, second])
        self._version("V2", "revert", [], [], [], "V1")
        report = self.service.report({"semester_id": "demo-2026-H1", "processing_status": "reverted_pending"})
        self.assertEqual(len(report["leave_details"]), 2)
        self.assertTrue(all(row["batch_label"] == "同批次 2 位教师" for row in report["leave_details"]))
        self.assertTrue(all(row["processing_status"] == "reverted_pending" for row in report["leave_details"]))
        self.assertTrue(all(row["course_details"][0]["status"] == "reverted_unresolved" for row in report["leave_details"]))


if __name__ == "__main__":
    unittest.main()
