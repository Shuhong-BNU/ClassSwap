from __future__ import annotations

import copy
import hashlib
import io
import json
import sqlite3
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from server.app import create_server
from server.migrations import LATEST_SCHEMA_VERSION


class Stage3ApiTests(unittest.TestCase):
    OPERATOR_ID = "operator-stage3-api"
    DEVICE_ID = "device-stage3-api"
    USER_AGENT = "Stage3ApiTests/1.0"

    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.data_dir = Path(self.temporary.name)
        self.server = create_server("127.0.0.1", 0, self.data_dir)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self._stop_server)
        self.base_url = f"http://127.0.0.1:{self.server.server_port}"

    def _stop_server(self) -> None:
        if self.thread.is_alive():
            self.server.shutdown()
            self.thread.join(timeout=3)
        self.server.server_close()

    def _get_json(self, path: str) -> dict:
        with urlopen(self.base_url + path, timeout=5) as response:
            return json.loads(response.read().decode("utf-8"))

    def _write_json(
        self,
        path: str,
        payload: dict,
        *,
        method: str = "POST",
        headers: dict[str, str] | None = None,
    ) -> dict:
        request_headers = {
            "Origin": self.base_url,
            "Content-Type": "application/json",
        }
        request_headers.update(headers or {})
        request = Request(
            self.base_url + path,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            method=method,
            headers=request_headers,
        )
        with urlopen(request, timeout=10) as response:
            return json.loads(response.read().decode("utf-8"))

    def _write_binary(
        self,
        path: str,
        body: bytes,
        *,
        headers: dict[str, str] | None = None,
    ) -> tuple[bytes, object]:
        request_headers = {
            "Origin": self.base_url,
            "Content-Type": "application/zip",
        }
        request_headers.update(headers or {})
        request = Request(
            self.base_url + path,
            data=body,
            method="POST",
            headers=request_headers,
        )
        with urlopen(request, timeout=20) as response:
            return response.read(), response.headers

    def _context_headers(
        self,
        request_id: str,
        *,
        client_time: str = "2026-07-20T09:30:00+08:00",
    ) -> dict[str, str]:
        return {
            "X-Operator-Id": self.OPERATOR_ID,
            "X-Device-Id": self.DEVICE_ID,
            "X-Request-Id": request_id,
            "X-Client-Time": client_time,
            "X-Client-Timezone": "Asia/Shanghai",
            "User-Agent": self.USER_AGENT,
        }

    def _register_identity(
        self,
        *,
        operator_name: str = "验收操作员",
        device_name: str = "教务室电脑",
        request_suffix: str = "initial",
    ) -> None:
        operator = self._write_json(
            "/api/operators",
            {
                "operator_id": self.OPERATOR_ID,
                "name": operator_name,
                "active": True,
            },
            headers={
                "X-Request-Id": f"request-operator-{request_suffix}",
                "User-Agent": self.USER_AGENT,
            },
        )
        self.assertTrue(operator["ok"])
        self.assertEqual(operator["operator_id"], self.OPERATOR_ID)
        self.assertEqual(operator["name"], operator_name)
        self.assertTrue(operator["active"])

        device = self._write_json(
            "/api/devices",
            {
                "device_id": self.DEVICE_ID,
                "name": device_name,
                "user_agent": "RegisteredDevice/1.0",
            },
            headers={
                "X-Request-Id": f"request-device-{request_suffix}",
                "User-Agent": self.USER_AGENT,
            },
        )
        self.assertTrue(device["ok"])
        self.assertEqual(device["device_id"], self.DEVICE_ID)
        self.assertEqual(device["name"], device_name)
        self.assertEqual(device["user_agent"], "RegisteredDevice/1.0")

    def _audit_event(self, request_id: str) -> dict:
        events = self._get_json("/api/audit?limit=1000")["events"]
        matches = [event for event in events if event["request_id"] == request_id]
        self.assertEqual(len(matches), 1, f"unexpected audit matches for {request_id}")
        return matches[0]

    def test_registration_and_state_write_audit_success_and_conflict(self) -> None:
        self._register_identity()
        initial = self._get_json("/api/state")
        updated_state = copy.deepcopy(initial["state"])
        updated_state["businessTime"] = {
            "mode": "manual",
            "manualDate": "2026-07-21",
            "manualTime": "09:30",
        }
        success_request_id = "request-state-success"
        saved = self._write_json(
            "/api/state",
            {
                "expected_revision": initial["data_revision"],
                "state": updated_state,
                "active_leave_batch": [],
                "generated_plans": [],
                "audit": {
                    "action_type": "business_time_updated",
                    "object_type": "setting",
                    "object_id": "businessTime",
                    "change_summary": "设置手动业务时间",
                    "metadata": {"acceptance_case": "successful_write"},
                },
            },
            method="PUT",
            headers=self._context_headers(success_request_id),
        )
        self.assertEqual(saved["data_revision"], initial["data_revision"] + 1)

        # Rename both registries after the write. The earlier audit event must
        # retain the names captured when the state transaction committed.
        self._register_identity(
            operator_name="更名后的操作员",
            device_name="更名后的电脑",
            request_suffix="renamed",
        )

        success_event = self._audit_event(success_request_id)
        self.assertTrue(success_event["success"])
        self.assertEqual(success_event["operator_id"], self.OPERATOR_ID)
        self.assertEqual(success_event["operator_name_snapshot"], "验收操作员")
        self.assertEqual(success_event["device_id"], self.DEVICE_ID)
        self.assertEqual(success_event["device_name_snapshot"], "教务室电脑")
        self.assertEqual(success_event["browser_user_agent"], self.USER_AGENT)
        self.assertEqual(success_event["action_type"], "business_time_updated")
        self.assertEqual(success_event["object_type"], "setting")
        self.assertEqual(success_event["object_id"], "businessTime")
        self.assertEqual(success_event["previous_revision"], initial["data_revision"])
        self.assertEqual(success_event["new_revision"], saved["data_revision"])
        self.assertIsNone(success_event["error_code"])
        self.assertEqual(success_event["metadata"]["method"], "PUT")
        self.assertEqual(success_event["metadata"]["path"], "/api/state")
        self.assertEqual(
            success_event["metadata"]["client_time"],
            "2026-07-20T09:30:00+08:00",
        )
        self.assertEqual(success_event["metadata"]["client_timezone"], "Asia/Shanghai")
        self.assertEqual(success_event["metadata"]["acceptance_case"], "successful_write")

        conflict_request_id = "request-state-conflict"
        request = Request(
            self.base_url + "/api/state",
            data=json.dumps(
                {
                    "expected_revision": initial["data_revision"],
                    "state": initial["state"],
                    "active_leave_batch": [],
                    "generated_plans": [],
                    "audit": {
                        "action_type": "business_time_updated",
                        "object_type": "setting",
                        "object_id": "businessTime",
                    },
                },
                ensure_ascii=False,
            ).encode("utf-8"),
            method="PUT",
            headers={
                "Origin": self.base_url,
                "Content-Type": "application/json",
                **self._context_headers(
                    conflict_request_id,
                    client_time="2026-07-20T09:31:00+08:00",
                ),
            },
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request, timeout=10)
        with caught.exception as error:
            self.assertEqual(error.code, 409)
            conflict_payload = json.loads(error.read().decode("utf-8"))
        self.assertEqual(conflict_payload["error_code"], "revision_conflict")
        self.assertEqual(conflict_payload["latest_revision"], saved["data_revision"])

        conflict_event = self._audit_event(conflict_request_id)
        self.assertFalse(conflict_event["success"])
        self.assertEqual(conflict_event["operator_name_snapshot"], "更名后的操作员")
        self.assertEqual(conflict_event["device_name_snapshot"], "更名后的电脑")
        self.assertEqual(conflict_event["action_type"], "business_time_updated")
        self.assertEqual(conflict_event["previous_revision"], saved["data_revision"])
        self.assertIsNone(conflict_event["new_revision"])
        self.assertEqual(conflict_event["error_code"], "revision_conflict")
        self.assertEqual(conflict_event["metadata"]["method"], "PUT")
        self.assertEqual(conflict_event["metadata"]["path"], "/api/state")
        self.assertEqual(
            conflict_event["metadata"]["client_time"],
            "2026-07-20T09:31:00+08:00",
        )
        current = self._get_json("/api/state")
        self.assertEqual(current["data_revision"], saved["data_revision"])
        self.assertEqual(current["state"], updated_state)

    def test_portable_export_mutation_and_restore_creates_pre_restore_backup(self) -> None:
        self._register_identity()
        original = self._get_json("/api/state")

        export_request_id = "request-backup-export"
        request = Request(
            self.base_url + "/api/backups/export",
            data=json.dumps(
                {
                    "reason": "stage3_acceptance",
                    "audit": {"metadata": {"acceptance_case": "portable_export"}},
                }
            ).encode("utf-8"),
            method="POST",
            headers={
                "Origin": self.base_url,
                "Content-Type": "application/json",
                **self._context_headers(export_request_id),
            },
        )
        with urlopen(request, timeout=20) as response:
            package = response.read()
            response_headers = response.headers
        self.assertEqual(response_headers.get_content_type(), "application/zip")
        self.assertIn("attachment", response_headers.get("Content-Disposition", ""))
        self.assertTrue(package.startswith(b"PK"))
        with zipfile.ZipFile(io.BytesIO(package)) as archive:
            self.assertIn("manifest.json", archive.namelist())
            self.assertIn("course-scheduler.sqlite3", archive.namelist())
            manifest = json.loads(archive.read("manifest.json").decode("utf-8"))
            self.assertEqual(manifest["schema_version"], LATEST_SCHEMA_VERSION)
        self.assertEqual(
            manifest["format"],
            "classswap-public-demo-backup",
        )

        export_event = self._audit_event(export_request_id)
        self.assertTrue(export_event["success"])
        self.assertEqual(export_event["action_type"], "backup_exported")
        self.assertEqual(export_event["previous_revision"], original["data_revision"])
        self.assertEqual(export_event["new_revision"], original["data_revision"])
        self.assertEqual(
            export_event["metadata"]["package_sha256"],
            hashlib.sha256(package).hexdigest(),
        )
        self.assertEqual(export_event["metadata"]["acceptance_case"], "portable_export")

        mutated_state = copy.deepcopy(original["state"])
        mutated_state["businessTime"] = {
            "mode": "manual",
            "manualDate": "2026-07-22",
            "manualTime": "14:30",
        }
        mutated = self._write_json(
            "/api/state",
            {
                "expected_revision": original["data_revision"],
                "state": mutated_state,
                "active_leave_batch": [],
                "generated_plans": [],
            },
            method="PUT",
            headers=self._context_headers("request-before-restore-mutation"),
        )
        self.assertEqual(mutated["data_revision"], original["data_revision"] + 1)

        restore_request_id = "request-backup-restore"
        restored_bytes, _ = self._write_binary(
            "/api/backups/restore",
            package,
            headers=self._context_headers(
                restore_request_id,
                client_time="2026-07-20T09:40:00+08:00",
            ),
        )
        restored = json.loads(restored_bytes.decode("utf-8"))
        self.assertEqual(restored["data_revision"], mutated["data_revision"] + 1)
        self.assertGreater(restored["data_revision"], mutated["data_revision"])
        self.assertEqual(restored["state"], original["state"])
        self.assertEqual(restored["manifest"]["database_sha256"], manifest["database_sha256"])
        automatic_backup_id = restored["automatic_backup_id"]
        self.assertTrue(automatic_backup_id.startswith("backup-"))

        current = self._get_json("/api/state")
        self.assertEqual(current["data_revision"], restored["data_revision"])
        self.assertEqual(current["state"], original["state"])

        with self.server.database.read() as connection:
            automatic_record = connection.execute(
                "SELECT filename, reason, schema_version FROM backups WHERE backup_id=?",
                (automatic_backup_id,),
            ).fetchone()
        self.assertIsNotNone(automatic_record)
        self.assertEqual(automatic_record["reason"], "before_restore")
        self.assertEqual(automatic_record["schema_version"], LATEST_SCHEMA_VERSION)
        automatic_path = self.data_dir / automatic_record["filename"]
        self.assertTrue(automatic_path.is_file())
        self.assertTrue(zipfile.is_zipfile(automatic_path))

        # The automatic package must represent the state immediately before
        # restore, not the older state selected for restoration.
        with self.server.backup_manager.prepare_restore(automatic_path) as prepared:
            with sqlite3.connect(prepared.database_path) as connection:
                backup_revision = int(
                    connection.execute(
                        "SELECT value FROM app_meta WHERE key='data_revision'"
                    ).fetchone()[0]
                )
                backup_business_time = json.loads(
                    connection.execute(
                        "SELECT value_json FROM settings WHERE setting_key='businessTime'"
                    ).fetchone()[0]
                )
        self.assertEqual(backup_revision, mutated["data_revision"])
        self.assertEqual(backup_business_time, mutated_state["businessTime"])

        restore_event = self._audit_event(restore_request_id)
        self.assertTrue(restore_event["success"])
        self.assertEqual(restore_event["action_type"], "backup_restored")
        self.assertEqual(restore_event["operator_name_snapshot"], "验收操作员")
        self.assertEqual(restore_event["device_name_snapshot"], "教务室电脑")
        self.assertEqual(restore_event["previous_revision"], mutated["data_revision"])
        self.assertEqual(restore_event["new_revision"], restored["data_revision"])
        self.assertEqual(
            restore_event["metadata"]["automatic_backup_id"],
            automatic_backup_id,
        )
        self.assertEqual(restore_event["metadata"]["method"], "POST")
        self.assertEqual(restore_event["metadata"]["path"], "/api/backups/restore")

    def test_invalid_restore_preserves_current_state_and_revision(self) -> None:
        self._register_identity()
        initial = self._get_json("/api/state")
        changed_state = copy.deepcopy(initial["state"])
        changed_state["businessTime"] = {
            "mode": "manual",
            "manualDate": "2026-07-23",
            "manualTime": "16:00",
        }
        changed = self._write_json(
            "/api/state",
            {
                "expected_revision": initial["data_revision"],
                "state": changed_state,
                "active_leave_batch": [],
                "generated_plans": [],
            },
            method="PUT",
            headers=self._context_headers("request-before-invalid-restore"),
        )
        before = self._get_json("/api/state")
        self.assertEqual(before["data_revision"], changed["data_revision"])
        with self.server.database.read() as connection:
            backups_before = connection.execute("SELECT COUNT(*) FROM backups").fetchone()[0]

        invalid_request_id = "request-invalid-restore"
        request = Request(
            self.base_url + "/api/backups/restore",
            data=b"this is not a ZIP package",
            method="POST",
            headers={
                "Origin": self.base_url,
                "Content-Type": "application/zip",
                **self._context_headers(
                    invalid_request_id,
                    client_time="2026-07-20T09:50:00+08:00",
                ),
            },
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request, timeout=10)
        with caught.exception as error:
            self.assertEqual(error.code, 400)
            error_payload = json.loads(error.read().decode("utf-8"))
        self.assertEqual(error_payload["error_code"], "invalid_zip")

        after = self._get_json("/api/state")
        self.assertEqual(after, before)
        with self.server.database.read() as connection:
            backups_after = connection.execute("SELECT COUNT(*) FROM backups").fetchone()[0]
        self.assertEqual(backups_after, backups_before)

        failure_event = self._audit_event(invalid_request_id)
        self.assertFalse(failure_event["success"])
        self.assertEqual(failure_event["action_type"], "backup_restored")
        self.assertEqual(failure_event["operator_name_snapshot"], "验收操作员")
        self.assertEqual(failure_event["device_name_snapshot"], "教务室电脑")
        self.assertEqual(failure_event["previous_revision"], before["data_revision"])
        self.assertIsNone(failure_event["new_revision"])
        self.assertEqual(failure_event["error_code"], "invalid_zip")
        self.assertEqual(failure_event["metadata"]["method"], "POST")
        self.assertEqual(failure_event["metadata"]["path"], "/api/backups/restore")

    def test_client_cannot_relabel_state_write_as_backup_restore(self) -> None:
        self._register_identity()
        initial = self._get_json("/api/state")
        state = copy.deepcopy(initial["state"])
        state["businessTime"] = {
            "mode": "manual",
            "manualDate": "2026-07-24",
            "manualTime": "09:00",
        }
        request_id = "request-audit-relabel"
        saved = self._write_json(
            "/api/state",
            {
                "expected_revision": initial["data_revision"],
                "state": state,
                "active_leave_batch": [],
                "generated_plans": [],
                "audit": {
                    "action_type": "backup_restored",
                    "object_type": "backup",
                    "object_id": "spoofed",
                    "metadata": {"path": "spoofed"},
                },
            },
            method="PUT",
            headers=self._context_headers(request_id),
        )
        self.assertEqual(saved["data_revision"], initial["data_revision"] + 1)
        event = self._audit_event(request_id)
        self.assertEqual(event["action_type"], "state_updated")
        self.assertEqual(event["object_type"], "workspace")
        self.assertIsNone(event["object_id"])
        self.assertEqual(event["metadata"]["path"], "/api/state")


if __name__ == "__main__":
    unittest.main()
