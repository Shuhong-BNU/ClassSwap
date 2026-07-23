"""Consistent SQLite backups and validated portable migration packages.

The portable restore API is intentionally split in two.  ``prepare_restore``
does not touch the live database: it validates the ZIP and leaves a checked
SQLite file in a temporary directory.  ``replace_database`` is the small,
separate operation that callers run only after taking their datademo-course-wide
lock and creating the required pre-restore backup.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import tempfile
import unicodedata
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Iterable

from . import APPLICATION_VERSION
from .migrations import LATEST_SCHEMA_VERSION


PORTABLE_BACKUP_FORMAT = "classswap-public-demo-backup"
PORTABLE_BACKUP_VERSION = 1
MANIFEST_FILENAME = "manifest.json"
DATABASE_FILENAME = "course-scheduler.sqlite3"
README_FILENAME = "README.txt"
CHECKSUM_ALGORITHM = "SHA-256"

MAX_ARCHIVE_ENTRIES = 32
MAX_MANIFEST_SIZE = 1024 * 1024
MAX_TOTAL_UNCOMPRESSED_SIZE = 256 * 1024 * 1024

_REQUIRED_TABLES = {
    "schema_meta",
    "app_meta",
    "operators",
    "devices",
    "settings",
    "semesters",
    "teachers",
    "subjects",
    "grades",
    "periods",
    "teacher_capabilities",
    "teacher_subject_overrides",
    "teacher_grade_overrides",
    "weekly_courses",
    "calendar_exceptions",
    "blocked_slots",
    "leave_batches",
    "leave_items",
    "plans",
    "plan_moves",
    "schedule_versions",
    "schedule_version_moves",
    "audit_events",
    "backups",
    "import_jobs",
    "import_files",
    "plan_leave_items",
    "semester_activation_history",
}

_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:")
_ASIA_SHANGHAI = timezone(timedelta(hours=8), name="Asia/Shanghai")

_README = """ClassSwap完整迁移包

