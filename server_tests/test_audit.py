from __future__ import annotations

import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from server.audit import (
    DISPLAY_TIMEZONE,
    AuditContext,
    AuditLog,
    AuditValidationError,
)
from server.database import Database


ROOT = Path(__file__).resolve().parents[1]


class AuditLogTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.database = Database(
            Path(self.temporary.name) / "course_scheduler.sqlite3",
            ROOT / "data" / "seed.json",
        )
        self.database.initialize()
        self.audit = AuditLog(self.database)

    def test_first_operator_and_device_registration_are_upserts(self) -> None:
        operator = self.audit.register_operator("operator-001", "教师示例")
        device = self.audit.register_device(
            "device-edge-001", "办公室 Edge", user_agent="Edge test agent"
        )

        self.assertEqual(operator["operator_id"], "operator-001")
        self.assertEqual(operator["name"], "教师示例")
        self.assertTrue(operator["active"])
        self.assertTrue(operator["created_at_utc"].endswith("Z"))
        self.assertEqual(device["device_id"], "device-edge-001")
        self.assertEqual(device["name"], "办公室 Edge")
        self.assertEqual(device["user_agent"], "Edge test agent")

        renamed_operator = self.audit.upsert_operator("operator-001", "张主任")
        renamed_device = self.audit.upsert_device(
            "device-edge-001", "教务室 Edge", user_agent="New Edge agent"
        )
        self.assertEqual(renamed_operator["created_at_utc"], operator["created_at_utc"])
        self.assertEqual(renamed_operator["name"], "张主任")
        self.assertEqual(renamed_device["created_at_utc"], device["created_at_utc"])
        self.assertEqual(renamed_device["name"], "教务室 Edge")
        with self.database.read() as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM operators").fetchone()[0], 1)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM devices").fetchone()[0], 1)

    def test_two_browsers_keep_different_stable_device_ids(self) -> None:
        edge = self.audit.register_device("device-edge", "Edge 浏览器")
        chrome = self.audit.register_device("device-chrome", "Chrome 浏览器")

        self.assertNotEqual(edge["device_id"], chrome["device_id"])
        with self.database.read() as connection:
            rows = connection.execute(
                "SELECT device_id, name FROM devices ORDER BY device_id"
            ).fetchall()
        self.assertEqual(
            [(row["device_id"], row["name"]) for row in rows],
            [
                ("device-chrome", "Chrome 浏览器"),
                ("device-edge", "Edge 浏览器"),
            ],
        )

    def test_event_names_are_database_snapshots_retained_after_rename(self) -> None:
        self.audit.register_operator("operator-001", "原操作者")
        self.audit.register_device("device-001", "原设备")
        context = AuditContext(
            operator_id="operator-001",
            device_id="device-001",
            browser_user_agent="Browser/1.0",
            request_id="request-snapshot-001",
        )
        original = self.audit.record(
            context,
            action_type="settings_updated",
            object_type="settings",
            object_id="businessTime",
            success=True,
            previous_revision=1,
            new_revision=2,
            change_summary="更新业务时间",
            metadata={
                "operator_name": "不可信请求姓名",
                "device_name": "不可信请求设备名",
            },
        )

        self.audit.upsert_operator("operator-001", "新操作者")
        self.audit.upsert_device("device-001", "新设备")
        renamed = self.audit.record(
            context,
            action_type="teacher_updated",
            object_type="teacher",
            object_id="teacher-001",
            success=True,
            previous_revision=2,
            new_revision=3,
        )

        events = {event["event_id"]: event for event in self.audit.list_events()}
        self.assertEqual(events[original["event_id"]]["operator_name_snapshot"], "原操作者")
        self.assertEqual(events[original["event_id"]]["device_name_snapshot"], "原设备")
        self.assertEqual(events[renamed["event_id"]]["operator_name_snapshot"], "新操作者")
        self.assertEqual(events[renamed["event_id"]]["device_name_snapshot"], "新设备")
        self.assertEqual(
            events[original["event_id"]]["metadata"]["operator_name"],
            "不可信请求姓名",
        )

    def test_audit_time_is_server_utc_and_displays_as_shanghai(self) -> None:
        event = self.audit.record(
            AuditContext(request_id="request-time-001"),
            action_type="plan_generated",
            object_type="plan",
            success=True,
        )

        utc_time = datetime.fromisoformat(event["server_time_utc"].replace("Z", "+00:00"))
        display_time = datetime.fromisoformat(event["display_time"])
        self.assertTrue(event["server_time_utc"].endswith("Z"))
        self.assertEqual(utc_time.utcoffset().total_seconds(), 0)
        self.assertEqual(event["display_timezone"], DISPLAY_TIMEZONE)
        self.assertEqual(display_time.utcoffset().total_seconds(), 8 * 60 * 60)
        self.assertEqual(display_time.timestamp(), utc_time.timestamp())

    def test_success_failure_fields_and_newest_first_append_only_listing(self) -> None:
        context = AuditContext(request_id="request-listing-001")
        with patch(
            "server.audit.utc_now",
            side_effect=["2026-07-20T01:00:00Z", "2026-07-20T01:01:00Z"],
        ):
            first = self.audit.record(
                context,
                action_type="draft_saved",
                object_type="draft",
                object_id="draft-001",
                success=True,
                previous_revision=4,
                new_revision=5,
                metadata={"move_count": 3},
            )
            second = self.audit.record(
                context,
                action_type="plan_confirmed",
                object_type="plan",
                object_id="plan-001",
                success=False,
                previous_revision=4,
                new_revision=None,
                change_summary="revision 冲突",
                error_code="revision_conflict",
                metadata={"current_revision": 5},
            )

        events = self.audit.list_events()
        self.assertEqual([event["event_id"] for event in events], [second["event_id"], first["event_id"]])
        self.assertTrue(events[1]["success"])
        self.assertEqual(events[1]["previous_revision"], 4)
        self.assertEqual(events[1]["new_revision"], 5)
        self.assertEqual(events[1]["metadata"], {"move_count": 3})
        self.assertFalse(events[0]["success"])
        self.assertIsNone(events[0]["new_revision"])
        self.assertEqual(events[0]["error_code"], "revision_conflict")
        self.assertEqual(events[0]["request_id"], "request-listing-001")
        self.assertEqual(len(events), 2)

    def test_stable_ids_and_json_metadata_are_validated_before_writes(self) -> None:
        for invalid_id in ("", "contains space", "path/segment", "x" * 129):
            with self.subTest(invalid_id=invalid_id):
                with self.assertRaises(AuditValidationError):
                    self.audit.register_device(invalid_id, "设备")
        with self.assertRaises(AuditValidationError):
            AuditContext(request_id="bad request id")
        with self.assertRaises(AuditValidationError):
            self.audit.record(
                AuditContext(request_id="request-json-001"),
                action_type="draft_saved",
                object_type="draft",
                success=True,
                metadata={"invalid": object()},
            )
        with self.database.read() as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM devices").fetchone()[0], 0)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM audit_events").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
