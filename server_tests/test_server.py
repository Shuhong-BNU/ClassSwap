from __future__ import annotations

import copy
import json
import socket
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from server.api import trusted_write_origin
from server.app import PROJECT_ROOT, build_parser, create_server
from server.migrations import LATEST_SCHEMA_VERSION


class ServerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.server = create_server("127.0.0.1", 0, Path(self.temporary.name))
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self._stop_server)
        self.base_url = f"http://127.0.0.1:{self.server.server_port}"

    def _stop_server(self) -> None:
        if self.thread.is_alive():
            self.server.shutdown()
            self.thread.join(timeout=3)
        self.server.server_close()

    def _json(self, path: str) -> tuple[dict, object]:
        with urlopen(self.base_url + path, timeout=3) as response:
            return json.loads(response.read().decode("utf-8")), response.headers

    def _write_json(self, path: str, method: str, payload: dict, app_identity: str | None = None) -> dict:
        headers = {
            "Origin": self.base_url,
            "Content-Type": "application/json",
        }
        if app_identity is not None:
            headers["X-App-Identity"] = app_identity
        request = Request(
            self.base_url + path,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            method=method,
            headers=headers,
        )
        with urlopen(request, timeout=5) as response:
            return json.loads(response.read().decode("utf-8"))

    def test_health_and_meta(self) -> None:
        health, headers = self._json("/api/health")
        meta, _ = self._json("/api/meta")
        self.assertTrue(health["ok"])
        self.assertEqual(health["schema_version"], LATEST_SCHEMA_VERSION)
        self.assertEqual(health["app_identity"], "classswap-public-demo")
        self.assertEqual(health["environment"], "public-demo")
        self.assertEqual(health["edition"], "public-demo")
        self.assertEqual(health["port"], self.server.server_port)
        self.assertEqual(health["version"], "2.2.0")
        self.assertEqual(health["release_date"], "2026-07-24")
        self.assertEqual(health["edition_label"], "公开演示版")
        self.assertTrue(health["build_id"])
        self.assertEqual(meta["storage"], "sqlite")
        self.assertEqual(meta["data_revision"], 1)
        self.assertEqual(meta["active_semester_id"], "demo-2026-H1")
        self.assertIsNone(headers.get("Access-Control-Allow-Origin"))

    def test_mismatched_app_identity_rejects_write_without_changing_state(self) -> None:
        snapshot, _ = self._json("/api/state")
        with self.assertRaises(HTTPError) as caught:
            self._write_json(
                "/api/state",
                "PUT",
                {
                    "expected_revision": snapshot["data_revision"],
                    "state": snapshot["state"],
                    "active_leave_batch": snapshot["active_leave_batch"],
                    "generated_plans": snapshot["generated_plans"],
                },
                app_identity="unexpected-demo-client",
            )
        with caught.exception as error:
            self.assertEqual(error.code, 409)
            payload = json.loads(error.read().decode("utf-8"))
        self.assertEqual(payload["error_code"], "app_identity_mismatch")
        self.assertEqual(self._json("/api/state")[0]["data_revision"], snapshot["data_revision"])

    def test_static_index_loads(self) -> None:
        with urlopen(self.base_url + "/", timeout=3) as response:
            body = response.read().decode("utf-8")
        self.assertIn("ClassSwap", body)
        self.assertIn("js/runtime-mode.js", body)
        self.assertIn("js/runtime-config.js", body)

    def test_state_api_projects_structured_sqlite_data(self) -> None:
        snapshot, _ = self._json("/api/state")
        exported, _ = self._json("/api/export/business")
        self.assertEqual(snapshot["data_revision"], 1)
        self.assertEqual(len(snapshot["model_data"]["courses"]), 168)
        self.assertEqual(len(snapshot["state"]["teachers"]), 17)
        self.assertEqual(snapshot["state"]["businessTime"]["mode"], "system")
        self.assertEqual(exported["state"], snapshot["state"])
        self.assertNotIn("model_data", exported)

    def test_two_clients_share_state_and_stale_revision_is_rejected(self) -> None:
        first, _ = self._json("/api/state")
        second, _ = self._json("/api/state")
        self.assertEqual(first["data_revision"], second["data_revision"])
        winning_state = copy.deepcopy(first["state"])
        winning_state["businessTime"] = {
            "mode": "manual",
            "manualDate": "2026-06-01",
            "manualTime": "09:00",
        }
        saved = self._write_json(
            "/api/state",
            "PUT",
            {
                "expected_revision": first["data_revision"],
                "state": winning_state,
                "active_leave_batch": [],
                "generated_plans": [],
            },
        )
        self.assertEqual(saved["data_revision"], 2)
        observed, _ = self._json("/api/state")
        self.assertEqual(observed["state"]["businessTime"], winning_state["businessTime"])

        stale_state = copy.deepcopy(second["state"])
        stale_state["teachers"][0]["name"] = "陈旧写入"
        request = Request(
            self.base_url + "/api/state",
            data=json.dumps(
                {
                    "expected_revision": second["data_revision"],
                    "state": stale_state,
                    "active_leave_batch": [],
                    "generated_plans": [],
                },
                ensure_ascii=False,
            ).encode("utf-8"),
            method="PUT",
            headers={
                "Origin": self.base_url,
                "Content-Type": "application/json",
            },
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request, timeout=5)
        with caught.exception as error:
            self.assertEqual(error.code, 409)
            payload = json.loads(error.read().decode("utf-8"))
        self.assertEqual(payload["error_code"], "revision_conflict")
        self.assertEqual(payload["latest_revision"], 2)
        final, _ = self._json("/api/state")
        self.assertEqual(final["data_revision"], 2)
        self.assertNotEqual(final["state"]["teachers"][0]["name"], "陈旧写入")

    def test_concurrent_writes_have_exactly_one_winner(self) -> None:
        snapshot, _ = self._json("/api/state")
        barrier = threading.Barrier(3)
        outcomes: list[tuple[int, str]] = []
        lock = threading.Lock()

        def write(name: str) -> None:
            state = copy.deepcopy(snapshot["state"])
            state["teachers"][0]["name"] = name
            request = Request(
                self.base_url + "/api/state",
                data=json.dumps(
                    {
                        "expected_revision": snapshot["data_revision"],
                        "state": state,
                        "active_leave_batch": [],
                        "generated_plans": [],
                    },
                    ensure_ascii=False,
                ).encode("utf-8"),
                method="PUT",
                headers={
                    "Origin": self.base_url,
                    "Content-Type": "application/json",
                },
            )
            barrier.wait()
            try:
                with urlopen(request, timeout=5) as response:
                    status = response.status
            except HTTPError as error:
                with error:
                    status = error.code
            with lock:
                outcomes.append((status, name))

        threads = [
            threading.Thread(target=write, args=("客户端A",)),
            threading.Thread(target=write, args=("客户端B",)),
        ]
        for thread in threads:
            thread.start()
        barrier.wait()
        for thread in threads:
            thread.join(timeout=8)
        self.assertEqual(sorted(status for status, _ in outcomes), [200, 409])
        winner = next(name for status, name in outcomes if status == 200)
        final, _ = self._json("/api/state")
        self.assertEqual(final["data_revision"], snapshot["data_revision"] + 1)
        self.assertEqual(final["state"]["teachers"][0]["name"], winner)

    def test_legacy_preview_commit_and_nonempty_protection(self) -> None:
        snapshot, _ = self._json("/api/state")
        state = copy.deepcopy(snapshot["state"])
        state["businessTime"] = {
            "mode": "manual",
            "manualDate": "2026-06-02",
            "manualTime": "10:30",
        }
        text = json.dumps(state, ensure_ascii=False)
        preview = self._write_json(
            "/api/legacy/import/preview", "POST", {"json": text}
        )
        self.assertEqual(preview["summary"]["courses"], 168)
        self.assertFalse(preview["requires_overwrite_confirmation"])
        unchanged, _ = self._json("/api/state")
        self.assertEqual(unchanged["data_revision"], 1)

        imported = self._write_json(
            "/api/legacy/import/commit",
            "POST",
            {
                "json": text,
                "expected_revision": 1,
                "confirm_overwrite": False,
            },
        )
        self.assertEqual(imported["data_revision"], 2)
        self.assertEqual(imported["state"], state)

        request = Request(
            self.base_url + "/api/legacy/import/commit",
            data=json.dumps(
                {
                    "json": text,
                    "expected_revision": 2,
                    "confirm_overwrite": False,
                },
                ensure_ascii=False,
            ).encode("utf-8"),
            method="POST",
            headers={
                "Origin": self.base_url,
                "Content-Type": "application/json",
            },
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request, timeout=5)
        with caught.exception as error:
            self.assertEqual(error.code, 409)
            payload = json.loads(error.read().decode("utf-8"))
        self.assertEqual(payload["error_code"], "database_not_empty")
        final, _ = self._json("/api/state")
        self.assertEqual(final["data_revision"], 2)

    def test_invalid_write_payload_does_not_change_revision(self) -> None:
        request = Request(
            self.base_url + "/api/state",
            data=b'{"expected_revision":"1","state":{}}',
            method="PUT",
            headers={
                "Origin": self.base_url,
                "Content-Type": "application/json",
            },
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request, timeout=5)
        with caught.exception as error:
            self.assertEqual(error.code, 400)
            payload = json.loads(error.read().decode("utf-8"))
        self.assertEqual(payload["error_code"], "invalid_state")
        current, _ = self._json("/api/state")
        self.assertEqual(current["data_revision"], 1)

        nested = copy.deepcopy(current["state"])
        nested["teachers"][0]["additionalCapabilities"]["subjects"] = "数学"
        request = Request(
            self.base_url + "/api/state",
            data=json.dumps(
                {
                    "expected_revision": 1,
                    "state": nested,
                    "active_leave_batch": [],
                    "generated_plans": [],
                },
                ensure_ascii=False,
            ).encode("utf-8"),
            method="PUT",
            headers={
                "Origin": self.base_url,
                "Content-Type": "application/json",
            },
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request, timeout=5)
        with caught.exception as error:
            self.assertEqual(error.code, 400)
            payload = json.loads(error.read().decode("utf-8"))
        self.assertEqual(payload["error_code"], "invalid_state")
        unchanged, _ = self._json("/api/state")
        self.assertEqual(unchanged, current)

    def test_non_public_paths_are_not_served(self) -> None:
        for path in (
            "/runtime/.gitignore",
            "/server/app.py",
            "/data/seed.json",
            "/.git/config",
            "/js/../runtime/.gitignore",
            "/js/%2e%2e/server/app.py",
        ):
            with self.subTest(path=path):
                with self.assertRaises(HTTPError) as caught:
                    urlopen(self.base_url + path, timeout=3)
                with caught.exception as error:
                    self.assertEqual(error.code, 404)

    def test_untrusted_origin_write_is_rejected_before_routing(self) -> None:
        request = Request(
            self.base_url + "/api/not-open",
            data=b"{}",
            method="POST",
            headers={"Origin": "https://attacker.example", "Content-Type": "application/json"},
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request, timeout=3)
        with caught.exception as error:
            self.assertEqual(error.code, 403)
            payload = json.loads(error.read().decode("utf-8"))
            self.assertEqual(payload["error_code"], "untrusted_origin")

    def test_same_origin_write_reaches_router(self) -> None:
        request = Request(
            self.base_url + "/api/not-open",
            data=b"{}",
            method="POST",
            headers={"Origin": self.base_url, "Content-Type": "application/json"},
        )
        with self.assertRaises(HTTPError) as caught:
            urlopen(request, timeout=3)
        with caught.exception as error:
            self.assertEqual(error.code, 404)

    def test_origin_validation_is_exact_and_fails_closed(self) -> None:
        host = f"127.0.0.1:{self.server.server_port}"
        self.assertTrue(trusted_write_origin(f"http://{host}", host))
        self.assertFalse(trusted_write_origin(f"http://localhost:{self.server.server_port}", host))
        self.assertFalse(trusted_write_origin("http://127.0.0.1:1", host))
        self.assertFalse(trusted_write_origin("https://127.0.0.1", host))
        self.assertFalse(trusted_write_origin("http://127.0.0.1:bad", host))
        self.assertFalse(trusted_write_origin("http://127.0.0.1", "127.0.0.1:bad"))

    def test_parser_uses_explicit_data_directory(self) -> None:
        requested = Path(self.temporary.name) / "custom-data"
        args = build_parser().parse_args(["--host", "127.0.0.1", "--port", "9123", "--data-dir", str(requested)])
        self.assertEqual(args.host, "127.0.0.1")
        self.assertEqual(args.port, 9123)
        self.assertEqual(args.data_dir, requested)

    def test_occupied_port_is_not_silently_changed(self) -> None:
        blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        blocker.bind(("127.0.0.1", 0))
        blocker.listen(1)
        self.addCleanup(blocker.close)
        with self.assertRaises(OSError):
            create_server("127.0.0.1", blocker.getsockname()[1], Path(self.temporary.name) / "other")

    def test_file_mode_warning_and_start_scripts_exist(self) -> None:
        mode_script = (PROJECT_ROOT / "js" / "runtime-mode.js").read_text(encoding="utf-8")
        self.assertIn("当前为旧版浏览器本地模式", mode_script)
        self.assertTrue((PROJECT_ROOT / "start.command").exists())
        self.assertTrue((PROJECT_ROOT / "start.bat").exists())


if __name__ == "__main__":
    unittest.main()
