from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from server.database import Database
from server.state_store import StateStore
from server.statistics import StatisticsService


ROOT = Path(__file__).resolve().parents[1]


class PublicDemoFeaturesTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.database = Database(Path(self.temporary.name) / "classswap_demo.sqlite3", ROOT / "data" / "seed.json")
        self.database.initialize()
        self.store = StateStore(self.database)

    def test_demo_reset_is_repeatable_and_has_calendar_and_current_versions(self) -> None:
        first = self.store.reset_demo_scenario(1)
        self.assertEqual(len(first["model_data"]["courses"]), 168)
        self.assertEqual(len(first["state"]["leaveRequests"]), 4)
        self.assertEqual([item["versionNumber"] for item in first["state"]["versions"]], ["V1", "V2", "V3"])
        self.assertEqual(sum(not item["reverted"] for item in first["state"]["confirmedPlans"]), 1)
        with self.database.read() as connection:
            calendar = connection.execute("SELECT day_type, weekday_override FROM calendar_exceptions ORDER BY date").fetchall()
        self.assertEqual(len(calendar), 5)
        self.assertEqual(calendar[2][0], "makeup_workday")
        second = self.store.reset_demo_scenario(first["data_revision"])
        self.assertEqual(first["state"], second["state"])

    def test_statistics_uses_current_active_moves_not_reverted_plans(self) -> None:
        snapshot = self.store.reset_demo_scenario(1)
        report = StatisticsService(self.database).report({})
        statuses = {item["leave_item_id"]: item["processing_status"] for item in report["leave_details"]}
        self.assertEqual(statuses["demo-leave-personal"], "confirmed_complete")
        self.assertEqual(statuses["demo-leave-official"], "reverted_pending")
        self.assertEqual(statuses["demo-leave-partial"], "confirmed_partial")
        self.assertEqual(statuses["demo-leave-draft"], "draft_pending")
        self.assertEqual(report["overview"]["collaborator_count"], 1)
        self.assertEqual(report["collaboration_statistics"][0]["accepted_periods"], 1)
        self.assertEqual(snapshot["model_data"]["term"]["id"], "demo-2026-H1")