本 ZIP 包由系统使用 SQLite 一致性备份生成。请在系统的“恢复完整迁移包”功能中恢复。
服务运行时请勿直接复制 SQLite 数据库；停止服务后可以复制整个项目文件夹，但更推荐使用完整迁移包。
"""


class BackupError(RuntimeError):
    """Base exception for portable backup operations."""


class BackupValidationError(BackupError):
    """A package is unsafe, malformed, corrupt, or incompatible."""

    def __init__(self, message: str, *, code: str = "invalid_backup") -> None:
        super().__init__(message)
        self.code = code


class PreparedRestore:
    """A validated restore staged in a temporary directory.

    Instances are context managers.  Their staged database remains available
    until ``close`` is called or the context exits.  Only the manager that
    prepared an instance may install it.
    """

    def __init__(
        self,
        *,
        manager: "PortableBackupManager",
        package_path: Path,
        database_path: Path,
        manifest: dict[str, Any],
        temporary_directory: tempfile.TemporaryDirectory,
    ) -> None:
        self.package_path = package_path
        self.database_path = database_path
        self.manifest = manifest
        self._manager = manager
        self._temporary_directory = temporary_directory
        self._expected_database_sha256 = str(manifest["database_sha256"])
        self._expected_schema_version = int(manifest["schema_version"])
        self._closed = False
        self._installed = False

    @property
    def closed(self) -> bool:
        return self._closed

    @property
    def installed(self) -> bool:
        return self._installed

    def close(self) -> None:
        if not self._closed:
            self._temporary_directory.cleanup()
            self._closed = True

    def __enter__(self) -> "PreparedRestore":
        self._require_available()
        return self

    def __exit__(self, exc_type: object, exc: object, traceback: object) -> None:
        self.close()

    def _require_available(self) -> None:
        if self._closed:
            raise BackupError("The prepared restore has already been closed.")
        if self._installed:
            raise BackupError("The prepared restore has already been installed.")

    def _mark_installed(self) -> None:
        self._installed = True


class PortableBackupManager:
    """Export and validate portable backups for one SQLite database path."""

    def __init__(
        self,
        database_path: Path,
        *,
        application_version: str = APPLICATION_VERSION,
        supported_schema_versions: Iterable[int] | None = None,
    ) -> None:
        self.database_path = Path(database_path).resolve()
        self.application_version = application_version
        versions = (
            frozenset({LATEST_SCHEMA_VERSION})
            if supported_schema_versions is None
            else frozenset(supported_schema_versions)
        )
        if not versions or any(not _is_plain_int(item) or item < 1 for item in versions):
            raise ValueError("supported_schema_versions must contain positive integers")
        if not isinstance(application_version, str) or not application_version.strip():
            raise ValueError("application_version must be a non-empty string")
        self.supported_schema_versions = versions

    def export_package(
        self,
        destination: Path,
        *,
        include_readme: bool = True,
        exported_at: datetime | None = None,
    ) -> dict[str, Any]:
        """Create a portable ZIP using SQLite's online backup API.

        The destination itself is written atomically.  This method can be
        called while the service is running, but the caller may still choose
        to serialize it with higher-level operations for audit ordering.
        """

        destination = Path(destination).resolve()
        if destination == self.database_path:
            raise BackupError("The backup package cannot replace the source database.")
        destination.parent.mkdir(parents=True, exist_ok=True)

        instant = exported_at or datetime.now(timezone.utc)
        if instant.tzinfo is None or instant.utcoffset() is None:
            raise ValueError("exported_at must be timezone-aware")
        instant_utc = instant.astimezone(timezone.utc)

        with tempfile.TemporaryDirectory(
            prefix=".portable-backup-export-", dir=destination.parent
        ) as temporary_name:
            temporary_root = Path(temporary_name)
            consistent_database = temporary_root / DATABASE_FILENAME
            create_sqlite_backup(self.database_path, consistent_database)
            schema_version = _inspect_database(consistent_database)
            if schema_version not in self.supported_schema_versions:
                raise BackupValidationError(
                    f"Database schema {schema_version} is not supported for export.",
                    code="incompatible_schema",
                )

            database_sha256 = _sha256_file(consistent_database)
            files: list[dict[str, Any]] = [
                {
                    "path": DATABASE_FILENAME,
                    "role": "database",
                    "media_type": "application/vnd.sqlite3",
                    "size": consistent_database.stat().st_size,
                    "sha256": database_sha256,
                }
            ]
            readme_bytes: bytes | None = None
            if include_readme:
                readme_bytes = _README.encode("utf-8")
                files.append(
                    {
                        "path": README_FILENAME,
                        "role": "documentation",
                        "media_type": "text/plain; charset=utf-8",
                        "size": len(readme_bytes),
                        "sha256": hashlib.sha256(readme_bytes).hexdigest(),
                    }
                )

            manifest: dict[str, Any] = {
                "format": PORTABLE_BACKUP_FORMAT,
                "package_version": PORTABLE_BACKUP_VERSION,
                "schema_version": schema_version,
                "application_version": self.application_version,
                "exported_at_utc": _format_utc(instant_utc),
                "exported_at_asia_shanghai": _format_asia_shanghai(instant_utc),
                "checksum_algorithm": CHECKSUM_ALGORITHM,
                "database_file": DATABASE_FILENAME,
                "database_sha256": database_sha256,
                "files": files,
            }
            _write_package_atomically(
                destination,
                manifest,
                consistent_database,
                readme_bytes=readme_bytes,
            )
            return manifest

    def prepare_restore(
        self,
        package_path: Path,
        *,
        staging_parent: Path | None = None,
    ) -> PreparedRestore:
        """Validate and stage a package without changing the live database."""

        package_path = Path(package_path).resolve()
        if not package_path.is_file():
            raise BackupValidationError(
                "The selected backup package is not a readable file.",
                code="invalid_zip",
            )

        parent = (
            self.database_path.parent
            if staging_parent is None
            else Path(staging_parent).resolve()
        )
        parent.mkdir(parents=True, exist_ok=True)
        temporary_directory: tempfile.TemporaryDirectory | None = None
        try:
            try:
                archive = zipfile.ZipFile(package_path, mode="r", allowZip64=True)
            except (OSError, zipfile.BadZipFile, zipfile.LargeZipFile) as exc:
                raise BackupValidationError(
                    "The selected file is not a valid ZIP backup package.",
                    code="invalid_zip",
                ) from exc

            with archive:
                entries = _validate_archive_entries(archive)
                manifest_info = entries.get(MANIFEST_FILENAME)
                if manifest_info is None:
                    raise BackupValidationError(
                        "The backup package does not contain manifest.json.",
                        code="invalid_manifest",
                    )
                if manifest_info.file_size > MAX_MANIFEST_SIZE:
                    raise BackupValidationError(
                        "manifest.json is too large.", code="invalid_manifest"
                    )
                manifest = _read_manifest(archive, manifest_info)
                file_metadata = self._validate_manifest(manifest, entries)

                temporary_directory = tempfile.TemporaryDirectory(
                    prefix=".portable-backup-restore-", dir=parent
                )
                staging_root = Path(temporary_directory.name)
                extracted_paths: dict[str, Path] = {}
                for path, metadata in file_metadata.items():
                    target = _safe_staging_path(staging_root, path)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    _extract_and_verify(
                        archive,
                        entries[path],
                        target,
                        expected_size=metadata["size"],
                        expected_sha256=metadata["sha256"],
                    )
                    extracted_paths[path] = target

            database_file = str(manifest["database_file"])
            staged_database = extracted_paths[database_file]
            actual_schema_version = _inspect_database(staged_database)
            manifest_schema_version = int(manifest["schema_version"])
            if actual_schema_version != manifest_schema_version:
                raise BackupValidationError(
                    "The manifest schema_version does not match the SQLite database.",
                    code="schema_mismatch",
                )
            if actual_schema_version not in self.supported_schema_versions:
                raise BackupValidationError(
                    f"Database schema {actual_schema_version} is not supported.",
                    code="incompatible_schema",
                )

            return PreparedRestore(
                manager=self,
                package_path=package_path,
                database_path=staged_database,
                manifest=manifest,
                temporary_directory=temporary_directory,
            )
        except BackupValidationError:
            if temporary_directory is not None:
                temporary_directory.cleanup()
            raise
        except (OSError, sqlite3.Error, zipfile.BadZipFile, RuntimeError) as exc:
            if temporary_directory is not None:
                temporary_directory.cleanup()
            raise BackupValidationError(
                "The backup package could not be read or validated.",
                code="invalid_backup",
            ) from exc

    def replace_database(self, prepared: PreparedRestore) -> dict[str, Any]:
        """Atomically install a prepared restore.

        The caller must hold its datademo-course-wide lock and must have completed the
        required pre-restore backup before calling this method.  No migrations
        are run here: an incompatible package is rejected during preparation.
        """

        if not isinstance(prepared, PreparedRestore) or prepared._manager is not self:
            raise BackupError("The prepared restore belongs to a different manager.")
        prepared._require_available()

        if _sha256_file(prepared.database_path) != prepared._expected_database_sha256:
            raise BackupValidationError(
                "The staged database changed after validation.",
                code="checksum_mismatch",
            )
        schema_version = _inspect_database(prepared.database_path)
        if schema_version != prepared._expected_schema_version:
            raise BackupValidationError(
                "The staged database schema changed after validation.",
                code="schema_mismatch",
            )

        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        candidate = prepared.database_path
        copied_candidate: Path | None = None
        try:
            if candidate.parent.stat().st_dev != self.database_path.parent.stat().st_dev:
                descriptor, candidate_name = tempfile.mkstemp(
                    prefix=".portable-backup-install-",
                    suffix=".sqlite3",
                    dir=self.database_path.parent,
                )
                os.close(descriptor)
                copied_candidate = Path(candidate_name)
                shutil.copyfile(candidate, copied_candidate)
                if _sha256_file(copied_candidate) != prepared._expected_database_sha256:
                    raise BackupValidationError(
                        "The staged database changed while preparing installation.",
                        code="checksum_mismatch",
                    )
                candidate = copied_candidate

            candidate.chmod(0o600)
            _fsync_file(candidate)
            self._checkpoint_existing_database()
            os.replace(candidate, self.database_path)
            copied_candidate = None
            prepared._mark_installed()
            _best_effort_fsync_directory(self.database_path.parent)
            return prepared.manifest
        except BackupValidationError:
            raise
        except (OSError, sqlite3.Error) as exc:
            raise BackupError("The validated database could not be installed atomically.") from exc
        finally:
            if copied_candidate is not None:
                copied_candidate.unlink(missing_ok=True)

    def _validate_manifest(
        self,
        manifest: dict[str, Any],
        entries: dict[str, zipfile.ZipInfo],
    ) -> dict[str, dict[str, Any]]:
        if manifest.get("format") != PORTABLE_BACKUP_FORMAT:
            raise BackupValidationError(
                "The backup format identifier is not supported.",
                code="unsupported_package",
            )
        if manifest.get("package_version") != PORTABLE_BACKUP_VERSION:
            raise BackupValidationError(
                "The backup package version is not supported.",
                code="unsupported_package",
            )
        schema_version = manifest.get("schema_version")
        if not _is_plain_int(schema_version) or schema_version < 1:
            raise BackupValidationError(
                "manifest.json has an invalid schema_version.",
                code="invalid_manifest",
            )
        if schema_version not in self.supported_schema_versions:
            raise BackupValidationError(
                f"Database schema {schema_version} is not supported.",
                code="incompatible_schema",
            )
        if not _is_nonempty_string(manifest.get("application_version")):
            raise BackupValidationError(
                "manifest.json has an invalid application_version.",
                code="invalid_manifest",
            )
        if manifest.get("checksum_algorithm") != CHECKSUM_ALGORITHM:
            raise BackupValidationError(
                "The package checksum algorithm is not supported.",
                code="unsupported_package",
            )
        _validate_export_times(manifest)

        database_file = manifest.get("database_file")
        if not isinstance(database_file, str):
            raise BackupValidationError(
                "manifest.json has no valid database_file.",
                code="invalid_manifest",
            )
        _validate_archive_path(database_file)
        database_sha256 = manifest.get("database_sha256")
        if not _is_sha256(database_sha256):
            raise BackupValidationError(
                "manifest.json has an invalid database_sha256.",
                code="invalid_manifest",
            )

        raw_files = manifest.get("files")
        if not isinstance(raw_files, list) or not raw_files:
            raise BackupValidationError(
                "manifest.json must declare its package files.",
                code="invalid_manifest",
            )
        metadata_by_path: dict[str, dict[str, Any]] = {}
        portable_names: set[str] = set()
        database_roles = 0
        total_size = 0
        for item in raw_files:
            if not isinstance(item, dict):
                raise BackupValidationError(
                    "manifest.json contains invalid file metadata.",
                    code="invalid_manifest",
                )
            path = item.get("path")
            if not isinstance(path, str):
                raise BackupValidationError(
                    "A declared file has no valid path.", code="invalid_manifest"
                )
            _validate_archive_path(path)
            if path == MANIFEST_FILENAME:
                raise BackupValidationError(
                    "manifest.json cannot declare itself as a payload file.",
                    code="invalid_manifest",
                )
            portable_name = _portable_name(path)
            if path in metadata_by_path or portable_name in portable_names:
                raise BackupValidationError(
                    f"Duplicate declared file path: {path}",
                    code="duplicate_entry",
                )
            portable_names.add(portable_name)

            role = item.get("role")
            media_type = item.get("media_type")
            size = item.get("size")
            sha256 = item.get("sha256")
            if not _is_nonempty_string(role) or not _is_nonempty_string(media_type):
                raise BackupValidationError(
                    f"Invalid metadata for declared file: {path}",
                    code="invalid_manifest",
                )
            if not _is_plain_int(size) or size < 0 or not _is_sha256(sha256):
                raise BackupValidationError(
                    f"Invalid size or checksum for declared file: {path}",
                    code="invalid_manifest",
                )
            total_size += size
            if total_size > MAX_TOTAL_UNCOMPRESSED_SIZE:
                raise BackupValidationError(
                    "The backup package is too large.", code="invalid_backup"
                )
            if role == "database":
                database_roles += 1
            metadata_by_path[path] = item

        if database_roles != 1:
            raise BackupValidationError(
                "The package must declare exactly one database file.",
                code="invalid_manifest",
            )
        database_metadata = metadata_by_path.get(database_file)
        if database_metadata is None or database_metadata.get("role") != "database":
            raise BackupValidationError(
                "database_file does not identify the declared database payload.",
                code="invalid_manifest",
            )
        if database_metadata["sha256"] != database_sha256:
            raise BackupValidationError(
                "database_sha256 does not match the database file metadata.",
                code="invalid_manifest",
            )

        expected_entries = {MANIFEST_FILENAME, *metadata_by_path}
        actual_entries = set(entries)
        undeclared = sorted(actual_entries - expected_entries)
        missing = sorted(expected_entries - actual_entries)
        if undeclared:
            raise BackupValidationError(
                f"The package contains undeclared files: {', '.join(undeclared)}",
                code="undeclared_file",
            )
        if missing:
            raise BackupValidationError(
                f"The package is missing declared files: {', '.join(missing)}",
                code="missing_file",
            )
        for path, metadata in metadata_by_path.items():
            if entries[path].file_size != metadata["size"]:
                raise BackupValidationError(
                    f"Declared size does not match ZIP metadata for {path}.",
                    code="checksum_mismatch",
                )
        return metadata_by_path

    def _checkpoint_existing_database(self) -> None:
        if not self.database_path.exists():
            return
        try:
            connection = sqlite3.connect(
                _sqlite_uri(self.database_path, mode="rw"), timeout=5.0, uri=True
            )
        except sqlite3.Error as exc:
            raise BackupError(
                "The current database could not be opened before replacement."
            ) from exc
        try:
            checkpoint = connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
            if checkpoint is not None and int(checkpoint[0]) != 0:
                raise BackupError(
                    "The current database is busy and cannot be safely replaced."
                )
        finally:
            connection.close()
        for suffix in ("-wal", "-shm", "-journal"):
            Path(str(self.database_path) + suffix).unlink(missing_ok=True)


def create_sqlite_backup(source: Path, destination: Path) -> None:
    """Create a consistent standalone SQLite backup and atomically publish it.

    ``source`` is opened read-only and is never copied as raw bytes, so WAL
    content committed while the service is running is included correctly.
    """

    source = Path(source).resolve()
    destination = Path(destination).resolve()
    if source == destination:
        raise BackupError("SQLite backup source and destination must differ.")
    if not source.is_file():
        raise BackupError("SQLite backup source does not exist.")
    destination.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=".sqlite-backup-", suffix=".sqlite3", dir=destination.parent
    )
    os.close(descriptor)
    temporary_path = Path(temporary_name)
    temporary_path.unlink()
    try:
        source_connection: sqlite3.Connection | None = None
        destination_connection: sqlite3.Connection | None = None
        try:
            source_connection = sqlite3.connect(
                _sqlite_uri(source, mode="ro"), timeout=5.0, uri=True
            )
            destination_connection = sqlite3.connect(temporary_path, timeout=5.0)
            source_connection.execute("PRAGMA query_only = ON")
            source_connection.backup(destination_connection)
            destination_connection.commit()
        finally:
            if destination_connection is not None:
                destination_connection.close()
            if source_connection is not None:
                source_connection.close()
        temporary_path.chmod(0o600)
        _fsync_file(temporary_path)
        os.replace(temporary_path, destination)
        _best_effort_fsync_directory(destination.parent)
    except (OSError, sqlite3.Error) as exc:
        temporary_path.unlink(missing_ok=True)
        raise BackupError("Could not create a consistent SQLite backup.") from exc


def export_portable_backup(
    source: Path,
    destination: Path,
    *,
    application_version: str = APPLICATION_VERSION,
) -> dict[str, Any]:
    """Functional convenience wrapper around ``PortableBackupManager``."""

    return PortableBackupManager(
        source, application_version=application_version
    ).export_package(destination)


def prepare_portable_restore(
    package_path: Path,
    destination_database: Path,
    *,
    application_version: str = APPLICATION_VERSION,
) -> PreparedRestore:
    """Functional convenience wrapper for callers that retain the result."""

    manager = PortableBackupManager(
        destination_database, application_version=application_version
    )
    return manager.prepare_restore(package_path)


def replace_database_from_prepared(prepared: PreparedRestore) -> dict[str, Any]:
    """Install a functional-wrapper restore under the caller's database lock."""

    return prepared._manager.replace_database(prepared)


