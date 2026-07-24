"""Local-only static file and JSON API server."""

from __future__ import annotations

import argparse
import errno
import hashlib
import json
import sys
import tempfile
import uuid
from functools import partial
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PurePosixPath
from urllib.parse import parse_qs, unquote, urlsplit

from . import APPLICATION_VERSION
from .api import WRITE_METHODS, trusted_write_origin, write_binary, write_error, write_json
from .audit import AuditContext, AuditLog, AuditValidationError
from .backup import BackupError, BackupValidationError, PortableBackupManager
from .database import Database
from .migrations import DatabaseCompatibilityError, LATEST_SCHEMA_VERSION, utc_now
from .release import resolve_release_metadata
from .semester_import import SemesterImportService
from .semester_templates import (
    build_blank_template_zip,
    build_current_semester_reference_zip,
)
from tools.reset_public_demo import reset_public_baseline, reset_public_demo
from .state_store import (
    ExistingDataError,
    RevisionConflictError,
    StateStore,
    StateValidationError,
)
from .statistics import StatisticsService


PROJECT_ROOT = Path(__file__).resolve().parents[1]
APP_IDENTITY = "classswap-public-demo"
ENVIRONMENT = "public-demo"
RUNTIME_PROFILES = {
    "public-demo": {
        "app_identity": APP_IDENTITY,
        "environment": ENVIRONMENT,
        "storage_prefix": "classswap_public_demo_v1",
        "display_name": "ClassSwap 公开合成演示",
        "banner": "公开合成演示环境｜恢复操作只影响本地演示数据",
    },
}
PUBLIC_DIRECTORIES = {"js", "styles", "tests"}
MAX_JSON_BODY = 8 * 1024 * 1024
MAX_BACKUP_BODY = 128 * 1024 * 1024
MAX_TEMPLATE_BODY = 16 * 1024 * 1024

_AUDIT_OBJECT_BY_ACTION = {
    "state_updated": "workspace",
    "state_reset": "workspace",
    "settings_updated": "settings",
    "business_time_updated": "setting",
    "leave_added": "leave",
    "leave_removed": "leave",
    "leave_batch_cleared": "leave_batch",
    "plans_generated": "plan_batch",
    "draft_saved": "draft",
    "draft_deleted": "draft",
    "plan_confirmed": "schedule_version",
    "version_reverted": "schedule_version",
    "teacher_created": "teacher",
    "teacher_updated": "teacher",
    "teacher_status_updated": "teacher",
    "teacher_capability_added": "teacher",
    "teacher_capability_removed": "teacher",
    "legacy_import_preview": "legacy_import",
    "legacy_import": "workspace",
    "operator_registered": "operator",
    "device_registered": "device",
    "backup_exported": "backup",
    "backup_restored": "backup",
    "semester_import_validated": "semester_import",
    "semester_imported": "semester",
    "semester_activated": "semester",
    "semester_activation_reverted": "semester",
    "semester_deleted": "semester",
}

_AUDIT_ACTIONS_BY_PATH = {
    "/api/state": set(_AUDIT_OBJECT_BY_ACTION) - {
        "state_reset",
        "legacy_import_preview",
        "legacy_import",
        "operator_registered",
        "device_registered",
        "backup_exported",
        "backup_restored",
    },
    "/api/reset": {"state_reset"},
    "/api/legacy/import/preview": {"legacy_import_preview"},
    "/api/legacy/import/commit": {"legacy_import"},
    "/api/operators": {"operator_registered"},
    "/api/devices": {"device_registered"},
    "/api/backups/export": {"backup_exported"},
    "/api/backups/restore": {"backup_restored"},
    "/api/semester-import/validate": {"semester_import_validated"},
    "/api/semester-import/validate-files": {"semester_import_validated"},
    "/api/semester-import/copy-current": {"semester_import_validated"},
    "/api/semester-import/commit": {"semester_imported"},
    "/api/semester-import/activate": {"semester_activated"},
    "/api/semester-import/rollback-activation": {"semester_activation_reverted"},
    "/api/semester-import/delete": {"semester_deleted"},
}


def static_path_allowed(raw_path: str) -> bool:
    path = unquote(urlsplit(raw_path).path)
    if "\x00" in path or "\\" in path:
        return False
    parts = tuple(part for part in PurePosixPath(path).parts if part != "/")
    if any(part in {".", ".."} for part in parts):
        return False
    if not parts or parts == ("index.html",):
        return True
    return parts[0] in PUBLIC_DIRECTORIES


class LocalSchedulerServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        address,
        handler,
        database: Database,
        state_store: StateStore,
        runtime_identity: dict[str, object],
    ) -> None:
        self.database = database
        self.state_store = state_store
        self.runtime_identity = runtime_identity
        self.audit_log = AuditLog(database)
        self.backup_manager = PortableBackupManager(
            database.path, supported_schema_versions={4, LATEST_SCHEMA_VERSION}
        )
        self.semester_import = SemesterImportService(database, self.backup_manager)
        self.statistics = StatisticsService(database)
        super().__init__(address, handler)
        self.runtime_identity["port"] = self.server_port


class SchedulerHandler(SimpleHTTPRequestHandler):
    server: LocalSchedulerServer

    def _origin_allowed(self) -> bool:
        if self.command not in WRITE_METHODS:
            return True
        allowed = trusted_write_origin(self.headers.get("Origin"), self.headers.get("Host", ""))
        if not allowed:
            write_error(self, HTTPStatus.FORBIDDEN, "untrusted_origin", "拒绝不可信来源的写请求。")
        return allowed

    def _identity_allowed(self) -> bool:
        supplied = self.headers.get("X-App-Identity", "").strip()
        if supplied and supplied != self.server.runtime_identity["app_identity"]:
            write_error(self, HTTPStatus.CONFLICT, "app_identity_mismatch", "当前页面与本地后端不是同一项目，已拒绝写入。")
            return False
        return True

    def _audit_context(self) -> AuditContext:
        request_id = self.headers.get("X-Request-Id", "").strip() or None
        operator_id = self.headers.get("X-Operator-Id", "").strip() or None
        device_id = self.headers.get("X-Device-Id", "").strip() or None
        return AuditContext(
            operator_id=operator_id,
            device_id=device_id,
            browser_user_agent=self.headers.get("User-Agent", ""),
            request_id=request_id or AuditContext().request_id,
        )

    def _audit_metadata(self, path: str) -> dict[str, str]:
        return {
            "method": self.command,
            "path": path,
            "client_time": self.headers.get("X-Client-Time", ""),
            "client_timezone": self.headers.get("X-Client-Timezone", ""),
        }

    def _audit_event(
        self,
        payload: dict,
        path: str,
        *,
        action_type: str,
        object_type: str,
    ) -> dict:
        server_metadata = self._audit_metadata(path)
        event = {
            "action_type": action_type,
            "object_type": object_type,
            "object_id": None,
            "change_summary": "",
            "metadata": server_metadata.copy(),
        }
        hint = payload.get("audit")
        if isinstance(hint, dict):
            hinted_action = hint.get("action_type")
            allowed_actions = _AUDIT_ACTIONS_BY_PATH.get(path, {action_type})
            action_hint_is_valid = hinted_action is None or (
                isinstance(hinted_action, str) and hinted_action in allowed_actions
            )
            if isinstance(hinted_action, str) and hinted_action in allowed_actions:
                event["action_type"] = hinted_action
                event["object_type"] = _AUDIT_OBJECT_BY_ACTION[hinted_action]
            if action_hint_is_valid and isinstance(hint.get("object_id"), str) and len(hint["object_id"]) <= 256:
                event["object_id"] = hint["object_id"]
            if action_hint_is_valid and isinstance(hint.get("change_summary"), str) and len(hint["change_summary"]) <= 2000:
                event["change_summary"] = hint["change_summary"]
            metadata = hint.get("metadata")
            if action_hint_is_valid and isinstance(metadata, dict):
                for key, value in metadata.items():
                    if key not in server_metadata and isinstance(key, str):
                        event["metadata"][key] = value
            event["metadata"].update(server_metadata)
        return event

    def _record_failure(
        self,
        context: AuditContext | None,
        event: dict | None,
        error_code: str,
        message: str,
        revision: int | None = None,
    ) -> None:
        if context is None:
            return
        descriptor = event or {
            "action_type": "request_failed",
            "object_type": "http_request",
            "object_id": None,
            "change_summary": "",
            "metadata": self._audit_metadata(urlsplit(self.path).path),
        }
        try:
            self.server.audit_log.record(
                context,
                action_type=descriptor["action_type"],
                object_type=descriptor["object_type"],
                object_id=descriptor.get("object_id"),
                success=False,
                previous_revision=revision,
                new_revision=None,
                change_summary=message,
                error_code=error_code,
                metadata=descriptor.get("metadata", {}),
            )
        except Exception:
            # An invalid or unregistered identity must never hide the original
            # request error or prevent its HTTP response.
            return

    def _route_get(self) -> bool:
        path = urlsplit(self.path).path
        if path == "/api/health":
            write_json(self, {
                "ok": True,
                "status": "ok",
                "database": "ok",
                "schema_version": self.server.database.schema_version(),
                **self.server.runtime_identity,
            })
            return True
        if path == "/api/runtime-identity":
            write_json(self, {"ok": True, **self.server.runtime_identity})
            return True
        if path == "/api/meta":
            write_json(self, {"ok": True, "application_version": APPLICATION_VERSION, "schema_version": self.server.database.schema_version(), "data_revision": self.server.database.data_revision(), "active_semester_id": self.server.database.active_semester_id(), "storage": "sqlite"})
            return True
        if path == "/api/state":
            write_json(self, self.server.state_store.read_snapshot())
            return True
        if path == "/api/semester-import/activation-status":
            write_json(self, self.server.semester_import.activation_status())
            return True
        if path == "/api/statistics":
            query = parse_qs(urlsplit(self.path).query)
            filters = {key: values[0] for key, values in query.items() if values}
            try:
                write_json(self, self.server.statistics.report(filters))
            except ValueError as error:
                write_error(self, HTTPStatus.BAD_REQUEST, "invalid_statistics_filter", str(error))
            return True
        if path == "/api/export/business":
            snapshot = self.server.state_store.read_snapshot()
            write_json(
                self,
                {
                    "ok": True,
                    "data_revision": snapshot["data_revision"],
                    "state": snapshot["state"],
                },
            )
            return True
        if path == "/api/audit":
            query = parse_qs(urlsplit(self.path).query)
            try:
                limit = int(query.get("limit", ["100"])[0])
                offset = int(query.get("offset", ["0"])[0])
                events = self.server.audit_log.list_events(
                    limit=limit, offset=offset,
                    start_date=query.get("start_date", [""])[0], end_date=query.get("end_date", [""])[0],
                    operator_id=query.get("operator_id", [""])[0], device_id=query.get("device_id", [""])[0],
                    action_type=query.get("action_type", [""])[0], success=query.get("success", [""])[0],
                )
            except (ValueError, AuditValidationError) as error:
                write_error(self, HTTPStatus.BAD_REQUEST, "invalid_query", str(error))
                return True
            write_json(self, {"ok": True, "events": events, "limit": limit, "offset": offset})
            return True
        if path == "/api/templates/download":
            write_binary(
                self,
                build_blank_template_zip(),
                content_type="application/zip",
                filename="classswap-blank-semester-template-v1.zip",
            )
            return True
        if path == "/api/templates/blank":
            write_binary(
                self,
                build_blank_template_zip(),
                content_type="application/zip",
                filename="classswap-blank-semester-template-v1.zip",
            )
            return True
        if path == "/api/templates/current-semester":
            source, semester_id = build_current_semester_reference_zip(self.server.database)
            write_binary(
                self,
                source,
                content_type="application/zip",
                filename=f"classswap-current-semester-template-{semester_id}.zip",
            )
            return True
        if path.startswith("/api/"):
            write_error(self, HTTPStatus.NOT_FOUND, "not_found", "未找到该 API。")
            return True
        return False

    def do_GET(self) -> None:  # noqa: N802
        try:
            if not self._route_get() and static_path_allowed(self.path):
                super().do_GET()
            elif not self.path.startswith("/api/"):
                self.send_error(HTTPStatus.NOT_FOUND)
        except Exception as error:
            write_error(self, HTTPStatus.INTERNAL_SERVER_ERROR, "internal_error", str(error))

    def do_HEAD(self) -> None:  # noqa: N802
        if static_path_allowed(self.path):
            super().do_HEAD()
        else:
            self.send_error(HTTPStatus.NOT_FOUND)

    def list_directory(self, path):
        self.send_error(HTTPStatus.NOT_FOUND)
        return None

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise StateValidationError("Content-Length 无效。") from error
        if length < 0 or length > MAX_JSON_BODY:
            raise StateValidationError("请求体过大。")
        raw = self.rfile.read(length)
        try:
            payload = json.loads(raw.decode("utf-8") if raw else "{}")
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise StateValidationError("请求体不是有效 JSON。") from error
        if not isinstance(payload, dict):
            raise StateValidationError("请求体必须是 JSON 对象。")
        return payload

    def _read_binary(self, maximum: int) -> bytes:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise BackupValidationError("Content-Length 无效。", code="invalid_upload") from error
        if length <= 0 or length > maximum:
            raise BackupValidationError("备份包为空或超过上传大小限制。", code="invalid_upload")
        body = self.rfile.read(length)
        if len(body) != length:
            raise BackupValidationError("备份包上传不完整。", code="invalid_upload")
        return body

    @staticmethod
    def _sha256(path: Path) -> str:
        digest = hashlib.sha256()
        with path.open("rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
        return digest.hexdigest()

    def _backup_directory(self) -> Path:
        directory = self.server.database.path.parent / "backups"
        directory.mkdir(parents=True, exist_ok=True)
        return directory

    def _insert_backup_record(
        self,
        connection,
        *,
        backup_id: str,
        path: Path,
        sha256: str,
        schema_version: int,
        reason: str,
    ) -> None:
        connection.execute(
            """
            INSERT INTO backups(
                backup_id, filename, sha256, schema_version,
                application_version, reason, created_at_utc
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                backup_id,
                str(path.relative_to(self.server.database.path.parent)),
                sha256,
                schema_version,
                APPLICATION_VERSION,
                reason,
                utc_now(),
            ),
        )

    def _export_backup(self, context: AuditContext, payload: dict, event: dict) -> None:
        backup_id = "backup-" + uuid.uuid4().hex
        package_path = self._backup_directory() / f"portable-{backup_id}.zip"
        reason = payload.get("reason", "manual_export")
        if not isinstance(reason, str) or len(reason) > 200:
            raise StateValidationError("reason 必须是不超过 200 字的字符串。")
        try:
            with self.server.database.exclusive():
                manifest = self.server.backup_manager.export_package(package_path)
                package_hash = self._sha256(package_path)
                revision = self.server.database.data_revision()
                metadata = dict(event.get("metadata", {}))
                metadata.update({
                    "backup_id": backup_id,
                    "package_sha256": package_hash,
                    "schema_version": manifest["schema_version"],
                })
                with self.server.database.transaction() as connection:
                    self._insert_backup_record(
                        connection,
                        backup_id=backup_id,
                        path=package_path,
                        sha256=package_hash,
                        schema_version=manifest["schema_version"],
                        reason=reason or "manual_export",
                    )
                    self.server.audit_log.record(
                        context,
                        action_type=event["action_type"],
                        object_type=event["object_type"],
                        object_id=backup_id,
                        success=True,
                        previous_revision=revision,
                        new_revision=revision,
                        change_summary="导出完整数据库迁移包",
                        metadata=metadata,
                        connection=connection,
                    )
        except Exception:
            package_path.unlink(missing_ok=True)
            raise
        write_binary(
            self,
            package_path.read_bytes(),
            content_type="application/zip",
            filename=f"classswap-public-demo-{backup_id}.zip",
        )

    def _registered_identity(self, context: AuditContext) -> dict:
        result = {"operator": None, "device": None}
        with self.server.database.read() as connection:
            if context.operator_id:
                result["operator"] = connection.execute(
                    "SELECT operator_id, name, active FROM operators WHERE operator_id=?",
                    (context.operator_id,),
                ).fetchone()
            if context.device_id:
                result["device"] = connection.execute(
                    "SELECT device_id, name, user_agent FROM devices WHERE device_id=?",
                    (context.device_id,),
                ).fetchone()
        return result

    def _restore_identity(self, connection, identity: dict) -> None:
        timestamp = utc_now()
        operator = identity.get("operator")
        if operator is not None:
            connection.execute(
                """
                INSERT INTO operators(operator_id, name, active, created_at_utc, updated_at_utc)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(operator_id) DO UPDATE SET
                    name=excluded.name, active=excluded.active,
                    updated_at_utc=excluded.updated_at_utc
                """,
                (operator["operator_id"], operator["name"], operator["active"], timestamp, timestamp),
            )
        device = identity.get("device")
        if device is not None:
            connection.execute(
                """
                INSERT INTO devices(device_id, name, user_agent, created_at_utc, updated_at_utc)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(device_id) DO UPDATE SET
                    name=excluded.name, user_agent=excluded.user_agent,
                    updated_at_utc=excluded.updated_at_utc
                """,
                (device["device_id"], device["name"], device["user_agent"], timestamp, timestamp),
            )

    def _restore_backup(self, context: AuditContext, event: dict) -> None:
        body = self._read_binary(MAX_BACKUP_BODY)
        database = self.server.database
        manager = self.server.backup_manager
        with tempfile.TemporaryDirectory(
            prefix=".backup-upload-", dir=database.path.parent
        ) as temporary_name:
            upload_path = Path(temporary_name) / "restore.zip"
            upload_path.write_bytes(body)
            package_hash = self._sha256(upload_path)
            with manager.prepare_restore(upload_path) as prepared:
                with database.exclusive():
                    current_revision = database.data_revision()
                    identity = self._registered_identity(context)
                    backup_id = "backup-" + uuid.uuid4().hex
                    automatic_path = self._backup_directory() / f"before-restore-{backup_id}.zip"
                    automatic_manifest = manager.export_package(automatic_path)
                    automatic_hash = self._sha256(automatic_path)
                    with manager.prepare_restore(automatic_path) as fallback:
                        try:
                            manager.replace_database(prepared)
                            database.initialize()
                            with database.transaction() as connection:
                                restored_row = connection.execute(
                                    "SELECT value FROM app_meta WHERE key='data_revision'"
                                ).fetchone()
                                if restored_row is None:
                                    raise BackupValidationError(
                                        "恢复库缺少 data_revision。", code="incompatible_schema"
                                    )
                                restored_revision = int(restored_row[0])
                                next_revision = max(current_revision, restored_revision) + 1
                                connection.execute(
                                    """
                                    UPDATE app_meta SET value=?, updated_at_utc=?
                                    WHERE key='data_revision'
                                    """,
                                    (str(next_revision), utc_now()),
                                )
                                self._restore_identity(connection, identity)
                                self._insert_backup_record(
                                    connection,
                                    backup_id=backup_id,
                                    path=automatic_path,
                                    sha256=automatic_hash,
                                    schema_version=automatic_manifest["schema_version"],
                                    reason="before_restore",
                                )
                                metadata = dict(event.get("metadata", {}))
                                metadata.update({
                                    "source_package_sha256": package_hash,
                                    "source_schema_version": prepared.manifest["schema_version"],
                                    "restored_package_revision": restored_revision,
                                    "automatic_backup_id": backup_id,
                                })
                                self.server.audit_log.record(
                                    context,
                                    action_type=event["action_type"],
                                    object_type=event["object_type"],
                                    object_id=backup_id,
                                    success=True,
                                    previous_revision=current_revision,
                                    new_revision=next_revision,
                                    change_summary="恢复完整数据库迁移包",
                                    metadata=metadata,
                                    connection=connection,
                                )
                        except Exception:
                            try:
                                if not fallback.installed:
                                    manager.replace_database(fallback)
                            except Exception as rollback_error:
                                raise BackupError("恢复失败且自动回退未能完成。") from rollback_error
                            raise
            snapshot = self.server.state_store.read_snapshot()
            write_json(
                self,
                {
                    "ok": True,
                    "data_revision": snapshot["data_revision"],
                    "state": snapshot["state"],
                    "model_data": snapshot["model_data"],
                    "active_leave_batch": snapshot["active_leave_batch"],
                    "generated_plans": snapshot["generated_plans"],
                    "manifest": prepared.manifest,
                    "automatic_backup_id": backup_id,
                },
            )

    def _expected_revision(self, payload: dict) -> int:
        revision = payload.get("expected_revision")
        if isinstance(revision, bool) or not isinstance(revision, int):
            raise StateValidationError("expected_revision 必须是整数。")
        return revision

    def _handle_write_error(
        self,
        error: Exception,
        context: AuditContext | None = None,
        event: dict | None = None,
    ) -> None:
        if isinstance(error, RevisionConflictError):
            write_error(
                self,
                HTTPStatus.CONFLICT,
                "revision_conflict",
                "数据已被其他浏览器更新，请刷新后重试",
                data_revision=error.current_revision,
                latest_revision=error.current_revision,
            )
            self._record_failure(context, event, "revision_conflict", str(error), error.current_revision)
        elif isinstance(error, ExistingDataError):
            write_error(
                self,
                HTTPStatus.CONFLICT,
                "database_not_empty",
                str(error),
                data_revision=self.server.database.data_revision(),
            )
            self._record_failure(context, event, "database_not_empty", str(error), self.server.database.data_revision())
        elif isinstance(error, StateValidationError):
            write_error(
                self,
                HTTPStatus.BAD_REQUEST,
                "invalid_state",
                str(error),
            )
            self._record_failure(context, event, "invalid_state", str(error), self.server.database.data_revision())
        elif isinstance(error, BackupValidationError):
            write_error(self, HTTPStatus.BAD_REQUEST, error.code, str(error))
            self._record_failure(context, event, error.code, str(error), self.server.database.data_revision())
        elif isinstance(error, BackupError):
            write_error(self, HTTPStatus.INTERNAL_SERVER_ERROR, "backup_failed", str(error))
            self._record_failure(context, event, "backup_failed", str(error), self.server.database.data_revision())
        elif isinstance(error, AuditValidationError):
            write_error(self, HTTPStatus.BAD_REQUEST, "invalid_audit_context", str(error))
        else:
            write_error(
                self,
                HTTPStatus.INTERNAL_SERVER_ERROR,
                "internal_error",
                "服务器处理写入失败。",
            )
            self._record_failure(context, event, "internal_error", "服务器处理写入失败。", self.server.database.data_revision())

    def _route_write(self) -> None:
        if not self._origin_allowed():
            return
        if not self._identity_allowed():
            return
        context = None
        event = None
        try:
            context = self._audit_context()
            path = urlsplit(self.path).path
            if self.command == "POST" and path == "/api/backups/restore":
                event = self._audit_event({}, path, action_type="backup_restored", object_type="backup")
                self._restore_backup(context, event)
                return
            if self.command == "POST" and path == "/api/semester-import/validate":
                event = self._audit_event({}, path, action_type="semester_import_validated", object_type="semester_import")
                result = self.server.semester_import.validate_upload(
                    self._read_binary(MAX_TEMPLATE_BODY)
                )
                if result.get("import_job_id"):
                    self.server.audit_log.record(
                        context,
                        action_type=event["action_type"],
                        object_type=event["object_type"],
                        object_id=result["import_job_id"],
                        success=True,
                        previous_revision=self.server.database.data_revision(),
                        new_revision=self.server.database.data_revision(),
                        change_summary="校验新学期标准模板",
                        metadata=event.get("metadata", {}),
                    )
                write_json(self, {**result, "valid": result["ok"], "ok": True})
                return
            payload = self._read_json()
            if self.command == "POST" and path == "/api/public-demo/reset-baseline":
                if self.server.runtime_identity["environment"] != "public-demo":
                    write_error(self, HTTPStatus.NOT_FOUND, "not_found", "未找到该写入 API。")
                    return
                if payload.get("confirm_reset") is not True:
                    raise StateValidationError("必须明确确认恢复合成空白基线。")
                result = reset_public_baseline(
                    self.server.database.path.parent, database=self.server.database
                )
                write_json(self, {"ok": True, "public_reset": result, "data_revision": self.server.database.data_revision()})
                return
            if self.command == "POST" and path == "/api/public-demo/reset-demo":
                if self.server.runtime_identity["environment"] != "public-demo":
                    write_error(self, HTTPStatus.NOT_FOUND, "not_found", "未找到该写入 API。")
                    return
                if payload.get("confirm_reset") is not True:
                    raise StateValidationError("必须明确确认恢复合成演示现场。")
                result = reset_public_demo(
                    self.server.database.path.parent, database=self.server.database
                )
                write_json(self, {"ok": True, "public_reset": result, "data_revision": self.server.database.data_revision()})
                return
            if self.command == "POST" and path in {
                "/api/semester-import/validate-files",
                "/api/semester-import/copy-current",
            }:
                event = self._audit_event(payload, path, action_type="semester_import_validated", object_type="semester_import")
                if path.endswith("validate-files"):
                    files = payload.get("files")
                    if not isinstance(files, dict):
                        raise StateValidationError("files 必须是文件名到文本内容的对象。")
                    result = self.server.semester_import.validate_files(files)
                else:
                    result = self.server.semester_import.copy_current(payload)
                if result.get("import_job_id"):
                    self.server.audit_log.record(
                        context,
                        action_type=event["action_type"],
                        object_type=event["object_type"],
                        object_id=result["import_job_id"],
                        success=True,
                        previous_revision=self.server.database.data_revision(),
                        new_revision=self.server.database.data_revision(),
                        change_summary="准备新学期导入作业",
                        metadata=event.get("metadata", {}),
                    )
                write_json(self, {**result, "valid": result["ok"], "ok": True})
                return
            if self.command == "POST" and path == "/api/backups/export":
                event = self._audit_event(payload, path, action_type="backup_exported", object_type="backup")
                self._export_backup(context, payload, event)
                return
            if self.command == "PUT" and path == "/api/state":
                event = self._audit_event(payload, path, action_type="state_updated", object_type="workspace")
                result = self.server.state_store.write_state(
                    self._expected_revision(payload),
                    payload.get("state"),
                    payload.get("active_leave_batch", []),
                    payload.get("generated_plans", []),
                    audit_log=self.server.audit_log,
                    audit_context=context,
                    audit_event=event,
                )
                write_json(self, result)
                return
            if self.command == "POST" and path == "/api/semester-import/preview":
                result = self.server.semester_import.preview(payload.get("import_job_id"))
                write_json(self, result)
                return
            if self.command == "POST" and path == "/api/semester-import/commit":
                event = self._audit_event(payload, path, action_type="semester_imported", object_type="semester")
                previous_revision = self._expected_revision(payload)
                result = self.server.semester_import.commit(
                    payload.get("import_job_id"),
                    previous_revision,
                    payload.get("confirm_warnings") is True,
                )
                self.server.audit_log.record(
                    context,
                    action_type=event["action_type"],
                    object_type=event["object_type"],
                    object_id=result["semester_id"],
                    success=True,
                    previous_revision=previous_revision,
                    new_revision=result["data_revision"],
                    change_summary="导入非活动新学期",
                    metadata={**event.get("metadata", {}), "backup_id": result["backup_id"]},
                )
                write_json(self, result)
                return
            if self.command == "POST" and path == "/api/semester-import/activate":
                event = self._audit_event(payload, path, action_type="semester_activated", object_type="semester")
                semester_id = payload.get("semester_id")
                if not isinstance(semester_id, str) or not semester_id:
                    raise StateValidationError("semester_id 不能为空。")
                previous_revision = self._expected_revision(payload)
                result = self.server.semester_import.activate(semester_id, previous_revision)
                metadata = {**event.get("metadata", {}), "backup_id": result["backup_id"]}
                if result.get("activation"):
                    metadata["activation_id"] = result["activation"]["activation_id"]
                self.server.audit_log.record(
                    context,
                    action_type=event["action_type"],
                    object_type=event["object_type"],
                    object_id=semester_id,
                    success=True,
                    previous_revision=previous_revision,
                    new_revision=result["data_revision"],
                    change_summary="激活新学期",
                    metadata=metadata,
                )
                write_json(self, result)
                return
            if self.command == "POST" and path == "/api/semester-import/rollback-activation":
                event = self._audit_event(payload, path, action_type="semester_activation_reverted", object_type="semester")
                activation_id = payload.get("activation_id")
                if not isinstance(activation_id, str) or not activation_id:
                    raise StateValidationError("activation_id 不能为空。")
                previous_revision = self._expected_revision(payload)
                result = self.server.semester_import.rollback_activation(activation_id, previous_revision)
                restored_id = result["activation"]["previous_semester"]["semester_id"]
                self.server.audit_log.record(
                    context,
                    action_type=event["action_type"],
                    object_type=event["object_type"],
                    object_id=restored_id,
                    success=True,
                    previous_revision=previous_revision,
                    new_revision=result["data_revision"],
                    change_summary="撤回新学期激活并恢复上一学期",
                    metadata={**event.get("metadata", {}), "backup_id": result["backup_id"], "activation_id": activation_id},
                )
                write_json(self, result)
                return
            if self.command == "POST" and path == "/api/semester-import/delete":
                event = self._audit_event(payload, path, action_type="semester_deleted", object_type="semester")
                semester_id = payload.get("semester_id")
                if not isinstance(semester_id, str) or not semester_id:
                    raise StateValidationError("semester_id 不能为空。")
                previous_revision = self._expected_revision(payload)
                result = self.server.semester_import.delete_semester(
                    semester_id, payload.get("confirmation_semester_id"), previous_revision
                )
                self.server.audit_log.record(
                    context,
                    action_type=event["action_type"],
                    object_type=event["object_type"],
                    object_id=semester_id,
                    success=True,
                    previous_revision=previous_revision,
                    new_revision=result["data_revision"],
                    change_summary="删除无业务历史的未激活学期",
                    metadata={**event.get("metadata", {}), "backup_id": result["backup_id"]},
                )
                write_json(self, result)
                return
            if self.command == "POST" and path == "/api/reset":
                event = self._audit_event(payload, path, action_type="state_reset", object_type="workspace")
                result = self.server.state_store.reset(
                    self._expected_revision(payload),
                    audit_log=self.server.audit_log,
                    audit_context=context,
                    audit_event=event,
                )
                write_json(self, result)
                return
            if self.command == "POST" and path == "/api/legacy/import/preview":
                event = self._audit_event(payload, path, action_type="legacy_import_preview", object_type="legacy_import")
                text = payload.get("json")
                if not isinstance(text, str):
                    raise StateValidationError("json 字段必须是字符串。")
                result = self.server.state_store.preview_legacy_import(text)
                self.server.audit_log.record(
                    context,
                    action_type=event["action_type"],
                    object_type=event["object_type"],
                    object_id=event.get("object_id"),
                    success=True,
                    previous_revision=result.get("data_revision"),
                    new_revision=result.get("data_revision"),
                    change_summary="",
                    metadata=event.get("metadata", {}),
                )
                write_json(self, result)
                return
            if self.command == "POST" and path == "/api/legacy/import/commit":
                event = self._audit_event(payload, path, action_type="legacy_import", object_type="workspace")
                text = payload.get("json")
                if not isinstance(text, str):
                    raise StateValidationError("json 字段必须是字符串。")
                result = self.server.state_store.import_legacy(
                    text,
                    self._expected_revision(payload),
                    payload.get("confirm_overwrite") is True,
                    audit_log=self.server.audit_log,
                    audit_context=context,
                    audit_event=event,
                )
                write_json(self, result)
                return
            if self.command == "POST" and path in {"/api/operators", "/api/devices"}:
                if path == "/api/operators":
                    stable_id = payload.get("operator_id")
                    name = payload.get("name")
                    if not isinstance(stable_id, str) or not isinstance(name, str):
                        raise StateValidationError("operator_id 和 name 必须是字符串。")
                    event = self._audit_event(payload, path, action_type="operator_registered", object_type="operator")
                    with self.server.database.transaction() as connection:
                        result = self.server.audit_log.register_operator(
                            stable_id,
                            name,
                            active=payload.get("active", True),
                            connection=connection,
                        )
                        device_row = connection.execute(
                            "SELECT device_id FROM devices WHERE device_id=?",
                            (context.device_id,),
                        ).fetchone() if context.device_id else None
                        current_revision = int(connection.execute(
                            "SELECT value FROM app_meta WHERE key='data_revision'"
                        ).fetchone()[0])
                        self.server.audit_log.record(
                            AuditContext(
                                operator_id=result["operator_id"],
                                device_id=device_row["device_id"] if device_row else None,
                                browser_user_agent=context.browser_user_agent,
                                request_id=context.request_id,
                            ),
                            action_type=event["action_type"],
                            object_type=event["object_type"],
                            object_id=result["operator_id"],
                            success=True,
                            previous_revision=current_revision,
                            new_revision=current_revision,
                            change_summary="注册操作者",
                            metadata=event.get("metadata", {}),
                            connection=connection,
                        )
                else:
                    stable_id = payload.get("device_id")
                    name = payload.get("name")
                    if not isinstance(stable_id, str) or not isinstance(name, str):
                        raise StateValidationError("device_id 和 name 必须是字符串。")
                    event = self._audit_event(payload, path, action_type="device_registered", object_type="device")
                    with self.server.database.transaction() as connection:
                        result = self.server.audit_log.register_device(
                            stable_id,
                            name,
                            user_agent=payload.get("user_agent", context.browser_user_agent),
                            connection=connection,
                        )
                        operator_row = connection.execute(
                            "SELECT operator_id FROM operators WHERE operator_id=?",
                            (context.operator_id,),
                        ).fetchone() if context.operator_id else None
                        current_revision = int(connection.execute(
                            "SELECT value FROM app_meta WHERE key='data_revision'"
                        ).fetchone()[0])
                        self.server.audit_log.record(
                            AuditContext(
                                operator_id=operator_row["operator_id"] if operator_row else None,
                                device_id=result["device_id"],
                                browser_user_agent=context.browser_user_agent,
                                request_id=context.request_id,
                            ),
                            action_type=event["action_type"],
                            object_type=event["object_type"],
                            object_id=result["device_id"],
                            success=True,
                            previous_revision=current_revision,
                            new_revision=current_revision,
                            change_summary="注册设备",
                            metadata=event.get("metadata", {}),
                            connection=connection,
                        )
                write_json(self, {"ok": True, **result})
                return
            write_error(
                self,
                HTTPStatus.NOT_FOUND,
                "not_found",
                "未找到该写入 API。",
            )
        except Exception as error:
            self._handle_write_error(error, context, event)

    do_POST = _route_write  # noqa: N815
    do_PUT = _route_write  # noqa: N815
    do_PATCH = _route_write  # noqa: N815
    do_DELETE = _route_write  # noqa: N815

    def log_message(self, format: str, *args) -> None:
        sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), format % args))


def create_server(
    host: str,
    port: int,
    data_dir: Path,
    root: Path = PROJECT_ROOT,
    runtime_profile: str = "public-demo",
) -> LocalSchedulerServer:
    if runtime_profile not in RUNTIME_PROFILES:
        raise ValueError(f"未知运行配置：{runtime_profile}")
    root = Path(root).resolve()
    database = Database(Path(data_dir) / "classswap_demo.sqlite3", root / "data" / "seed.json")
    database.initialize()
    state_store = StateStore(database)
    handler = partial(SchedulerHandler, directory=str(root))
    runtime_identity = dict(RUNTIME_PROFILES[runtime_profile])
    runtime_identity["project_root"] = str(root)
    runtime_identity.update(resolve_release_metadata("public-demo", root))
    return LocalSchedulerServer((host, port), handler, database, state_store, runtime_identity)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="ClassSwap本地主机服务")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址，默认 127.0.0.1")
    parser.add_argument("--port", type=int, default=8766, help="监听端口，默认 8766")
    parser.add_argument("--data-dir", type=Path, default=PROJECT_ROOT / "runtime", help="SQLite 数据目录")
    parser.add_argument("--runtime-profile", choices=sorted(RUNTIME_PROFILES), default="public-demo", help="运行环境配置")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        server = create_server(args.host, args.port, args.data_dir, runtime_profile=args.runtime_profile)
    except DatabaseCompatibilityError as error:
        print(f"数据库版本不兼容：{error}", file=sys.stderr)
        return 3
    except OSError as error:
        if error.errno == errno.EADDRINUSE:
            print(f"端口 {args.port} 已被占用；请停止占用程序或明确传入其他 --port。", file=sys.stderr)
            return 2
        print(f"无法启动本地服务：{error}", file=sys.stderr)
        return 2
    address = f"http://{args.host}:{args.port}/"
    print(f"项目类型：{server.runtime_identity['display_name']}")
    if server.runtime_identity["banner"]:
        print(server.runtime_identity["banner"])
    print(f"端口：{args.port}")
    print(f"访问地址：{address}")
    print(f"数据库路径：{server.database.path}")
    print("按 Ctrl+C 正常停止。")
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print("\n正在停止本地服务...")
    finally:
        server.shutdown()
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
