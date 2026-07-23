from __future__ import annotations

import json
import threading
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from server.app import create_server
from server.semester_templates import build_template_zip


FIXTURE_PACKAGE = Path(__file__).resolve().parents[1] / "fixtures" / "classswap-semester-import-demo-2026-H2.zip"


class Stage5ApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = TemporaryDirectory()
        self.data_dir = Path(self.temporary.name)
        self.server = create_server("127.0.0.1", 0, self.data_dir)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.temporary.cleanup()

    def get(self, path: str) -> dict:
        with urlopen(self.base_url + path, timeout=10) as response:
            return json.loads(response.read().decode("utf-8"))

    def post_json(self, path: str, payload: dict) -> dict:
        request = Request(
            self.base_url + path,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            method="POST",
            headers={"Origin": self.base_url, "Content-Type": "application/json"},
        )
        with urlopen(request, timeout=20) as response:
            return json.loads(response.read().decode("utf-8"))

    def validate(self, source: bytes) -> dict:
        request = Request(
            self.base_url + "/api/semester-import/validate",
            data=source,
            method="POST",
            headers={"Origin": self.base_url, "Content-Type": "application/zip"},
        )
        with urlopen(request, timeout=20) as response:
            return json.loads(response.read().decode("utf-8"))

    def test_invalid_upload_returns_issues_without_changing_existing_data(self) -> None:
        before = self.get("/api/state")
        result = self.validate(b"not a zip")
        self.assertTrue(result["ok"])
        self.assertFalse(result["valid"])
        self.assertEqual(result["issues"][0]["error_code"], "invalid_zip")
        after = self.get("/api/state")
        self.assertEqual(after["data_revision"], before["data_revision"])
        self.assertEqual(after["model_data"], before["model_data"])

    def test_standard_h2_upload_import_activation_and_rollback_flow(self) -> None:
        existing = self.get("/api/semester-import/activation-status")
        self.assertEqual(len(existing["semesters"]), 1)
        self.assertEqual(
            {key: existing["semesters"][0][key] for key in (
                "semester_id", "semester_name", "start_date", "end_date", "is_active",
            )},
            {
                "semester_id": "demo-2026-H1",
                "semester_name": "ClassSwap 2026 上半年演示学期",
                "start_date": "2026-01-01",
                "end_date": "2026-06-30",
                "is_active": True,
            },
        )
        client_a = self.get("/api/state")
        client_b = self.get("/api/state")
        validated = self.validate(FIXTURE_PACKAGE.read_bytes())
        self.assertTrue(validated["valid"])
        job_id = validated["import_job_id"]
        preview = self.post_json("/api/semester-import/preview", {"import_job_id": job_id})
        self.assertTrue(preview["can_commit"])
        self.assertEqual(preview["semester"]["semester_id"], "demo-2026-H2")
        self.assertEqual(preview["semester"]["semester_name"], "ClassSwap 2026 下半年演示学期")
        committed = self.post_json(
            "/api/semester-import/commit",
            {"import_job_id": job_id, "expected_revision": client_a["data_revision"], "confirm_warnings": True},
        )
        self.assertFalse(committed["active"])
        inactive_view = self.get("/api/state")
        self.assertEqual(inactive_view["model_data"]["term"]["id"], "demo-2026-H1")
        with self.server.database.read() as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM semesters WHERE is_active=1").fetchone()[0], 1)
            self.assertEqual(connection.execute("SELECT is_active FROM semesters WHERE semester_id='demo-2026-H2'").fetchone()[0], 0)
        inactive_status = self.get("/api/semester-import/activation-status")
        self.assertEqual([semester["semester_id"] for semester in inactive_status["semesters"]], ["demo-2026-H1", "demo-2026-H2"])
        self.assertEqual([semester["is_active"] for semester in inactive_status["semesters"]], [True, False])
        activated = self.post_json(
            "/api/semester-import/activate",
            {"semester_id": "demo-2026-H2", "expected_revision": committed["data_revision"]},
        )
        self.assertEqual(activated["model_data"]["term"]["id"], "demo-2026-H2")
        self.assertEqual(activated["activation"]["previous_semester"]["semester_id"], "demo-2026-H1")
        self.assertEqual(activated["activation"]["target_semester"]["semester_id"], "demo-2026-H2")
        refreshed_b = self.get("/api/state")
        self.assertEqual(refreshed_b["data_revision"], client_b["data_revision"] + 2)
        self.assertEqual(len(refreshed_b["model_data"]["courses"]), 168)
        active_status = self.get("/api/semester-import/activation-status")
        self.assertEqual(active_status["activation"]["activation_id"], activated["activation"]["activation_id"])
        self.assertEqual([semester["is_active"] for semester in active_status["semesters"]], [False, True])
        rolled_back = self.post_json(
            "/api/semester-import/rollback-activation",
            {"activation_id": activated["activation"]["activation_id"], "expected_revision": activated["data_revision"]},
        )
        self.assertEqual(rolled_back["model_data"]["term"]["id"], "demo-2026-H1")
        self.assertEqual(rolled_back["activation"]["status"], "reverted")
        with self.server.database.read() as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM semesters WHERE is_active=1").fetchone()[0], 1)
            self.assertEqual(connection.execute("SELECT is_active FROM semesters WHERE semester_id='demo-2026-H1'").fetchone()[0], 1)
            self.assertEqual(connection.execute("SELECT is_active FROM semesters WHERE semester_id='demo-2026-H2'").fetchone()[0], 0)
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM weekly_courses WHERE semester_id='demo-2026-H2'").fetchone()[0], 168)
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
            reasons = {row[0] for row in connection.execute("SELECT reason FROM backups")}
            self.assertTrue({"before_semester_import", "before_semester_activation", "before_semester_activation_rollback"}.issubset(reasons))
        actions = {event["action_type"] for event in self.get("/api/audit")["events"]}
        self.assertIn("semester_activated", actions)
        self.assertIn("semester_activation_reverted", actions)

    def test_stale_commit_is_409_and_does_not_create_semester(self) -> None:
        initial = self.get("/api/state")
        job_id = self.validate(build_template_zip())["import_job_id"]
        request = Request(
            self.base_url + "/api/semester-import/commit",
            data=json.dumps({"import_job_id": job_id, "expected_revision": initial["data_revision"] - 1, "confirm_warnings": True}).encode("utf-8"),
            method="POST",
            headers={"Origin": self.base_url, "Content-Type": "application/json"},
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request, timeout=20)
        try:
            self.assertEqual(caught.exception.code, 409)
        finally:
            caught.exception.close()
        self.assertEqual(self.server.database.active_semester_id(), "demo-2026-H1")
        with self.server.database.read() as connection:
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM semesters WHERE semester_id='demo-2026-H2'").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
