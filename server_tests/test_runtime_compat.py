from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from server.app import PROJECT_ROOT, create_server
from server.database import Database


class RuntimeCompatibilityTests(unittest.TestCase):
    def test_legacy_public_filename_moves_once_without_overwriting_new_demo_file(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            old_path = directory / "legacy-demo-state.sqlite3"
            Database(old_path, PROJECT_ROOT / "data" / "seed.json").initialize()
            server = create_server("127.0.0.1", 0, directory)
            try:
                self.assertFalse(old_path.exists())
                self.assertEqual(server.database.path.name, "classswap_demo.sqlite3")
                self.assertEqual(server.database.schema_version(), 3)
            finally:
                server.server_close()