def _write_package_atomically(
    destination: Path,
    manifest: dict[str, Any],
    database_path: Path,
    *,
    readme_bytes: bytes | None,
) -> None:
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=".portable-backup-package-", suffix=".zip", dir=destination.parent
    )
    os.close(descriptor)
    temporary_path = Path(temporary_name)
    manifest_bytes = (
        json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    ).encode("utf-8")
    try:
        with zipfile.ZipFile(
            temporary_path,
            mode="w",
            compression=zipfile.ZIP_DEFLATED,
            compresslevel=6,
            allowZip64=True,
        ) as archive:
            archive.writestr(MANIFEST_FILENAME, manifest_bytes)
            archive.write(database_path, DATABASE_FILENAME)
            if readme_bytes is not None:
                archive.writestr(README_FILENAME, readme_bytes)
        _fsync_file(temporary_path)
        os.replace(temporary_path, destination)
        _best_effort_fsync_directory(destination.parent)
    except (OSError, RuntimeError, zipfile.BadZipFile) as exc:
        temporary_path.unlink(missing_ok=True)
        raise BackupError("Could not write the portable backup package.") from exc


def _validate_archive_entries(
    archive: zipfile.ZipFile,
) -> dict[str, zipfile.ZipInfo]:
    infos = archive.infolist()
    if not infos or len(infos) > MAX_ARCHIVE_ENTRIES:
        raise BackupValidationError(
            "The ZIP has an invalid number of entries.", code="invalid_zip"
        )
    entries: dict[str, zipfile.ZipInfo] = {}
    portable_names: set[str] = set()
    total_size = 0
    for info in infos:
        name = info.filename
        _validate_archive_path(name)
        portable_name = _portable_name(name)
        if name in entries or portable_name in portable_names:
            raise BackupValidationError(
                f"Duplicate ZIP entry: {name}", code="duplicate_entry"
            )
        portable_names.add(portable_name)
        if info.is_dir():
            raise BackupValidationError(
                f"Directory entries are not allowed: {name}",
                code="invalid_entry_type",
            )
        unix_mode = info.external_attr >> 16
        file_type = stat.S_IFMT(unix_mode)
        if stat.S_ISLNK(unix_mode) or file_type not in (0, stat.S_IFREG):
            raise BackupValidationError(
                f"Non-regular ZIP entry is not allowed: {name}",
                code="invalid_entry_type",
            )
        if info.flag_bits & 0x1:
            raise BackupValidationError(
                f"Encrypted ZIP entries are not supported: {name}",
                code="invalid_zip",
            )
        total_size += info.file_size
        if total_size > MAX_TOTAL_UNCOMPRESSED_SIZE:
            raise BackupValidationError(
                "The ZIP expands beyond the supported size limit.",
                code="invalid_zip",
            )
        entries[name] = info
    return entries


