from __future__ import annotations

import copy
import hashlib
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from server.database import Database
from server.state_store import (
    ExistingDataError,
    RevisionConflictError,
    StateStore,
    StateValidationError,
)


ROOT = Path(__file__).resolve().parents[1]


class StateStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.database = Database(
            Path(self.temporary.name) / "classswap_demo.sqlite3",
            ROOT / "data" / "seed.json",
        )
        self.database.initialize()
        self.store = StateStore(self.database)

    def maximal_payload(self):
        snapshot = self.store.read_snapshot()
        state = copy.deepcopy(snapshot["state"])
        state["businessTime"] = {
            "mode": "manual",
            "manualDate": "2026-06-01",
            "manualTime": "09:30",
        }
        state["teachers"][0]["additionalCapabilities"]["subjects"] = ["历史"]
        leave = {
            "id": "leave-roundtrip",
            "teacher": "teacher-01",
            "startDate": "2026-01-05",
            "startPeriod": "第一节",
            "endDate": "2026-01-05",
            "endPeriod": "第一节",
            "leaveType": "personal",
            "reasonCode": "sick",
            "reason": "测试",
            "notes": "保留字段",
            "affectedOccurrenceIds": ["demo-course-001@2026-01-05"],
            "createdAt": "2026-07-20T01:02:03.000Z",
            "updatedAt": "2026-07-20T01:03:04.000Z",
        }
        move = {
            "occurrenceId": "demo-course-001@2026-01-05",
            "baseCourseId": "demo-course-001",
            "teacher": "teacher-01",
            "subject": "语文",
            "grade": "三年级",
            "fromDate": "2026-01-05",
            "fromPeriod": "第一节",
            "toDate": "2026-01-05",
            "toPeriod": "第二节",
        }
        partner_move = {
            "occurrenceId": "demo-course-002@2026-01-05",
            "baseCourseId": "demo-course-002",
            "teacher": "teacher-08",
            "subject": "数学",
            "grade": "三年级",
            "fromDate": "2026-01-05",
            "fromPeriod": "第二节",
            "toDate": "2026-01-05",
            "toPeriod": "第一节",
        }
        moves = [move, partner_move]
        state["leaveRequests"] = [leave]
        state["drafts"] = [
            {
                "id": "draft-roundtrip",
                "status": "draft",
                "leaveRequestIds": [leave["id"]],
                "moves": [],
                "unresolvedOccurrenceIds": [leave["affectedOccurrenceIds"][0]],
                "scoreSummary": {
                    "covered": 0,
                    "sameWeek": True,
                    "searchReachedLimit": False,
                },
                "reason": "草稿原因",
                "notes": "草稿备注",
                "createdAt": "2026-07-20T02:00:00.000Z",
                "updatedAt": "2026-07-20T02:01:00.000Z",
            }
        ]
        state["confirmedPlans"] = [
            {
                "id": "confirmed-roundtrip",
                "versionNumber": "V1",
                "moves": copy.deepcopy(moves),
                "reverted": False,
            }
        ]
        state["versions"] = [
            {
                "versionNumber": "V1",
                "timestamp": "2026-07-20T03:00:00.000Z",
                "actionType": "confirm",
                "sourceDraftId": "draft-source",
                "leaveRequests": [leave["id"]],
                "moves": copy.deepcopy(moves),
                "reason": "确定原因",
                "notes": "确定备注",
                "stateSnapshot": {"activeMoves": copy.deepcopy(moves)},
            }
        ]
        active_batch = [
            {
                "valid": True,
                "leaveRequest": leave,
                "affected": [
                    {
                        "occurrenceId": "demo-course-001@2026-01-05",
                        "baseCourseId": "demo-course-001",
                        "date": "2026-01-05",
                        "weekday": "星期一",
                        "period": "第一节",
                        "teacher": "teacher-01",
                        "subject": "语文",
                        "grade": "三年级",
                    }
                ],
            }
        ]
        generated = [
            {
                "id": "generated-roundtrip",
                "status": "draft",
                "leaveRequestIds": [leave["id"]],
                "moves": [],
                "unresolvedOccurrenceIds": [leave["affectedOccurrenceIds"][0]],
                "scoreSummary": {
                    "covered": 0,
                    "workload": 2,
                    "sameWeek": 1,
                    "searchReachedLimit": False,
                    "exploredNodes": 9,
                },
                "explanation": {"kind": "test"},
            }
        ]
        return state, active_batch, generated

    def test_fresh_snapshot_comes_from_structured_database(self) -> None:
        snapshot = self.store.read_snapshot()
        self.assertEqual(snapshot["data_revision"], 1)
        self.assertEqual(len(snapshot["model_data"]["courses"]), 168)
        self.assertEqual(len(snapshot["model_data"]["teachers"]), 17)
        self.assertEqual(snapshot["state"]["businessTime"]["mode"], "system")
        self.assertEqual(snapshot["active_leave_batch"], [])
        self.assertEqual(snapshot["generated_plans"], [])

    def test_maximal_state_round_trips_without_field_or_order_loss(self) -> None:
        state, active_batch, generated = self.maximal_payload()
        written = self.store.write_state(1, state, active_batch, generated)
        self.assertEqual(written["data_revision"], 2)
        self.assertEqual(written["state"], state)
        self.assertEqual(written["active_leave_batch"], active_batch)
        self.assertEqual(written["generated_plans"], generated)
        self.assertEqual(self.store.read_snapshot(), written)
        with self.database.read() as connection:
            self.assertEqual(
                connection.execute("SELECT COUNT(*) FROM weekly_courses").fetchone()[0],
                168,
            )

    def test_incomplete_plan_cannot_be_confirmed_or_persisted(self) -> None:
        state, active_batch, generated = self.maximal_payload()
        state["confirmedPlans"][0]["unresolvedOccurrenceIds"] = [
            "base-001@2026-01-05"
        ]
        with self.assertRaisesRegex(StateValidationError, "不能确认"):
            self.store.write_state(1, state, active_batch, generated)

        state, active_batch, generated = self.maximal_payload()
        state["confirmedPlans"][0]["moves"] = []
        state["versions"][0]["moves"] = []
        with self.assertRaisesRegex(StateValidationError, "未覆盖"):
            self.store.write_state(1, state, active_batch, generated)

    def test_revision_conflict_and_transaction_failure_change_nothing(self) -> None:
        state, active_batch, generated = self.maximal_payload()
        self.store.write_state(1, state, active_batch, generated)
        before = self.store.read_snapshot()
        with self.assertRaises(RevisionConflictError) as caught:
            self.store.write_state(1, state, active_batch, generated)
        self.assertEqual(caught.exception.current_revision, 2)
        changed = copy.deepcopy(state)
        changed["businessTime"]["manualTime"] = "10:00"
        with self.assertRaises(RuntimeError):
            self.store.write_state(
                2,
                changed,
                active_batch,
                generated,
                _simulate_failure=True,
            )
        self.assertEqual(self.store.read_snapshot(), before)

    def test_confirmed_history_is_append_only_and_revert_appends(self) -> None:
        state, active_batch, generated = self.maximal_payload()
        first = self.store.write_state(1, state, active_batch, generated)
        modified = copy.deepcopy(first["state"])
        modified["versions"][0]["notes"] = "silent rewrite"
        with self.assertRaises(StateValidationError):
            self.store.write_state(
                2,
                modified,
                first["active_leave_batch"],
                first["generated_plans"],
            )
        self.assertEqual(self.store.read_snapshot()["data_revision"], 2)

        reverted = copy.deepcopy(first["state"])
        reverted["confirmedPlans"][0]["reverted"] = True
        reverted["versions"].append(
            {
                "versionNumber": "V2",
                "timestamp": "2026-07-20T04:00:00.000Z",
                "actionType": "revert",
                "sourceDraftId": None,
                "revertedVersion": "V1",
                "leaveRequests": [],
                "moves": [],
                "reason": "撤销",
                "notes": "",
                "stateSnapshot": {"activeMoves": []},
            }
        )
        result = self.store.write_state(
            2,
            reverted,
            first["active_leave_batch"],
            first["generated_plans"],
        )
        self.assertEqual(result["data_revision"], 3)
        self.assertEqual(result["state"]["versions"][0], first["state"]["versions"][0])
        self.assertTrue(result["state"]["confirmedPlans"][0]["reverted"])
        self.assertEqual(result["state"]["versions"][1]["actionType"], "revert")

        orphaned = copy.deepcopy(result["state"])
        orphaned["confirmedPlans"].append(
            {
                "id": "confirmed-without-version",
                "versionNumber": "V3",
                "moves": copy.deepcopy(orphaned["versions"][0]["moves"]),
                "reverted": False,
            }
        )
        with self.assertRaises(StateValidationError):
            self.store.write_state(
                3,
                orphaned,
                result["active_leave_batch"],
                result["generated_plans"],
            )
        self.assertEqual(self.store.read_snapshot(), result)

    def test_move_uniqueness_rules_are_enforced_transactionally(self) -> None:
        state, active_batch, generated = self.maximal_payload()
        original = copy.deepcopy(state["confirmedPlans"][0]["moves"][0])
        duplicate = copy.deepcopy(original)
        duplicate["fromDate"] = "2026-01-07"
        generated[0]["moves"] = [original, duplicate]
        with self.assertRaises(StateValidationError):
            self.store.write_state(1, state, active_batch, generated)
        self.assertEqual(self.store.read_snapshot()["data_revision"], 1)

    def test_target_slot_resources_are_validated_independently(self) -> None:
        snapshot = self.store.read_snapshot()
        teachers = {item["id"] for item in snapshot["state"]["teachers"]}
        subjects = set(snapshot["model_data"]["subjects"])
        grades = set(snapshot["model_data"]["grades"])
        periods = {item["id"] for item in snapshot["model_data"]["periods"]}
        common = {
            "fromDate": "2026-01-05",
            "fromPeriod": "第一节",
            "toDate": "2026-01-06",
            "toPeriod": "第二节",
            "subject": next(iter(subjects)),
        }
        first = {
            **common,
            "occurrenceId": "synthetic-a@2026-01-05",
            "teacher": "teacher-01",
            "grade": "三年级",
        }
        parallel = {
            **common,
            "occurrenceId": "synthetic-b@2026-01-05",
            "teacher": "teacher-02",
            "grade": "四年级",
        }
        self.store._validate_moves([first, parallel], teachers, subjects, grades, periods)
        with self.assertRaisesRegex(StateValidationError, "同一教师"):
            self.store._validate_moves(
                [first, {**parallel, "teacher": first["teacher"]}],
                teachers, subjects, grades, periods,
            )
        with self.assertRaisesRegex(StateValidationError, "同一年级"):
            self.store._validate_moves(
                [first, {**parallel, "grade": first["grade"]}],
                teachers, subjects, grades, periods,
            )

    def test_legacy_preview_import_backup_and_nonempty_protection(self) -> None:
        state, _, _ = self.maximal_payload()
        text = json.dumps(state, ensure_ascii=False)
        preview = self.store.preview_legacy_import(text)
        self.assertEqual(preview["summary"]["teachers"], 17)
        self.assertEqual(preview["summary"]["courses"], 168)
        self.assertFalse(preview["requires_overwrite_confirmation"])
        self.assertEqual(self.store.read_snapshot()["data_revision"], 1)

        imported = self.store.import_legacy(text, 1, False)
        self.assertEqual(imported["data_revision"], 2)
        self.assertEqual(imported["state"], state)
        with self.database.read() as connection:
            backup = connection.execute(
                "SELECT filename, sha256 FROM backups WHERE reason='legacy_import'"
            ).fetchone()
            source_hash = connection.execute(
                "SELECT value FROM app_meta WHERE key='legacy_source_sha256'"
            ).fetchone()[0]
        self.assertIsNotNone(backup)
        self.assertEqual(source_hash, preview["source_sha256"])
        backup_path = Path(self.temporary.name) / backup["filename"]
        self.assertTrue(backup_path.exists())
        self.assertEqual(
            backup["sha256"], hashlib.sha256(backup_path.read_bytes()).hexdigest()
        )
        with sqlite3.connect(backup_path) as backup_connection:
            self.assertEqual(
                backup_connection.execute("PRAGMA integrity_check").fetchone()[0],
                "ok",
            )
            backup_revision = backup_connection.execute(
                "SELECT value FROM app_meta WHERE key='data_revision'"
            ).fetchone()[0]
        self.assertEqual(backup_revision, "1")

        with self.assertRaises(ExistingDataError):
            self.store.import_legacy(text, 2, False)
        self.assertEqual(self.store.read_snapshot()["data_revision"], 2)

    def test_invalid_legacy_json_does_not_change_database(self) -> None:
        before = self.store.read_snapshot()
        with self.assertRaises(StateValidationError):
            self.store.preview_legacy_import("{bad json")
        self.assertEqual(self.store.read_snapshot(), before)

        nested, _, _ = self.maximal_payload()
        nested["drafts"][0]["leaveRequestIds"] = "leave-roundtrip"
        with self.assertRaises(StateValidationError):
            self.store.import_legacy(json.dumps(nested, ensure_ascii=False), 1, False)
        self.assertEqual(self.store.read_snapshot(), before)
        backup_dir = Path(self.temporary.name) / "backups"
        self.assertFalse(backup_dir.exists())

    def test_legacy_leave_is_preserved_as_unclassified_but_new_unclassified_leave_is_rejected(self) -> None:
        state, active_batch, generated = self.maximal_payload()
        legacy_state = copy.deepcopy(state)
        legacy_state["leaveRequests"][0].pop("leaveType")
        legacy_state["leaveRequests"][0].pop("reasonCode")
        legacy_state["leaveRequests"][0]["reason"] = "原有自由文本原因"
        preview = self.store.preview_legacy_import(json.dumps(legacy_state, ensure_ascii=False))
        self.assertEqual(preview["summary"]["leaveRequests"], 1)
        imported = self.store.import_legacy(json.dumps(legacy_state, ensure_ascii=False), 1, False)
        leave = imported["state"]["leaveRequests"][0]
        self.assertEqual(leave["leaveType"], "unclassified")
        self.assertEqual(leave["reasonCode"], "")
        self.assertEqual(leave["reason"], "原有自由文本原因")

        fresh = StateStore(Database(Path(self.temporary.name) / "fresh.sqlite3", ROOT / "data" / "seed.json"))
        fresh.database.initialize()
        invalid_state, invalid_batch, invalid_generated = self.maximal_payload()
        invalid_state["leaveRequests"][0]["leaveType"] = "unclassified"
        invalid_state["leaveRequests"][0]["reasonCode"] = ""
        invalid_batch[0]["leaveRequest"] = invalid_state["leaveRequests"][0]
        with self.assertRaises(StateValidationError):
            fresh.write_state(1, invalid_state, invalid_batch, invalid_generated)

    def test_reset_and_overwrite_import_remove_unreferenced_omitted_teachers(self) -> None:
        extra_teacher = {
            "id": "temp-teacher",
            "name": "temp-teacher",
            "active": True,
            "additionalCapabilities": {"subjects": [], "grades": []},
        }
        initial = self.store.read_snapshot()
        with_extra = copy.deepcopy(initial["state"])
        with_extra["teachers"].append(extra_teacher)
        saved = self.store.write_state(1, with_extra, [], [])
        self.assertEqual(len(saved["state"]["teachers"]), 18)

        reset = self.store.reset(2)
        self.assertEqual(len(reset["state"]["teachers"]), 17)
        self.assertNotIn(
            extra_teacher["id"],
            {teacher["id"] for teacher in reset["state"]["teachers"]},
        )
        with self.database.read() as connection:
            self.assertIsNone(
                connection.execute(
                    "SELECT teacher_id FROM teachers WHERE teacher_id=?",
                    (extra_teacher["id"],),
                ).fetchone()
            )

        with_extra = copy.deepcopy(reset["state"])
        with_extra["teachers"].append(extra_teacher)
        self.store.write_state(3, with_extra, [], [])
        imported = self.store.import_legacy(
            json.dumps(reset["state"], ensure_ascii=False), 4, True
        )
        self.assertEqual(imported["state"], reset["state"])
        self.assertNotIn(
            extra_teacher["id"],
            {teacher["id"] for teacher in imported["model_data"]["teachers"]},
        )


if __name__ == "__main__":
    unittest.main()
