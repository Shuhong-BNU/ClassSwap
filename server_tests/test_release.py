from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from server.release import ReleaseMetadataError, load_release_catalog, resolve_release_metadata


ROOT = Path(__file__).resolve().parents[1]


class ReleaseMetadataTests(unittest.TestCase):
    def test_all_runtime_editions_share_one_core_release(self) -> None:
        catalog = load_release_catalog(ROOT)
        self.assertEqual(catalog["core_version"], "2.2.0")
        self.assertEqual(catalog["release_date"], "2026-07-24")
        labels = {
            "full": "完整版",
            "lite": "精简版",
            "public-demo": "公开演示版",
            "manual-test": "内部测试版",
        }
        for edition, label in labels.items():
            resolved = resolve_release_metadata(edition, ROOT)
            self.assertEqual(resolved["version"], "2.2.0")
            self.assertEqual(resolved["edition"], edition)
            self.assertEqual(resolved["edition_label"], label)

    def test_invalid_catalog_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "data").mkdir()
            payload = json.loads((ROOT / "data" / "release.json").read_text(encoding="utf-8"))
            payload["release_date"] = "invalid"
            (root / "data" / "release.json").write_text(
                json.dumps(payload, ensure_ascii=False), encoding="utf-8"
            )
            with self.assertRaises(ReleaseMetadataError):
                load_release_catalog(root)


if __name__ == "__main__":
    unittest.main()