def _validate_archive_path(name: str) -> None:
    if not name or "\\" in name or "\x00" in name:
        raise BackupValidationError(
            f"Unsafe ZIP path: {name!r}", code="unsafe_path"
        )
    if any(ord(character) < 32 for character in name):
        raise BackupValidationError(
            f"Unsafe ZIP path: {name!r}", code="unsafe_path"
        )
    path = PurePosixPath(name)
    if path.is_absolute() or _WINDOWS_DRIVE_RE.match(name):
        raise BackupValidationError(
            f"Absolute ZIP path is not allowed: {name}", code="unsafe_path"
        )
    if any(part in ("", ".", "..") for part in name.split("/")):
        raise BackupValidationError(
            f"Non-normalized ZIP path is not allowed: {name}", code="unsafe_path"
        )
    if str(path) != name:
        raise BackupValidationError(
            f"Non-normalized ZIP path is not allowed: {name}", code="unsafe_path"
        )


def _portable_name(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


def _read_manifest(
    archive: zipfile.ZipFile, info: zipfile.ZipInfo
) -> dict[str, Any]:
    try:
        with archive.open(info, mode="r") as source:
            raw = source.read(MAX_MANIFEST_SIZE + 1)
            if len(raw) > MAX_MANIFEST_SIZE or source.read(1):
                raise BackupValidationError(
                    "manifest.json is too large.", code="invalid_manifest"
                )
        text = raw.decode("utf-8")
        parsed = json.loads(text, object_pairs_hook=_unique_json_object)
    except BackupValidationError:
        raise
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError, zipfile.BadZipFile) as exc:
        raise BackupValidationError(
            "manifest.json is not valid UTF-8 JSON with unique keys.",
            code="invalid_manifest",
        ) from exc
    if not isinstance(parsed, dict):
        raise BackupValidationError(
            "manifest.json must contain a JSON object.", code="invalid_manifest"
        )
    return parsed


