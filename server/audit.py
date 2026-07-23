"""Operator, device and append-only audit log domain helpers."""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Mapping
from zoneinfo import ZoneInfo

from .database import Database
from .migrations import utc_now


DISPLAY_TIMEZONE = "Asia/Shanghai"
_DISPLAY_ZONE = ZoneInfo(DISPLAY_TIMEZONE)
_STABLE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_ACTION_TOKEN = re.compile(r"^[a-z][a-z0-9_]{0,127}$")


class AuditValidationError(ValueError):
    """Raised when audit identity or event data is not safe to persist."""


def _new_request_id() -> str:
    return "request-" + uuid.uuid4().hex


def _require_stable_id(value: str, field_name: str) -> str:
    if not isinstance(value, str) or not _STABLE_ID.fullmatch(value):
        raise AuditValidationError(
            f"{field_name} 必须是 1 至 128 位稳定标识，只能包含字母、数字、点、下划线、冒号或连字符。"
        )
    return value


def _optional_stable_id(value: str | None, field_name: str) -> str | None:
    if value is None:
        return None
    return _require_stable_id(value, field_name)


def _require_text(value: str, field_name: str, maximum: int) -> str:
    if not isinstance(value, str):
        raise AuditValidationError(f"{field_name} 必须是字符串。")
    normalized = value.strip()
    if not normalized:
        raise AuditValidationError(f"{field_name} 不能为空。")
    if len(normalized) > maximum:
        raise AuditValidationError(f"{field_name} 最长为 {maximum} 个字符。")
    return normalized


def _optional_text(value: str | None, field_name: str, maximum: int) -> str | None:
    if value is None:
        return None
    return _require_text(value, field_name, maximum)


def _require_action_token(value: str, field_name: str) -> str:
    if not isinstance(value, str) or not _ACTION_TOKEN.fullmatch(value):
        raise AuditValidationError(f"{field_name} 必须是小写 snake_case 标识。")
    return value


def _require_revision(value: int | None, field_name: str) -> int | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise AuditValidationError(f"{field_name} 必须是非负整数或 null。")
    return value


def _json_dump(metadata: Mapping[str, Any] | None) -> str:
    if metadata is None:
        metadata = {}
    if not isinstance(metadata, Mapping):
        raise AuditValidationError("metadata 必须是 JSON 对象。")
    try:
        return json.dumps(
            dict(metadata),
            ensure_ascii=False,
            separators=(",", ":"),
            sort_keys=True,
            allow_nan=False,
        )
    except (TypeError, ValueError) as error:
        raise AuditValidationError("metadata 必须可以安全序列化为 JSON。") from error


