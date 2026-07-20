from __future__ import annotations

import hashlib
import json
import sqlite3
import stat
import tempfile
import unittest
import warnings
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock

from server.backup import (
    DATABASE_FILENAME,
    MANIFEST_FILENAME,
    PORTABLE_BACKUP_VERSION,
    PORTABLE_BACKUP_FORMAT,
    BackupError,
    BackupValidationError,
    PortableBackupManager,
    create_sqlite_backup,
)
from server.database import Database
from server.migrations import LATEST_SCHEMA_VERSION


ROOT = Path(__file__).resolve().parents[1]


class PortableBackupTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        root = Path(self.temporary.name)
        self.source_path = root / "source" / "course_scheduler.sqlite3"
        self.target_path = root / "target" / "course_scheduler.sqlite3"
        self.source = Database(self.source_path, ROOT / "data" / "seed.json")
        self.target = Database(self.target_path, ROOT / "data" / "seed.json")
        self.source.initialize()
        self.target.initialize()
        self.manager = PortableBackupManager(self.source_path)

    def test_export_contains_consistent_database_manifest_and_readme(self) -> None:
        with self.source.transaction() as connection:
            connection.execute(
                "INSERT INTO subjects(subject_id, subject_name, status, notes) VALUES (?, ?, 'active', '')",
                ("backup-subject", "备份测试"),
            )
        package = Path(self.temporary.name) / "portable.zip"
        exported_at = datetime(2026, 7, 20, 1, 2, 3, tzinfo=timezone.utc)
        manifest = self.manager.export_package(package, exported_at=exported_at)

        self.assertEqual(manifest["format"], PORTABLE_BACKUP_FORMAT)
        self.assertEqual(manifest["package_version"], PORTABLE_BACKUP_VERSION)
        self.assertEqual(manifest["schema_version"], LATEST_SCHEMA_VERSION)
        self.assertEqual(manifest["exported_at_utc"], "2026-07-20T01:02:03Z")
        self.assertEqual(
            manifest["exported_at_asia_shanghai"], "2026-07-20T09:02:03+08:00"
        )
        with zipfile.ZipFile(package) as archive:
            self.assertEqual(
                set(archive.namelist()), {MANIFEST_FILENAME, DATABASE_FILENAME, "README.txt"}
            )
            self.assertIn("服务运行时请勿直接复制", archive.read("README.txt").decode("utf-8"))
            database_bytes = archive.read(DATABASE_FILENAME)
            self.assertEqual(
                hashlib.sha256(database_bytes).hexdigest(), manifest["database_sha256"]
            )
            self.assertEqual(len(database_bytes), manifest["files"][0]["size"])
        with tempfile.TemporaryDirectory() as extracted:
            database_copy = Path(extracted) / DATABASE_FILENAME
            database_copy.write_bytes(database_bytes)
            self.assertEqual(
                PortableBackupManager(database_copy).supported_schema_versions,
                frozenset({LATEST_SCHEMA_VERSION}),
            )
            connection = sqlite3.connect(database_copy)
            try:
                self.assertEqual(
                    connection.execute(
                        "SELECT subject_name FROM subjects WHERE subject_id='backup-subject'"
                    ).fetchone()[0],
                    "备份测试",
                )
            finally:
                connection.close()

    def test_export_without_readme_declares_only_database(self) -> None:
        package = Path(self.temporary.name) / "without-readme.zip"
        manifest = self.manager.export_package(package, include_readme=False)
        with zipfile.ZipFile(package) as archive:
            self.assertEqual(set(archive.namelist()), {MANIFEST_FILENAME, DATABASE_FILENAME})
        self.assertEqual([item["path"] for item in manifest["files"]], [DATABASE_FILENAME])

    def test_prepare_does_not_change_live_database_and_replace_is_atomic(self) -> None:
        package = Path(self.temporary.name) / "portable.zip"
        self.manager.export_package(package)
        with self.target.transaction() as connection:
            connection.execute(
                "INSERT INTO subjects(subject_id, subject_name, status, notes) VALUES ('target-only', '当前库', 'active', '')"
            )
        original_hash = _sha256(self.target_path)

        target_manager = PortableBackupManager(self.target_path)
        prepared = target_manager.prepare_restore(package)
        self.addCleanup(prepared.close)
        self.assertEqual(_sha256(self.target_path), original_hash)
        self.assertFalse(prepared.closed)
        target_manager.replace_database(prepared)
        self.assertTrue(prepared.installed)
        self.assertEqual(
            _query_one(self.target_path, "SELECT COUNT(*) FROM subjects WHERE subject_id='target-only'"),
            0,
        )
        prepared.close()
        self.assertTrue(prepared.closed)
        with self.assertRaises(BackupError):
            target_manager.replace_database(prepared)

    def test_restore_round_trip_includes_committed_wal_content(self) -> None:
        with self.source.transaction() as connection:
            connection.execute(
                "INSERT INTO subjects(subject_id, subject_name, status, notes) VALUES ('wal-subject', 'WAL数据', 'active', '')"
            )
        package = Path(self.temporary.name) / "wal.zip"
        self.manager.export_package(package)
        restore_manager = PortableBackupManager(self.target_path)
        with restore_manager.prepare_restore(package) as prepared:
            restore_manager.replace_database(prepared)
        self.assertEqual(
            _query_one(
                self.target_path,
                "SELECT subject_name FROM subjects WHERE subject_id='wal-subject'",
            ),
            "WAL数据",
        )

    def test_atomic_replace_failure_keeps_current_database(self) -> None:
        package = Path(self.temporary.name) / "portable.zip"
        self.manager.export_package(package)
        with self.target.transaction() as connection:
            connection.execute(
                "INSERT INTO subjects(subject_id, subject_name, status, notes) VALUES ('keep-me', '保留', 'active', '')"
            )
        target_manager = PortableBackupManager(self.target_path)
        with target_manager.prepare_restore(package) as prepared:
            with mock.patch("server.backup.os.replace", side_effect=OSError("blocked")):
                with self.assertRaises(BackupError):
                    target_manager.replace_database(prepared)
            self.assertFalse(prepared.installed)
            self.assertTrue(prepared.database_path.exists())
        self.assertEqual(
            _query_one(
                self.target_path,
                "SELECT subject_name FROM subjects WHERE subject_id='keep-me'",
            ),
            "保留",
        )

    def test_create_sqlite_backup_compatibility(self) -> None:
        destination = Path(self.temporary.name) / "legacy-backup.sqlite3"
        create_sqlite_backup(self.source_path, destination)
        self.assertTrue(destination.is_file())
        self.assertEqual(
            _query_one(destination, "SELECT COUNT(*) FROM weekly_courses"), 168
        )
        with self.assertRaises(BackupError):
            create_sqlite_backup(self.source_path, self.source_path)

    def test_invalid_zip_is_rejected(self) -> None:
        invalid = Path(self.temporary.name) / "invalid.zip"
        invalid.write_bytes(b"not a ZIP")
        with self.assertRaisesRegex(BackupValidationError, "valid ZIP") as context:
            self.manager.prepare_restore(invalid)
        self.assertEqual(context.exception.code, "invalid_zip")

    def test_bad_hash_is_rejected_and_live_database_is_unchanged(self) -> None:
        package = Path(self.temporary.name) / "portable.zip"
        self.manager.export_package(package)
        original_hash = _sha256(self.target_path)
        broken = Path(self.temporary.name) / "bad-hash.zip"

        def replace_hashes(manifest: dict[str, object]) -> None:
            manifest["database_sha256"] = "0" * 64
            for item in manifest["files"]:
                if item["path"] == DATABASE_FILENAME:
                    item["sha256"] = "0" * 64

        self._rewrite_package(package, broken, manifest_edit=replace_hashes)
        with self.assertRaises(BackupValidationError) as context:
            PortableBackupManager(self.target_path).prepare_restore(broken)
        self.assertEqual(context.exception.code, "checksum_mismatch")
        self.assertEqual(_sha256(self.target_path), original_hash)

    def test_unknown_schema_is_rejected(self) -> None:
        package = Path(self.temporary.name) / "portable.zip"
        self.manager.export_package(package)
        broken = Path(self.temporary.name) / "unknown-schema.zip"
        self._rewrite_package(package, broken, manifest_edit=lambda item: item.update({"schema_version": 999}))
        with self.assertRaises(BackupValidationError) as context:
            PortableBackupManager(self.target_path).prepare_restore(broken)
        self.assertEqual(context.exception.code, "incompatible_schema")

    def test_manifest_and_actual_schema_mismatch_is_rejected(self) -> None:
        package = Path(self.temporary.name) / "portable.zip"
        self.manager.export_package(package)
        broken = Path(self.temporary.name) / "schema-mismatch.zip"
        with zipfile.ZipFile(package) as archive:
            manifest = json.loads(archive.read(MANIFEST_FILENAME))
            database_bytes = archive.read(DATABASE_FILENAME)
            readme = archive.read("README.txt")
        altered = Path(self.temporary.name) / "altered.sqlite3"
        altered.write_bytes(database_bytes)
        connection = sqlite3.connect(altered)
        try:
            connection.execute(
                "DELETE FROM schema_meta WHERE schema_version = ?", (LATEST_SCHEMA_VERSION,)
            )
            connection.commit()
            connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        finally:
            connection.close()
        manifest["database_sha256"] = _sha256(altered)
        for item in manifest["files"]:
            if item["path"] == DATABASE_FILENAME:
                item["sha256"] = manifest["database_sha256"]
                item["size"] = altered.stat().st_size
        self._write_package(
            broken,
            manifest,
            {DATABASE_FILENAME: altered.read_bytes(), "README.txt": readme},
        )
        manager = PortableBackupManager(
            self.target_path,
            supported_schema_versions={1, LATEST_SCHEMA_VERSION},
        )
        with self.assertRaises(BackupValidationError) as context:
            manager.prepare_restore(broken)
        self.assertEqual(context.exception.code, "schema_mismatch")

    def test_undeclared_path_traversal_and_symlink_entries_are_rejected(self) -> None:
        package = Path(self.temporary.name) / "portable.zip"
        self.manager.export_package(package)

        undeclared = Path(self.temporary.name) / "undeclared.zip"
        self._rewrite_package(package, undeclared, extra={"extra.txt": b"not declared"})
        with self.assertRaises(BackupValidationError) as context:
            self.manager.prepare_restore(undeclared)
        self.assertEqual(context.exception.code, "undeclared_file")

        traversal = Path(self.temporary.name) / "traversal.zip"
        self._rewrite_package(package, traversal, extra={"../outside.txt": b"escape"})
        with self.assertRaises(BackupValidationError) as context:
            self.manager.prepare_restore(traversal)
        self.assertEqual(context.exception.code, "unsafe_path")

        backslash = Path(self.temporary.name) / "backslash.zip"
        self._rewrite_package(package, backslash, extra={r"nested\evil.txt": b"escape"})
        with self.assertRaises(BackupValidationError) as context:
            self.manager.prepare_restore(backslash)
        self.assertEqual(context.exception.code, "unsafe_path")

        for name in ("/absolute.txt", "C:/windows-drive.txt"):
            with self.subTest(name=name):
                absolute = Path(self.temporary.name) / (
                    hashlib.sha256(name.encode()).hexdigest() + ".zip"
                )
                self._rewrite_package(package, absolute, extra={name: b"escape"})
                with self.assertRaises(BackupValidationError) as context:
                    self.manager.prepare_restore(absolute)
                self.assertEqual(context.exception.code, "unsafe_path")

        symlink = Path(self.temporary.name) / "symlink.zip"
        with zipfile.ZipFile(package) as archive:
            manifest = json.loads(archive.read(MANIFEST_FILENAME))
            payloads = {
                name: archive.read(name)
                for name in archive.namelist()
                if name != MANIFEST_FILENAME
            }
        with zipfile.ZipFile(symlink, "w") as archive:
            archive.writestr(MANIFEST_FILENAME, json.dumps(manifest).encode())
            for name, value in payloads.items():
                archive.writestr(name, value)
            symlink_info = zipfile.ZipInfo("link")
            symlink_info.create_system = 3
            symlink_info.external_attr = (stat.S_IFLNK | 0o777) << 16
            archive.writestr(symlink_info, DATABASE_FILENAME.encode())
        with self.assertRaises(BackupValidationError) as context:
            self.manager.prepare_restore(symlink)
        self.assertEqual(context.exception.code, "invalid_entry_type")

    def test_duplicate_zip_entry_is_rejected(self) -> None:
        package = Path(self.temporary.name) / "portable.zip"
        self.manager.export_package(package)
        duplicate = Path(self.temporary.name) / "duplicate.zip"
        with zipfile.ZipFile(package) as source:
            entries = {name: source.read(name) for name in source.namelist()}
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(duplicate, "w") as archive:
                for name, value in entries.items():
                    archive.writestr(name, value)
                archive.writestr(DATABASE_FILENAME, entries[DATABASE_FILENAME])
        with self.assertRaises(BackupValidationError) as context:
            self.manager.prepare_restore(duplicate)
        self.assertEqual(context.exception.code, "duplicate_entry")

    def test_foreign_key_failure_is_rejected(self) -> None:
        package = Path(self.temporary.name) / "portable.zip"
        self.manager.export_package(package)
        broken = Path(self.temporary.name) / "foreign-key.zip"
        with zipfile.ZipFile(package) as archive:
            manifest = json.loads(archive.read(MANIFEST_FILENAME))
            database_bytes = archive.read(DATABASE_FILENAME)
            readme = archive.read("README.txt")
        altered = Path(self.temporary.name) / "broken.sqlite3"
        altered.write_bytes(database_bytes)
        connection = sqlite3.connect(altered)
        try:
            connection.execute("PRAGMA foreign_keys=OFF")
            connection.execute(
                """
                UPDATE weekly_courses SET teacher_id='missing-teacher'
                WHERE rowid=(SELECT rowid FROM weekly_courses LIMIT 1)
                """
            )
            connection.commit()
            self.assertTrue(connection.execute("PRAGMA foreign_key_check").fetchall())
            connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
        finally:
            connection.close()
        digest = _sha256(altered)
        manifest["database_sha256"] = digest
        for item in manifest["files"]:
            if item["path"] == DATABASE_FILENAME:
                item["sha256"] = digest
                item["size"] = altered.stat().st_size
        self._write_package(
            broken,
            manifest,
            {DATABASE_FILENAME: altered.read_bytes(), "README.txt": readme},
        )
        with self.assertRaises(BackupValidationError) as context:
            self.manager.prepare_restore(broken)
        self.assertEqual(context.exception.code, "sqlite_foreign_key_failed")

    def test_corrupt_sqlite_with_matching_package_hash_is_rejected(self) -> None:
        package = Path(self.temporary.name) / "portable.zip"
        self.manager.export_package(package)
        with zipfile.ZipFile(package) as archive:
            manifest = json.loads(archive.read(MANIFEST_FILENAME))
            readme = archive.read("README.txt")
        invalid_database = b"this hash is valid but this is not a SQLite database"
        digest = hashlib.sha256(invalid_database).hexdigest()
        manifest["database_sha256"] = digest
        for item in manifest["files"]:
            if item["path"] == DATABASE_FILENAME:
                item["sha256"] = digest
                item["size"] = len(invalid_database)
        broken = Path(self.temporary.name) / "corrupt-sqlite.zip"
        self._write_package(
            broken,
            manifest,
            {DATABASE_FILENAME: invalid_database, "README.txt": readme},
        )
        with self.assertRaises(BackupValidationError) as context:
            self.manager.prepare_restore(broken)
        self.assertEqual(context.exception.code, "sqlite_integrity_failed")

    def test_close_releases_staged_restore_and_no_live_sidecars_survive_replace(self) -> None:
        package = Path(self.temporary.name) / "portable.zip"
        self.manager.export_package(package)
        manager = PortableBackupManager(self.target_path)
        prepared = manager.prepare_restore(package)
        staged = prepared.database_path
        prepared.close()
        self.assertFalse(staged.exists())
        prepared_again = manager.prepare_restore(package)
        manager.replace_database(prepared_again)
        prepared_again.close()
        self.assertFalse(Path(str(self.target_path) + "-wal").exists())
        self.assertFalse(Path(str(self.target_path) + "-shm").exists())

    def _rewrite_package(
        self,
        source: Path,
        destination: Path,
        *,
        manifest_edit: object | None = None,
        extra: dict[str, bytes] | None = None,
    ) -> None:
        with zipfile.ZipFile(source) as archive:
            manifest = json.loads(archive.read(MANIFEST_FILENAME))
            payloads = {
                name: archive.read(name)
                for name in archive.namelist()
                if name != MANIFEST_FILENAME
            }
        if manifest_edit is not None:
            manifest_edit(manifest)
        payloads.update(extra or {})
        self._write_package(destination, manifest, payloads)

    def _write_package(
        self,
        destination: Path,
        manifest: dict[str, object],
        payloads: dict[str, bytes],
    ) -> None:
        with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr(
                MANIFEST_FILENAME,
                (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode(),
            )
            for name, value in payloads.items():
                archive.writestr(name, value)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _query_one(path: Path, sql: str) -> object:
    connection = sqlite3.connect(path)
    try:
        return connection.execute(sql).fetchone()[0]
    finally:
        connection.close()


if __name__ == "__main__":
    unittest.main()