def _unique_json_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key}")
        result[key] = value
    return result


def _validate_export_times(manifest: dict[str, Any]) -> None:
    utc_text = manifest.get("exported_at_utc")
    shanghai_text = manifest.get("exported_at_asia_shanghai")
    if not isinstance(utc_text, str) or not isinstance(shanghai_text, str):
        raise BackupValidationError(
            "manifest.json has invalid export timestamps.",
            code="invalid_manifest",
        )
    try:
        utc_instant = _parse_iso_datetime(utc_text)
        shanghai_instant = _parse_iso_datetime(shanghai_text)
    except ValueError as exc:
        raise BackupValidationError(
            "manifest.json has invalid export timestamps.",
            code="invalid_manifest",
        ) from exc
    if utc_instant.utcoffset() != timedelta(0):
        raise BackupValidationError(
            "exported_at_utc must identify a UTC instant.",
            code="invalid_manifest",
        )
    if shanghai_instant.utcoffset() != timedelta(hours=8):
        raise BackupValidationError(
            "exported_at_asia_shanghai must use UTC+08:00.",
            code="invalid_manifest",
        )
    if utc_instant != shanghai_instant:
        raise BackupValidationError(
            "The UTC and Asia/Shanghai timestamps identify different instants.",
            code="invalid_manifest",
        )