def _display_time(server_time_utc: str) -> str:
    parsed = datetime.fromisoformat(server_time_utc.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise AuditValidationError("审计时间必须包含 UTC 时区。")
    return parsed.astimezone(_DISPLAY_ZONE).strftime("%Y-%m-%d %H:%M:%S（北京时间）")


@dataclass(frozen=True)
class AuditContext:
    """Request identity used for one or more audit events.

    Names are intentionally absent: :class:`AuditLog` resolves them from the
    operator and device registries at append time. ``request_id`` is generated
    on the server when a caller does not already have one.
    """

    operator_id: str | None = None
    device_id: str | None = None
    browser_user_agent: str = ""
    request_id: str = field(default_factory=_new_request_id)

    def __post_init__(self) -> None:
        _optional_stable_id(self.operator_id, "operator_id")
        _optional_stable_id(self.device_id, "device_id")
        _require_stable_id(self.request_id, "request_id")
        if not isinstance(self.browser_user_agent, str):
            raise AuditValidationError("browser_user_agent 必须是字符串。")
        if len(self.browser_user_agent) > 2048:
            raise AuditValidationError("browser_user_agent 最长为 2048 个字符。")


class AuditLog:
    """Register audit identities and append immutable audit events."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def upsert_operator(
        self,
        operator_id: str,
        name: str,
        *,
        active: bool = True,
        connection: sqlite3.Connection | None = None,
    ) -> dict[str, Any]:
        operator_id = _require_stable_id(operator_id, "operator_id")
        name = _require_text(name, "操作者姓名", 100)
        if not isinstance(active, bool):
            raise AuditValidationError("active 必须是布尔值。")
        timestamp = utc_now()
        def save(target: sqlite3.Connection) -> dict[str, Any]:
            target.execute(
                """
                INSERT INTO operators(
                    operator_id, name, active, created_at_utc, updated_at_utc
                ) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(operator_id) DO UPDATE SET
                    name=excluded.name,
                    active=excluded.active,
                    updated_at_utc=excluded.updated_at_utc
                """,
                (operator_id, name, int(active), timestamp, timestamp),
            )
            row = target.execute(
                """
                SELECT operator_id, name, active, created_at_utc, updated_at_utc
                FROM operators
                WHERE operator_id=?
                """,
                (operator_id,),
            ).fetchone()
            return self._operator_dict(row)
        if connection is not None:
            return save(connection)
        with self.database.transaction() as owned_connection:
            return save(owned_connection)

    def upsert_device(
        self,
        device_id: str,
        name: str,
        *,
        user_agent: str = "",
        connection: sqlite3.Connection | None = None,
    ) -> dict[str, Any]:
        device_id = _require_stable_id(device_id, "device_id")
        name = _require_text(name, "设备名称", 100)
        if not isinstance(user_agent, str):
            raise AuditValidationError("user_agent 必须是字符串。")
        if len(user_agent) > 2048:
            raise AuditValidationError("user_agent 最长为 2048 个字符。")
        timestamp = utc_now()
        def save(target: sqlite3.Connection) -> dict[str, Any]:
            target.execute(
                """
                INSERT INTO devices(
                    device_id, name, user_agent, created_at_utc, updated_at_utc
                ) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(device_id) DO UPDATE SET
                    name=excluded.name,
                    user_agent=excluded.user_agent,
                    updated_at_utc=excluded.updated_at_utc
                """,
                (device_id, name, user_agent, timestamp, timestamp),
            )
            row = target.execute(
                """
                SELECT device_id, name, user_agent, created_at_utc, updated_at_utc
                FROM devices
                WHERE device_id=?
                """,
                (device_id,),
            ).fetchone()
            return self._device_dict(row)
        if connection is not None:
            return save(connection)
        with self.database.transaction() as owned_connection:
            return save(owned_connection)

    # The registration wording is useful at HTTP call sites; both operations
    # deliberately retain upsert semantics for stable browser identities.
    register_operator = upsert_operator
    register_device = upsert_device

    def record(
        self,
        context: AuditContext,
        *,
        action_type: str,
        object_type: str,
        object_id: str | None = None,
        success: bool,
        previous_revision: int | None = None,
        new_revision: int | None = None,
        change_summary: str = "",
        error_code: str | None = None,
        metadata: Mapping[str, Any] | None = None,
        connection: sqlite3.Connection | None = None,
    ) -> dict[str, Any]:
        """Append one event.

        Supplying an existing ``connection`` lets a domain write and its
        success audit share a transaction. Without one, the event gets its own
        transaction, which is suitable for recording an operation after its
        main transaction has failed and rolled back.
        """

        if not isinstance(context, AuditContext):
            raise AuditValidationError("context 必须是 AuditContext。")
        action_type = _require_action_token(action_type, "action_type")
        object_type = _require_action_token(object_type, "object_type")
        object_id = _optional_text(object_id, "object_id", 256)
        if not isinstance(success, bool):
            raise AuditValidationError("success 必须是布尔值。")
        previous_revision = _require_revision(previous_revision, "previous_revision")
        new_revision = _require_revision(new_revision, "new_revision")
        if not isinstance(change_summary, str):
            raise AuditValidationError("change_summary 必须是字符串。")
        if len(change_summary) > 2000:
            raise AuditValidationError("change_summary 最长为 2000 个字符。")
        error_code = _optional_text(error_code, "error_code", 128)
        metadata_json = _json_dump(metadata)

        if connection is not None:
            return self._record(
                connection,
                context,
                action_type,
                object_type,
                object_id,
                success,
                previous_revision,
                new_revision,
                change_summary,
                error_code,
                metadata_json,
            )
        with self.database.transaction() as owned_connection:
            return self._record(
                owned_connection,
                context,
                action_type,
                object_type,
                object_id,
                success,
                previous_revision,
                new_revision,
                change_summary,
                error_code,
                metadata_json,
            )

    append = record

    def _record(
        self,
        connection: sqlite3.Connection,
        context: AuditContext,
        action_type: str,
        object_type: str,
        object_id: str | None,
        success: bool,
        previous_revision: int | None,
        new_revision: int | None,
        change_summary: str,
        error_code: str | None,
        metadata_json: str,
    ) -> dict[str, Any]:
        operator_name = self._registered_name(
            connection, "operators", "operator_id", context.operator_id
        )
        device_name = self._registered_name(
            connection, "devices", "device_id", context.device_id
        )
        event_id = "audit-" + uuid.uuid4().hex
        server_time_utc = utc_now()
        connection.execute(
            """
            INSERT INTO audit_events(
                event_id, server_time_utc, display_timezone,
                operator_id, operator_name_snapshot,
                device_id, device_name_snapshot, browser_user_agent,
                action_type, object_type, object_id, success,
                previous_revision, new_revision, change_summary,
                request_id, error_code, metadata_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                event_id,
                server_time_utc,
                DISPLAY_TIMEZONE,
                context.operator_id,
                operator_name,
                context.device_id,
                device_name,
                context.browser_user_agent,
                action_type,
                object_type,
                object_id,
                int(success),
                previous_revision,
                new_revision,
                change_summary,
                context.request_id,
                error_code,
                metadata_json,
            ),
        )
        row = connection.execute(
            "SELECT * FROM audit_events WHERE event_id=?", (event_id,)
        ).fetchone()
        return self._event_dict(row)

    def list_events(
        self, *, limit: int = 100, offset: int = 0, start_date: str = "", end_date: str = "",
        operator_id: str = "", device_id: str = "", action_type: str = "", success: str = "",
    ) -> list[dict[str, Any]]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 1000:
            raise AuditValidationError("limit 必须是 1 至 1000 的整数。")
        if isinstance(offset, bool) or not isinstance(offset, int) or offset < 0:
            raise AuditValidationError("offset 必须是非负整数。")
        if start_date and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", start_date):
            raise AuditValidationError("start_date 必须是 YYYY-MM-DD。")
        if end_date and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", end_date):
            raise AuditValidationError("end_date 必须是 YYYY-MM-DD。")
        if start_date and end_date and start_date > end_date:
            raise AuditValidationError("开始日期不能晚于结束日期。")
        if operator_id: _require_stable_id(operator_id, "operator_id")
        if device_id: _require_stable_id(device_id, "device_id")
        if action_type: _require_action_token(action_type, "action_type")
        if success not in {"", "true", "false"}:
            raise AuditValidationError("success 只能为 true 或 false。")
        where, values = [], []
        if start_date: where.append("substr(server_time_utc, 1, 10) >= ?"); values.append(start_date)
        if end_date: where.append("substr(server_time_utc, 1, 10) <= ?"); values.append(end_date)
        if operator_id: where.append("operator_id = ?"); values.append(operator_id)
        if device_id: where.append("device_id = ?"); values.append(device_id)
        if action_type: where.append("action_type = ?"); values.append(action_type)
        if success: where.append("success = ?"); values.append(1 if success == "true" else 0)
        clause = (" WHERE " + " AND ".join(where)) if where else ""
        with self.database.read() as connection:
            rows = connection.execute(
                "SELECT audit_events.* FROM audit_events" + clause + " ORDER BY server_time_utc DESC, rowid DESC LIMIT ? OFFSET ?",
                tuple(values + [limit, offset]),
            ).fetchall()
        return [self._event_dict(row) for row in rows]

    @staticmethod
    def _registered_name(
        connection: sqlite3.Connection,
        table: str,
        id_column: str,
        stable_id: str | None,
    ) -> str:
        if stable_id is None:
            return ""
        # table/id_column are internal constants selected by _record, never
        # request input. Values remain bound query parameters.
        row = connection.execute(
            f"SELECT name FROM {table} WHERE {id_column}=?", (stable_id,)
        ).fetchone()
        if row is None:
            raise AuditValidationError(f"未注册的审计身份：{stable_id}")
        return str(row["name"])

    @staticmethod
    def _operator_dict(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "operator_id": row["operator_id"],
            "name": row["name"],
            "active": bool(row["active"]),
            "created_at_utc": row["created_at_utc"],
            "updated_at_utc": row["updated_at_utc"],
        }

    @staticmethod
    def _device_dict(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "device_id": row["device_id"],
            "name": row["name"],
            "user_agent": row["user_agent"],
            "created_at_utc": row["created_at_utc"],
            "updated_at_utc": row["updated_at_utc"],
        }

    @staticmethod
    def _event_dict(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "event_id": row["event_id"],
            "server_time_utc": row["server_time_utc"],
            "display_timezone": row["display_timezone"],
            "display_time": _display_time(row["server_time_utc"]),
            "operator_id": row["operator_id"],
            "operator_name_snapshot": row["operator_name_snapshot"],
            "device_id": row["device_id"],
            "device_name_snapshot": row["device_name_snapshot"],
            "browser_user_agent": row["browser_user_agent"],
            "action_type": row["action_type"],
            "object_type": row["object_type"],
            "object_id": row["object_id"],
            "success": bool(row["success"]),
            "previous_revision": row["previous_revision"],
            "new_revision": row["new_revision"],
            "change_summary": row["change_summary"],
            "request_id": row["request_id"],
            "error_code": row["error_code"],
            "metadata": json.loads(row["metadata_json"]),
        }