def _parse_iso_datetime(value: str) -> datetime:
    normalized = value[:-1] + "+00:00" if value.endswith("Z") else value
    parsed = datetime.fromisoformat(normalized)
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError("timestamp is not timezone-aware")
    return parsed


def _safe_staging_path(root: Path, archive_path: str) -> Path:
    parts = PurePosixPath(archive_path).parts
    candidate = root.joinpath(*parts)
    try:
        candidate.resolve().relative_to(root.resolve())
    except ValueError as exc:
        raise BackupValidationError(
            f"Unsafe ZIP path: {archive_path}", code="unsafe_path"
        ) from exc
    return candidate


def _extract_and_verify(
    archive: zipfile.ZipFile,
    info: zipfile.ZipInfo,
    destination: Path,
    *,
    expected_size: int,
    expected_sha256: str,
) -> None:
    digest = hashlib.sha256()
    size = 0
    try:
        with archive.open(info, mode="r") as source, destination.open("xb") as output:
            while True:
                block = source.read(1024 * 1024)
                if not block:
                    break
                size += len(block)
                if size > expected_size:
                    raise BackupValidationError(
                        f"Extracted size exceeds the manifest for {info.filename}.",
                        code="checksum_mismatch",
                    )
                digest.update(block)
                output.write(block)
    except BackupValidationError:
        destination.unlink(missing_ok=True)
        raise
    except (OSError, RuntimeError, zipfile.BadZipFile) as exc:
        destination.unlink(missing_ok=True)
        raise BackupValidationError(
            f"Could not safely extract {info.filename}.", code="invalid_zip"
        ) from exc
    if size != expected_size or digest.hexdigest() != expected_sha256:
        destination.unlink(missing_ok=True)
        raise BackupValidationError(
            f"Checksum or size mismatch for {info.filename}.",
            code="checksum_mismatch",
        )


def _inspect_database(database_path: Path) -> int:
    try:
        connection = sqlite3.connect(
            _sqlite_uri(database_path, mode="ro", immutable=True),
            timeout=2.0,
            uri=True,
        )
        try:
            connection.execute("PRAGMA query_only = ON")
            connection.execute("PRAGMA trusted_schema = OFF")
            integrity_rows = connection.execute("PRAGMA integrity_check").fetchall()
            if len(integrity_rows) != 1 or str(integrity_rows[0][0]).lower() != "ok":
                raise BackupValidationError(
                    "SQLite integrity_check failed.", code="sqlite_integrity_failed"
                )
            foreign_key_rows = connection.execute("PRAGMA foreign_key_check").fetchall()
            if foreign_key_rows:
                raise BackupValidationError(
                    "SQLite foreign_key_check found invalid references.",
                    code="sqlite_foreign_key_failed",
                )
            table = connection.execute(
                """
                SELECT 1 FROM sqlite_master
                WHERE type = 'table' AND name = 'schema_meta'
                """
            ).fetchone()
            if table is None:
                raise BackupValidationError(
                    "The SQLite database has no schema_meta table.",
                    code="incompatible_schema",
                )
            table_names = {
                str(row[0])
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            }
            missing_tables = sorted(_REQUIRED_TABLES - table_names)
            if missing_tables:
                raise BackupValidationError(
                    "The SQLite database is missing required application tables: "
                    + ", ".join(missing_tables),
                    code="incompatible_schema",
                )
            row = connection.execute(
                "SELECT MAX(schema_version) FROM schema_meta"
            ).fetchone()
            if row is None or not _is_plain_int(row[0]) or row[0] < 1:
                raise BackupValidationError(
                    "The SQLite database has no valid schema version.",
                    code="incompatible_schema",
                )
            return int(row[0])
        finally:
            connection.close()
    except BackupValidationError:
        raise
    except sqlite3.Error as exc:
        raise BackupValidationError(
            "The database payload is not a valid SQLite database.",
            code="sqlite_integrity_failed",
        ) from exc


def _sqlite_uri(path: Path, *, mode: str, immutable: bool = False) -> str:
    query = f"mode={mode}"
    if immutable:
        query += "&immutable=1"
    return f"{path.resolve().as_uri()}?{query}"


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while True:
            block = source.read(1024 * 1024)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


def _is_sha256(value: object) -> bool:
    return isinstance(value, str) and _SHA256_RE.fullmatch(value) is not None


def _is_plain_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_nonempty_string(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _format_utc(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="seconds").replace(
        "+00:00", "Z"
    )


def _format_asia_shanghai(value: datetime) -> str:
    return value.astimezone(_ASIA_SHANGHAI).isoformat(timespec="seconds")


def _fsync_file(path: Path) -> None:
    with path.open("rb") as file_handle:
        os.fsync(file_handle.fileno())


def _best_effort_fsync_directory(path: Path) -> None:
    try:
        descriptor = os.open(path, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(descriptor)
    except OSError:
        pass
    finally:
        os.close(descriptor)
