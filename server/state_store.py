"""Structured shared-state projection and transactional replacement."""

from __future__ import annotations

import hashlib
import json
import uuid
from datetime import date as calendar_date
from pathlib import Path
from typing import Any

from . import APPLICATION_VERSION
from .audit import AuditContext, AuditLog
from .backup import create_sqlite_backup
from .database import Database
from .migrations import utc_now


class StateValidationError(ValueError):
    """Raised when a client state cannot be represented safely."""


class RevisionConflictError(RuntimeError):
    """Raised when optimistic concurrency detects a stale client."""

    def __init__(self, current_revision: int) -> None:
        super().__init__("数据已被其他浏览器更新，请刷新后重试")
        self.current_revision = current_revision


class ExistingDataError(RuntimeError):
    """Raised when legacy import would overwrite user data without confirmation."""


def _json_dump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _json_load(value: str | None, default: Any) -> Any:
    if value is None:
        return default
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return default


def _require_text(value: Any, field: str) -> str:
    if not isinstance(value, str) or not value:
        raise StateValidationError(f"{field} 不能为空。")
    return value


def _require_dict(value: Any, field: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise StateValidationError(f"{field} 必须是对象。")
    return value


def _require_list(value: Any, field: str) -> list[Any]:
    if not isinstance(value, list):
        raise StateValidationError(f"{field} 必须是数组。")
    return value


def _require_text_list(value: Any, field: str) -> list[str]:
    items = _require_list(value, field)
    seen: set[str] = set()
    for item in items:
        text = _require_text(item, field)
        if text in seen:
            raise StateValidationError(f"{field} 不能包含重复项。")
        seen.add(text)
    return items


def _normalize_legacy_leave_classification(state: dict[str, Any]) -> dict[str, Any]:
    """Keep imported pre-classification leave records explicitly unclassified."""
    for leave in state.get("leaveRequests", []):
        if isinstance(leave, dict):
            leave.setdefault("leaveType", "unclassified")
            leave.setdefault("reasonCode", "")
    return state


_WEEKDAYS = ("星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日")
_CALENDAR_CLOSURES = {"holiday", "no_class", "exam", "school_event"}


def _parse_date(value: str) -> calendar_date | None:
    try:
        return calendar_date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def _instructional_weekday(model_data: dict[str, Any], value: str) -> str | None:
    parsed = _parse_date(value)
    term = model_data["term"]
    start = _parse_date(term["startDate"])
    end = _parse_date(term["endDate"])
    if parsed is None or start is None or end is None or parsed < start or parsed > end:
        return None
    exception = next(
        (item for item in model_data.get("calendarExceptions", []) if item["date"] == value),
        None,
    )
    if exception and exception["dayType"] in _CALENDAR_CLOSURES:
        return None
    if exception and exception.get("weekdayOverride"):
        return str(exception["weekdayOverride"])
    if parsed.weekday() >= 5:
        return None
    return _WEEKDAYS[parsed.weekday()]


def _blocked_slot(
    model_data: dict[str, Any], weekday: str, period_id: str, grade_id: str
) -> bool:
    period = next(
        (item for item in model_data["periods"] if item["id"] == period_id), None
    )
    if period is None or period.get("allowsOrdinaryCourse") is False:
        return True
    if weekday == "星期五" and (
        period_id == "第五节"
        or period.get("name") == "第五节"
        or int(period.get("order", 0)) == 5
    ):
        return True
    return any(
        item["weekday"] == weekday
        and item["period"] == period_id
        and item["grade"] in {"ALL", grade_id}
        for item in model_data.get("unavailableSlots", [])
    )


def _leave_covers(
    leave: dict[str, Any], teacher_id: str, value: str, period_id: str,
    period_order: dict[str, int],
) -> bool:
    if leave.get("teacher") != teacher_id:
        return False
    start_date = leave.get("startDate")
    end_date = leave.get("endDate")
    start_period = leave.get("startPeriod")
    end_period = leave.get("endPeriod")
    if not all(isinstance(item, str) for item in (start_date, end_date, start_period, end_period)):
        return False
    if value < start_date or value > end_date:
        return False
    if (
        period_id not in period_order
        or start_period not in period_order
        or end_period not in period_order
    ):
        return False
    if value == start_date and period_order[period_id] < period_order[start_period]:
        return False
    if value == end_date and period_order[period_id] > period_order[end_period]:
        return False
    return True


def _validate_effective_moves(
    model_data: dict[str, Any], moves: list[dict[str, Any]], leaves: list[dict[str, Any]]
) -> None:
    """Validate a proposed effective timetable using stable resource IDs."""

    courses = {item["id"]: item for item in model_data["courses"]}
    periods = sorted(model_data["periods"], key=lambda item: int(item["order"]))
    period_order = {item["id"]: index for index, item in enumerate(periods)}
    latest: dict[str, dict[str, Any]] = {}

    for move in moves:
        latest[move["occurrenceId"]] = move

    for occurrence_id, move in latest.items():
        separator = occurrence_id.rfind("@")
        course_id = occurrence_id[:separator] if separator > 0 else ""
        origin_date = occurrence_id[separator + 1:] if separator > 0 else ""
        course = courses.get(course_id)
        weekday = _instructional_weekday(model_data, origin_date)
        if (
            course is None
            or weekday != course["weekday"]
            or _blocked_slot(model_data, weekday, course["period"], course["grade"])
        ):
            raise StateValidationError("move 引用了不存在的课程实例。")
        if move.get("baseCourseId") not in {None, "", course_id}:
            raise StateValidationError("move 的基础课程 ID 与课程实例不一致。")
        if any(
            move[field] != course[source]
            for field, source in (
                ("teacher", "teacher"),
                ("subject", "subject"),
                ("grade", "grade"),
            )
        ):
            raise StateValidationError("move 的教师、学科或年级与课程实例不一致。")
        target_weekday = _instructional_weekday(model_data, move["toDate"])
        if target_weekday is None:
            raise StateValidationError("move 的目标日期不是当前学期上课日。")
        if _blocked_slot(model_data, target_weekday, move["toPeriod"], move["grade"]):
            raise StateValidationError("move 的目标日期和节次属于班会或禁用时段。")
        if any(
            _leave_covers(
                leave, move["teacher"], move["toDate"], move["toPeriod"], period_order
            )
            for leave in leaves
        ):
            raise StateValidationError("move 的目标时段与教师请假冲突。")
    dates_to_check = {
        value
        for move in latest.values()
        for value in (move["occurrenceId"].rsplit("@", 1)[-1], move["toDate"])
    }
    for value in dates_to_check:
        weekday = _instructional_weekday(model_data, value)
        if weekday is None:
            continue
        occurrences = [
            {
                "occurrenceId": course["id"] + "@" + value,
                "teacher": course["teacher"],
                "grade": course["grade"],
                "period": course["period"],
            }
            for course in model_data["courses"]
            if course["weekday"] == weekday
            and not _blocked_slot(model_data, weekday, course["period"], course["grade"])
            and course["id"] + "@" + value not in latest
        ]
        occurrences.extend(
            {
                "occurrenceId": move["occurrenceId"],
                "teacher": move["teacher"],
                "grade": move["grade"],
                "period": move["toPeriod"],
            }
            for move in latest.values()
            if move["toDate"] == value
        )
        teacher_slots: set[tuple[str, str]] = set()
        grade_slots: set[tuple[str, str]] = set()
        teacher_periods: dict[str, set[str]] = {}
        for occurrence in occurrences:
            teacher_key = (occurrence["teacher"], occurrence["period"])
            grade_key = (occurrence["grade"], occurrence["period"])
            if teacher_key in teacher_slots:
                raise StateValidationError("同一教师在同一日期和节次最多只能有一门课程。")
            if grade_key in grade_slots:
                raise StateValidationError("同一年级在同一日期和节次最多只能有一门课程。")
            teacher_slots.add(teacher_key)
            grade_slots.add(grade_key)
            teacher_periods.setdefault(occurrence["teacher"], set()).add(
                occurrence["period"]
            )
        for occupied in teacher_periods.values():
            longest = current = 0
            previous_group: str | None = None
            for period in periods:
                group = str(period.get("continuousGroup") or "")
                if group != previous_group:
                    current = 0
                current = current + 1 if period["id"] in occupied else 0
                longest = max(longest, current)
                previous_group = group
            if longest > 3:
                raise StateValidationError("调课后同一教师连续上课超过三节。")


class StateStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def read_snapshot(self) -> dict[str, Any]:
        with self.database.read() as connection:
            return self._snapshot(connection)

    def _revision(self, connection) -> int:
        row = connection.execute(
            "SELECT value FROM app_meta WHERE key='data_revision'"
        ).fetchone()
        return int(row[0]) if row else 0

    def _model_data(self, connection) -> dict[str, Any]:
        semester = connection.execute(
            """
            SELECT semester_id, semester_name, start_date, end_date, notes
            FROM semesters
            WHERE is_active=1
            """
        ).fetchone()
        if not semester:
            return self._empty_model_data(connection)
        semester_id = semester["semester_id"]
        weekdays_row = connection.execute(
            "SELECT value FROM app_meta WHERE key='weekdays_json'"
        ).fetchone()
        weekdays = _json_load(weekdays_row[0] if weekdays_row else None, [])

        term_teacher_ids = {
            row[0]
            for row in connection.execute(
                """
                SELECT teacher_id FROM teachers WHERE status='active'
                UNION SELECT teacher_id FROM weekly_courses WHERE semester_id=? AND status='active'
                UNION SELECT teacher_id FROM teacher_capabilities WHERE semester_id=? AND enabled=1
                UNION SELECT teacher_id FROM teacher_subject_overrides WHERE semester_id=? AND enabled=1
                UNION SELECT teacher_id FROM teacher_grade_overrides WHERE semester_id=? AND enabled=1
                """,
                (semester_id, semester_id, semester_id, semester_id),
            )
        }
        term_subject_ids = {
            row[0]
            for row in connection.execute(
                """
                SELECT subject_id FROM weekly_courses WHERE semester_id=? AND status='active'
                UNION SELECT subject_id FROM teacher_capabilities WHERE semester_id=? AND enabled=1
                UNION SELECT subject_id FROM teacher_subject_overrides WHERE semester_id=? AND enabled=1
                """,
                (semester_id, semester_id, semester_id),
            )
        }
        term_grade_ids = {
            row[0]
            for row in connection.execute(
                """
                SELECT grade_id FROM weekly_courses WHERE semester_id=? AND status='active'
                UNION SELECT grade_id FROM teacher_capabilities WHERE semester_id=? AND enabled=1
                UNION SELECT grade_id FROM teacher_grade_overrides WHERE semester_id=? AND enabled=1
                """,
                (semester_id, semester_id, semester_id),
            )
        }

        subject_overrides: dict[str, list[str]] = {}
        for row in connection.execute(
            """
            SELECT teacher_id, subject_id
            FROM teacher_subject_overrides
            WHERE semester_id=? AND enabled=1
            ORDER BY subject_id
            """,
            (semester_id,),
        ):
            subject_overrides.setdefault(row["teacher_id"], []).append(row["subject_id"])
        for row in connection.execute(
            """
            SELECT tc.teacher_id, tc.subject_id
            FROM teacher_capabilities tc
            WHERE tc.semester_id=? AND tc.enabled=1
              AND NOT EXISTS (
                SELECT 1 FROM weekly_courses wc
                WHERE wc.semester_id=tc.semester_id AND wc.teacher_id=tc.teacher_id
                  AND wc.subject_id=tc.subject_id AND wc.grade_id=tc.grade_id
                  AND wc.status='active'
              )
            ORDER BY subject_id
            """,
            (semester_id,),
        ):
            values = subject_overrides.setdefault(row["teacher_id"], [])
            if row["subject_id"] not in values:
                values.append(row["subject_id"])
        grade_overrides: dict[str, list[str]] = {}
        for row in connection.execute(
            """
            SELECT teacher_id, grade_id
            FROM teacher_grade_overrides
            WHERE semester_id=? AND enabled=1
            ORDER BY grade_id
            """,
            (semester_id,),
        ):
            grade_overrides.setdefault(row["teacher_id"], []).append(row["grade_id"])
        for row in connection.execute(
            """
            SELECT tc.teacher_id, tc.grade_id
            FROM teacher_capabilities tc
            WHERE tc.semester_id=? AND tc.enabled=1
              AND NOT EXISTS (
                SELECT 1 FROM weekly_courses wc
                WHERE wc.semester_id=tc.semester_id AND wc.teacher_id=tc.teacher_id
                  AND wc.subject_id=tc.subject_id AND wc.grade_id=tc.grade_id
                  AND wc.status='active'
              )
            ORDER BY grade_id
            """,
            (semester_id,),
        ):
            values = grade_overrides.setdefault(row["teacher_id"], [])
            if row["grade_id"] not in values:
                values.append(row["grade_id"])

        teachers = [
            {
                "id": row["teacher_id"],
                "name": row["teacher_name"],
                "active": row["status"] == "active",
                "additionalCapabilities": {
                    "subjects": subject_overrides.get(row["teacher_id"], []),
                    "grades": grade_overrides.get(row["teacher_id"], []),
                },
            }
            for row in connection.execute(
                """
                SELECT teacher_id, teacher_name, status
                FROM teachers
                WHERE teacher_id IN ({})
                ORDER BY display_order, rowid
                """.format(",".join("?" for _ in term_teacher_ids)),
                tuple(sorted(term_teacher_ids)),
            )
        ]
        periods = [
            {
                "id": row["period"],
                "name": row["period_name"],
                "startTime": row["start_time"],
                "endTime": row["end_time"],
                "allowsOrdinaryCourse": bool(row["enabled"]),
                "order": row["sort_order"],
                "continuousGroup": row["continuous_group"],
            }
            for row in connection.execute(
                """
                SELECT period, period_name, start_time, end_time,
                       continuous_group, sort_order, enabled
                FROM periods
                WHERE semester_id=?
                ORDER BY sort_order
                """,
                (semester_id,),
            )
        ]
        courses = [
            {
                "id": row["course_id"],
                "teacher": row["teacher_id"],
                "subject": row["subject_id"],
                "grade": row["grade_id"],
                "weekday": row["weekday"],
                "period": row["period"],
            }
            for row in connection.execute(
                """
                SELECT course_id, teacher_id, subject_id, grade_id, weekday, period
                FROM weekly_courses
                WHERE semester_id=? AND status='active'
                ORDER BY rowid
                """,
                (semester_id,),
            )
        ]
        unavailable = [
            {
                "weekday": row["weekday"],
                "period": row["period"],
                "grade": row["grade_id"],
                "label": row["reason"],
            }
            for row in connection.execute(
                """
                SELECT weekday, period, grade_id, reason
                FROM blocked_slots
                WHERE semester_id=? AND enabled=1
                ORDER BY weekday, period, grade_id
                """,
                (semester_id,),
            )
        ]
        calendar_exceptions = [
            {
                "date": row["date"],
                "dayType": row["day_type"],
                "weekdayOverride": row["weekday_override"],
                "description": row["description"],
                "notes": row["notes"],
            }
            for row in connection.execute(
                """
                SELECT date, day_type, weekday_override, description, notes
                FROM calendar_exceptions
                WHERE semester_id=?
                ORDER BY date
                """,
                (semester_id,),
            )
        ]
        return {
            "term": {
                "id": semester_id,
                "name": semester["semester_name"],
                "status": "current",
                "startDate": semester["start_date"],
                "endDate": semester["end_date"],
                "isTechnicalDefault": semester["notes"] == "Technical default seed",
            },
            "weekdays": weekdays,
            "periods": periods,
            "termTeacherIds": sorted(term_teacher_ids),
            "subjects": [
                row["subject_id"]
                for row in connection.execute(
                    "SELECT subject_id FROM subjects WHERE status='active' ORDER BY rowid"
                )
                if row["subject_id"] in term_subject_ids
            ],
            "subjectNames": {
                row["subject_id"]: row["subject_name"]
                for row in connection.execute(
                    "SELECT subject_id, subject_name FROM subjects WHERE status='active' ORDER BY rowid"
                )
                if row["subject_id"] in term_subject_ids
            },
            "grades": [
                row["grade_id"]
                for row in connection.execute(
                    "SELECT grade_id FROM grades WHERE status='active' ORDER BY sort_order"
                )
                if row["grade_id"] in term_grade_ids
            ],
            "gradeNames": {
                row["grade_id"]: row["grade_name"]
                for row in connection.execute(
                    "SELECT grade_id, grade_name FROM grades WHERE status='active' ORDER BY sort_order"
                )
                if row["grade_id"] in term_grade_ids
            },
            "teachers": teachers,
            "courses": courses,
            "unavailableSlots": unavailable,
            "calendarExceptions": calendar_exceptions,
            "seedVersion": self._app_meta(connection, "seed_version", "1"),
        }

    def _empty_model_data(self, connection) -> dict[str, Any]:
        weekdays_row = connection.execute(
            "SELECT value FROM app_meta WHERE key='weekdays_json'"
        ).fetchone()
        return {
            "term": {
                "id": "",
                "name": "暂无活动学期",
                "status": "uninitialized",
                "startDate": "",
                "endDate": "",
                "isTechnicalDefault": False,
            },
            "weekdays": _json_load(weekdays_row[0] if weekdays_row else None, []),
            "periods": [],
            "termTeacherIds": [],
            "subjects": [],
            "subjectNames": {},
            "grades": [],
            "gradeNames": {},
            "teachers": [],
            "courses": [],
            "unavailableSlots": [],
            "calendarExceptions": [],
            "seedVersion": self._app_meta(connection, "seed_version", "1"),
        }

    def _app_meta(self, connection, key: str, default: str = "") -> str:
        row = connection.execute(
            "SELECT value FROM app_meta WHERE key=?", (key,)
        ).fetchone()
        return str(row[0]) if row else default

    def _moves(self, connection, table: str, key: str, value: str) -> list[dict[str, Any]]:
        key_column = "plan_id" if table == "plan_moves" else "version_id"
        rows = connection.execute(
            f"""
            SELECT occurrence_id, base_course_id, teacher_id, subject_id, grade_id,
                   from_date, from_period, to_date, to_period
            FROM {table}
            WHERE {key_column}=?
            ORDER BY sequence
            """,
            (value,),
        )
        return [
            {
                "occurrenceId": row["occurrence_id"],
                "baseCourseId": row["base_course_id"],
                "teacher": row["teacher_id"],
                "subject": row["subject_id"],
                "grade": row["grade_id"],
                "fromDate": row["from_date"],
                "fromPeriod": row["from_period"],
                "toDate": row["to_date"],
                "toPeriod": row["to_period"],
            }
            for row in rows
        ]

    def _state_context(self, connection, model_data: dict[str, Any]) -> dict[str, Any]:
        semester_id = model_data["term"]["id"]
        leave_requests: list[dict[str, Any]] = []
        affected_by_leave: dict[str, list[dict[str, Any]]] = {}
        active_leave_ids: list[str] = []
        for row in connection.execute(
            """
            SELECT li.*, lb.status AS batch_status
            FROM leave_items li
            JOIN leave_batches lb ON lb.batch_id=li.batch_id
            WHERE lb.semester_id=?
            ORDER BY li.client_order, li.rowid
            """,
            (semester_id,),
        ):
            request = {
                "id": row["leave_item_id"],
                "teacher": row["teacher_id"],
                "startDate": row["start_date"],
                "startPeriod": row["start_period"],
                "endDate": row["end_date"],
                "endPeriod": row["end_period"],
                "reason": row["reason"],
                "leaveType": row["leave_type"] if "leave_type" in row.keys() else "unclassified",
                "reasonCode": row["reason_code"] if "reason_code" in row.keys() else "",
                "notes": row["notes"],
                "affectedOccurrenceIds": _json_load(
                    row["affected_occurrence_ids_json"], []
                ),
                "createdAt": row["created_at_utc"],
                "updatedAt": row["updated_at_utc"] or row["created_at_utc"],
            }
            leave_requests.append(request)
            affected_by_leave[request["id"]] = _json_load(row["affected_json"], [])
            if row["batch_status"] == "pending":
                active_leave_ids.append(request["id"])

        plans = list(
            connection.execute(
                """
                SELECT *
                FROM plans
                WHERE semester_id=?
                ORDER BY client_order, rowid
                """,
                (semester_id,),
            )
        )
        generated_plans: list[dict[str, Any]] = []
        drafts: list[dict[str, Any]] = []
        confirmed_plans: list[dict[str, Any]] = []
        for row in plans:
            moves = self._moves(connection, "plan_moves", "plan_id", row["plan_id"])
            client_id = row["client_plan_id"] or row["plan_id"]
            if row["status"] == "generated":
                generated_plans.append(
                    {
                        "id": client_id,
                        "status": "draft",
                        "leaveRequestIds": _json_load(row["leave_request_ids_json"], []),
                        "moves": moves,
                        "unresolvedOccurrenceIds": _json_load(row["unresolved_json"], []),
                        "scoreSummary": _json_load(row["score_summary_json"], {}),
                        "explanation": _json_load(row["explanation_json"], {}),
                    }
                )
            elif row["status"] == "draft":
                drafts.append(
                    {
                        "id": client_id,
                        "status": "draft",
                        "leaveRequestIds": _json_load(row["leave_request_ids_json"], []),
                        "moves": moves,
                        "unresolvedOccurrenceIds": _json_load(row["unresolved_json"], []),
                        "scoreSummary": _json_load(row["score_summary_json"], {}),
                        "reason": row["reason"],
                        "notes": row["notes"],
                        "createdAt": row["created_at_utc"],
                        "updatedAt": row["updated_at_utc"],
                    }
                )
            elif row["status"] == "confirmed":
                confirmed_plans.append(
                    {
                        "id": client_id,
                        "versionNumber": row["version_number"],
                        "moves": moves,
                        "reverted": bool(row["reverted"]),
                    }
                )

        versions: list[dict[str, Any]] = []
        for row in connection.execute(
            """
            SELECT *
            FROM schedule_versions
            WHERE semester_id=?
            ORDER BY CAST(SUBSTR(version_number, 2) AS INTEGER), created_at_utc
            """,
            (semester_id,),
        ):
            version = {
                "versionNumber": row["version_number"],
                "timestamp": row["created_at_utc"],
                "actionType": row["action_type"],
                "sourceDraftId": row["source_draft_id"],
                "leaveRequests": _json_load(row["leave_request_ids_json"], []),
                "moves": self._moves(
                    connection,
                    "schedule_version_moves",
                    "version_id",
                    row["version_id"],
                ),
                "reason": row["reason"],
                "notes": row["notes"],
                "stateSnapshot": _json_load(row["state_snapshot_json"], {}),
            }
            if row["action_type"] == "revert":
                version["revertedVersion"] = row["reverted_version_id"]
            versions.append(version)

        business_row = connection.execute(
            "SELECT value_json FROM settings WHERE setting_key='businessTime'"
        ).fetchone()
        state = {
            "schemaVersion": 1,
            "leaveRequests": leave_requests,
            "drafts": drafts,
            "confirmedPlans": confirmed_plans,
            "versions": versions,
            "teachers": model_data["teachers"],
            "businessTime": _json_load(
                business_row[0] if business_row else None,
                {"mode": "system", "manualDate": "", "manualTime": ""},
            ),
        }
        by_id = {item["id"]: item for item in leave_requests}
        active_leave_batch = [
            {
                "valid": True,
                "leaveRequest": by_id[leave_id],
                "affected": affected_by_leave.get(leave_id, []),
            }
            for leave_id in active_leave_ids
            if leave_id in by_id
        ]
        return {
            "state": state,
            "active_leave_batch": active_leave_batch,
            "generated_plans": generated_plans,
        }

    def _snapshot(self, connection) -> dict[str, Any]:
        model_data = self._model_data(connection)
        has_active_semester = bool(model_data["term"]["id"])
        context = self._state_context(connection, model_data) if has_active_semester else self._empty_state_context(connection)
        return {
            "ok": True,
            "data_revision": self._revision(connection),
            "model_data": model_data,
            "has_active_semester": has_active_semester,
            **context,
        }

    def _empty_state_context(self, connection) -> dict[str, Any]:
        business_row = connection.execute(
            "SELECT value_json FROM settings WHERE setting_key='businessTime'"
        ).fetchone()
        return {
            "state": {
                "schemaVersion": 1,
                "leaveRequests": [],
                "drafts": [],
                "confirmedPlans": [],
                "versions": [],
                "teachers": [],
                "businessTime": _json_load(
                    business_row[0] if business_row else None,
                    {"mode": "system", "manualDate": "", "manualTime": ""},
                ),
            },
            "active_leave_batch": [],
            "generated_plans": [],
        }

    def _validate_state(
        self,
        state: Any,
        active_leave_batch: Any,
        generated_plans: Any,
        *,
        allow_unclassified_new: bool = False,
    ) -> None:
        if not isinstance(state, dict) or state.get("schemaVersion") != 1:
            raise StateValidationError("state.schemaVersion 无效。")
        for key in ("leaveRequests", "drafts", "confirmedPlans", "versions", "teachers"):
            if not isinstance(state.get(key), list):
                raise StateValidationError(f"state.{key} 必须是数组。")
        if not isinstance(active_leave_batch, list) or not isinstance(generated_plans, list):
            raise StateValidationError("当前请假批次和生成方案必须是数组。")
        business_time = state.get("businessTime")
        if business_time is None:
            business_time = {}
        else:
            business_time = _require_dict(business_time, "state.businessTime")
        if business_time.get("mode", "system") not in {"system", "manual"}:
            raise StateValidationError("业务时间模式无效。")

        with self.database.read() as connection:
            model_data = self._model_data(connection)
            semester_id = connection.execute(
                "SELECT semester_id FROM semesters WHERE is_active=1"
            ).fetchone()[0]
            subject_ids = {
                row[0] for row in connection.execute("SELECT subject_id FROM subjects")
            }
            grade_ids = {
                row[0] for row in connection.execute("SELECT grade_id FROM grades")
            }
            period_ids = {
                row[0]
                for row in connection.execute(
                    "SELECT period FROM periods WHERE semester_id=?", (semester_id,)
                )
            }
            course_teacher_ids = {
                row[0]
                for row in connection.execute(
                    "SELECT DISTINCT teacher_id FROM weekly_courses WHERE semester_id=?",
                    (semester_id,),
                )
            }
            existing_leave_ids = {
                row[0] for row in connection.execute("SELECT leave_item_id FROM leave_items")
            }

        teacher_ids: set[str] = set()
        for teacher in state["teachers"]:
            teacher = _require_dict(teacher, "teacher")
            teacher_id = _require_text(teacher.get("id"), "teacher.id")
            _require_text(teacher.get("name"), "teacher.name")
            if teacher_id in teacher_ids:
                raise StateValidationError("教师 ID 重复。")
            teacher_ids.add(teacher_id)
            if "active" in teacher and not isinstance(teacher["active"], bool):
                raise StateValidationError("teacher.active 必须是布尔值。")
            capabilities = teacher.get("additionalCapabilities")
            if capabilities is None:
                capabilities = {}
            else:
                capabilities = _require_dict(
                    capabilities, "teacher.additionalCapabilities"
                )
            subjects = _require_text_list(
                capabilities.get("subjects", []),
                "teacher.additionalCapabilities.subjects",
            )
            grades = _require_text_list(
                capabilities.get("grades", []),
                "teacher.additionalCapabilities.grades",
            )
            if any(subject not in subject_ids for subject in subjects):
                raise StateValidationError("教师附加能力引用了不存在的学科。")
            if any(grade not in grade_ids for grade in grades):
                raise StateValidationError("教师附加能力引用了不存在的年级。")
        if not course_teacher_ids.issubset(teacher_ids):
            raise StateValidationError("state.teachers 缺少基础课表引用的教师。")

        leave_ids: set[str] = set()
        leaves_by_id: dict[str, dict[str, Any]] = {}
        for leave in state["leaveRequests"]:
            leave = _require_dict(leave, "leave")
            leave_id = _require_text(leave.get("id"), "leave.id")
            if leave_id in leave_ids:
                raise StateValidationError("请假 ID 重复。")
            leave_ids.add(leave_id)
            leaves_by_id[leave_id] = leave
            if leave.get("teacher") not in teacher_ids:
                raise StateValidationError("请假教师不存在。")
            for field in ("startDate", "startPeriod", "endDate", "endPeriod"):
                _require_text(leave.get(field), f"leave.{field}")
            if leave["startPeriod"] not in period_ids or leave["endPeriod"] not in period_ids:
                raise StateValidationError("请假引用了不存在的节次。")
            _require_text_list(
                leave.get("affectedOccurrenceIds", []),
                "leave.affectedOccurrenceIds",
            )
            leave_type = leave.get("leaveType", "unclassified")
            reason_code = leave.get("reasonCode", "")
            if leave_type not in {"personal", "official", "unclassified"}:
                raise StateValidationError("请假性质无效。")
            if not isinstance(reason_code, str):
                raise StateValidationError("请假原因代码无效。")
            if leave_type == "personal" and reason_code not in {"sick", "personal", "other"}:
                raise StateValidationError("因私请假原因无效。")
            if leave_type == "official" and reason_code not in {"business_trip", "training", "team_competition", "teaching_research", "other"}:
                raise StateValidationError("因公请假原因无效。")
            if leave_type == "unclassified" and reason_code:
                raise StateValidationError("未分类历史请假不能附带新原因代码。")
            if leave_type == "unclassified" and leave_id not in existing_leave_ids and not allow_unclassified_new:
                raise StateValidationError("新建请假必须选择因私或因公性质及对应原因。")

        active_leave_ids: set[str] = set()
        for entry in active_leave_batch:
            entry = _require_dict(entry, "active_leave_batch entry")
            leave = _require_dict(
                entry.get("leaveRequest"), "active_leave_batch.leaveRequest"
            )
            leave_id = leave.get("id")
            if leave_id not in leave_ids:
                raise StateValidationError("当前批次引用了不存在的请假。")
            if leave_id in active_leave_ids:
                raise StateValidationError("当前请假批次不能重复引用同一请假。")
            active_leave_ids.add(leave_id)
            if _json_dump(leave) != _json_dump(leaves_by_id[leave_id]):
                raise StateValidationError("当前批次请假与正式请假记录不一致。")
            affected = _require_list(
                entry.get("affected"), "active_leave_batch.affected"
            )
            for occurrence in affected:
                _require_dict(occurrence, "active_leave_batch.affected item")

        plan_ids: set[str] = set()
        for plan in generated_plans + state["drafts"] + state["confirmedPlans"]:
            plan = _require_dict(plan, "plan")
            plan_id = _require_text(plan.get("id"), "plan.id")
            if plan_id in plan_ids:
                raise StateValidationError("方案 ID 重复。")
            plan_ids.add(plan_id)
            moves = _require_list(plan.get("moves"), "plan.moves")
            leave_request_ids = _require_text_list(
                plan.get("leaveRequestIds", []), "plan.leaveRequestIds"
            )
            if any(leave_id not in leave_ids for leave_id in leave_request_ids):
                raise StateValidationError("方案引用了不存在的请假。")
            _require_text_list(
                plan.get("unresolvedOccurrenceIds", []),
                "plan.unresolvedOccurrenceIds",
            )
            self._validate_moves(
                moves, teacher_ids, subject_ids, grade_ids, period_ids
            )
            if plan in state["confirmedPlans"]:
                if plan.get("unresolvedOccurrenceIds", []):
                    raise StateValidationError("未覆盖全部请假课程的方案不能确认。")
                required_occurrences = {
                    occurrence_id
                    for leave_id in leave_request_ids
                    for occurrence_id in leaves_by_id[leave_id].get(
                        "affectedOccurrenceIds", []
                    )
                }
                moved_occurrences = {move.get("occurrenceId") for move in moves}
                if not required_occurrences.issubset(moved_occurrences):
                    raise StateValidationError("确认方案未覆盖全部请假课程。")

        active_moves = [
            move
            for plan in state["confirmedPlans"]
            if not plan.get("reverted", False)
            for move in plan["moves"]
        ]
        _validate_effective_moves(model_data, active_moves, state["leaveRequests"])
        for plan in generated_plans + state["drafts"]:
            _validate_effective_moves(
                model_data, active_moves + plan["moves"], state["leaveRequests"]
            )

        version_numbers: set[str] = set()
        versions_by_number: dict[str, dict[str, Any]] = {}
        confirmed_numbers: set[str] = set()
        reverted_numbers: set[str] = set()
        for version in state["versions"]:
            version = _require_dict(version, "version")
            number = _require_text(version.get("versionNumber"), "version.versionNumber")
            if number in version_numbers:
                raise StateValidationError("版本号重复。")
            version_numbers.add(number)
            versions_by_number[number] = version
            if version.get("actionType") not in {"initial", "confirm", "revert"}:
                raise StateValidationError("版本 actionType 无效。")
            version_moves = _require_list(version.get("moves"), "version.moves")
            self._validate_moves(
                version_moves, teacher_ids, subject_ids, grade_ids, period_ids
            )
            version_leave_ids = _require_text_list(
                version.get("leaveRequests", []), "version.leaveRequests"
            )
            if any(leave_id not in leave_ids for leave_id in version_leave_ids):
                raise StateValidationError("版本引用了不存在的请假。")
            snapshot = version.get("stateSnapshot", {})
            _require_dict(snapshot, "version.stateSnapshot")
            if version["actionType"] == "confirm":
                required_occurrences = {
                    occurrence_id
                    for leave_id in version_leave_ids
                    for occurrence_id in leaves_by_id[leave_id].get(
                        "affectedOccurrenceIds", []
                    )
                }
                moved_occurrences = {
                    move.get("occurrenceId") for move in version_moves
                }
                if not required_occurrences.issubset(moved_occurrences):
                    raise StateValidationError("确认版本未覆盖全部请假课程。")
                confirmed_numbers.add(number)
            elif version["actionType"] == "revert":
                reverted_number = _require_text(
                    version.get("revertedVersion"), "version.revertedVersion"
                )
                if reverted_number not in confirmed_numbers:
                    raise StateValidationError("撤销版本必须引用此前的确定版本。")
                if reverted_number in reverted_numbers:
                    raise StateValidationError("同一确定版本不能重复撤销。")
                reverted_numbers.add(reverted_number)

        confirmed_plans_by_number: dict[str, dict[str, Any]] = {}
        for plan in state["confirmedPlans"]:
            number = _require_text(
                plan.get("versionNumber"), "confirmedPlan.versionNumber"
            )
            if number in confirmed_plans_by_number:
                raise StateValidationError("同一版本不能有多个已确定方案。")
            if not isinstance(plan.get("reverted", False), bool):
                raise StateValidationError("confirmedPlan.reverted 必须是布尔值。")
            confirmed_plans_by_number[number] = plan

        if set(confirmed_plans_by_number) != confirmed_numbers:
            raise StateValidationError("确定版本与已确定方案不一致。")
        for number, plan in confirmed_plans_by_number.items():
            version = versions_by_number[number]
            if _json_dump(plan["moves"]) != _json_dump(version["moves"]):
                raise StateValidationError("确定版本与已确定方案的 moves 不一致。")
            if bool(plan.get("reverted")) != (number in reverted_numbers):
                raise StateValidationError("已确定方案的撤销状态与版本历史不一致。")

    def _validate_moves(
        self,
        moves: list[Any],
        teacher_ids: set[str],
        subject_ids: set[str],
        grade_ids: set[str],
        period_ids: set[str],
    ) -> None:
        occurrence_ids: set[str] = set()
        teacher_target_slots: set[tuple[str, str, str]] = set()
        grade_target_slots: set[tuple[str, str, str]] = set()
        for move in moves:
            if not isinstance(move, dict):
                raise StateValidationError("move 必须是对象。")
            for field in (
                "occurrenceId",
                "teacher",
                "subject",
                "grade",
                "fromDate",
                "fromPeriod",
                "toDate",
                "toPeriod",
            ):
                _require_text(move.get(field), f"move.{field}")
            if move["teacher"] not in teacher_ids:
                raise StateValidationError("move 引用了不存在的教师。")
            if move["subject"] not in subject_ids:
                raise StateValidationError("move 引用了不存在的学科。")
            if move["grade"] not in grade_ids:
                raise StateValidationError("move 引用了不存在的年级。")
            if move["fromPeriod"] not in period_ids or move["toPeriod"] not in period_ids:
                raise StateValidationError("move 引用了不存在的节次。")
            if move["occurrenceId"] in occurrence_ids:
                raise StateValidationError("同一课程实例在一个方案中最多参与一次。")
            occurrence_ids.add(move["occurrenceId"])
            teacher_target = (move["teacher"], move["toDate"], move["toPeriod"])
            if teacher_target in teacher_target_slots:
                raise StateValidationError("同一教师在同一日期和节次最多只能有一门课程。")
            teacher_target_slots.add(teacher_target)
            grade_target = (move["grade"], move["toDate"], move["toPeriod"])
            if grade_target in grade_target_slots:
                raise StateValidationError("同一年级在同一日期和节次最多只能有一门课程。")
            grade_target_slots.add(grade_target)

    def _assert_history_append_only(self, connection, state: dict[str, Any]) -> None:
        current = self._state_context(connection, self._model_data(connection))["state"]
        previous_versions = current["versions"]
        next_versions = state["versions"]
        if len(next_versions) < len(previous_versions):
            raise StateValidationError("已确定版本历史不能删除。")
        for index, version in enumerate(previous_versions):
            if _json_dump(version) != _json_dump(next_versions[index]):
                raise StateValidationError("已确定版本不能原地修改。")

        next_confirmed = {
            item["versionNumber"]: item for item in state["confirmedPlans"]
        }
        added_versions = next_versions[len(previous_versions) :]
        for previous in current["confirmedPlans"]:
            current_plan = next_confirmed.get(previous["versionNumber"])
            if not current_plan:
                raise StateValidationError("已确定方案不能删除。")
            previous_core = {**previous, "reverted": False}
            current_core = {**current_plan, "reverted": False}
            if _json_dump(previous_core) != _json_dump(current_core):
                raise StateValidationError("已确定方案内容不能原地修改。")
            if previous["reverted"] and not current_plan["reverted"]:
                raise StateValidationError("已撤销方案不能恢复为有效。")
            if not previous["reverted"] and current_plan["reverted"]:
                has_revert = any(
                    version.get("actionType") == "revert"
                    and version.get("revertedVersion") == previous["versionNumber"]
                    for version in added_versions
                )
                if not has_revert:
                    raise StateValidationError("撤销必须创建新的 revert 版本。")

    def write_state(
        self,
        expected_revision: int,
        state: dict[str, Any],
        active_leave_batch: list[dict[str, Any]],
        generated_plans: list[dict[str, Any]],
        *,
        allow_history_rewrite: bool = False,
        prune_omitted_teachers: bool = False,
        backup_record: dict[str, Any] | None = None,
        source_metadata: dict[str, str] | None = None,
        audit_log: AuditLog | None = None,
        audit_context: AuditContext | None = None,
        audit_event: dict[str, Any] | None = None,
        allow_unclassified_new: bool = False,
        _simulate_failure: bool = False,
    ) -> dict[str, Any]:
        self._validate_state(
            state, active_leave_batch, generated_plans,
            allow_unclassified_new=allow_unclassified_new,
        )
        with self.database.transaction() as connection:
            current_revision = self._revision(connection)
            if current_revision != expected_revision:
                raise RevisionConflictError(current_revision)
            existing_classifications = {
                row["leave_item_id"]: {
                    "leave_type": row["leave_type"],
                    "reason_code": row["reason_code"],
                    "reason": row["reason"],
                    "notes": row["notes"],
                }
                for row in connection.execute(
                    "SELECT leave_item_id, leave_type, reason_code, reason, notes FROM leave_items"
                )
            }
            classification_changes = []
            for leave in state.get("leaveRequests", []):
                previous = existing_classifications.get(leave.get("id"))
                if previous is None:
                    continue
                current = {
                    "leave_type": leave.get("leaveType", "unclassified"),
                    "reason_code": leave.get("reasonCode", ""),
                    "reason": leave.get("reason", ""),
                    "notes": leave.get("notes", ""),
                }
                if previous != current:
                    classification_changes.append({"leave_id": leave["id"], "old": previous, "new": current})
            if not allow_history_rewrite:
                self._assert_history_append_only(connection, state)
            self._replace_mutable(
                connection,
                state,
                active_leave_batch,
                generated_plans,
                prune_omitted_teachers=prune_omitted_teachers,
            )
            if _simulate_failure:
                raise RuntimeError("simulated transactional failure")
            next_revision = current_revision + 1
            timestamp = utc_now()
            connection.execute(
                """
                UPDATE app_meta
                SET value=?, updated_at_utc=?
                WHERE key='data_revision'
                """,
                (str(next_revision), timestamp),
            )
            if backup_record:
                connection.execute(
                    """
                    INSERT INTO backups(
                        backup_id, filename, sha256, schema_version,
                        application_version, reason, created_at_utc
                    ) VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        backup_record["backup_id"],
                        backup_record["filename"],
                        backup_record["sha256"],
                        backup_record["schema_version"],
                        APPLICATION_VERSION,
                        backup_record["reason"],
                        timestamp,
                    ),
                )
            for key, value in (source_metadata or {}).items():
                connection.execute(
                    """
                    INSERT INTO app_meta(key, value, updated_at_utc)
                    VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE
                    SET value=excluded.value, updated_at_utc=excluded.updated_at_utc
                    """,
                    (key, value, timestamp),
                )
            if audit_log is not None and audit_context is not None:
                details = audit_event or {}
                if classification_changes:
                    details = dict(details)
                    metadata = dict(details.get("metadata", {}))
                    metadata["leave_classification_changes"] = classification_changes
                    details["metadata"] = metadata
                audit_log.record(
                    audit_context,
                    action_type=details.get("action_type", "state_updated"),
                    object_type=details.get("object_type", "workspace"),
                    object_id=details.get("object_id"),
                    success=True,
                    previous_revision=current_revision,
                    new_revision=next_revision,
                    change_summary=details.get("change_summary", ""),
                    metadata=details.get("metadata", {}),
                    connection=connection,
                )
            return self._snapshot(connection)

    def _replace_mutable(
        self,
        connection,
        state: dict[str, Any],
        active_leave_batch: list[dict[str, Any]],
        generated_plans: list[dict[str, Any]],
        *,
        prune_omitted_teachers: bool,
    ) -> None:
        semester_id = connection.execute(
            "SELECT semester_id FROM semesters WHERE is_active=1"
        ).fetchone()[0]
        connection.execute(
            """
            DELETE FROM schedule_version_moves
            WHERE version_id IN (
                SELECT version_id FROM schedule_versions WHERE semester_id=?
            )
            """,
            (semester_id,),
        )
        connection.execute(
            "DELETE FROM schedule_versions WHERE semester_id=?", (semester_id,)
        )
        connection.execute(
            """
            DELETE FROM plan_leave_items
            WHERE plan_id IN (SELECT plan_id FROM plans WHERE semester_id=?)
            """,
            (semester_id,),
        )
        connection.execute(
            """
            DELETE FROM plan_moves
            WHERE plan_id IN (SELECT plan_id FROM plans WHERE semester_id=?)
            """,
            (semester_id,),
        )
        connection.execute("DELETE FROM plans WHERE semester_id=?", (semester_id,))
        connection.execute(
            """
            DELETE FROM leave_items
            WHERE batch_id IN (
                SELECT batch_id FROM leave_batches WHERE semester_id=?
            )
            """,
            (semester_id,),
        )
        connection.execute(
            "DELETE FROM leave_batches WHERE semester_id=?", (semester_id,)
        )

        timestamp = utc_now()
        connection.execute(
            """
            UPDATE teachers SET status='inactive', updated_at_utc=?
            WHERE teacher_id IN (
                SELECT DISTINCT teacher_id FROM weekly_courses WHERE semester_id=?
            )
            """,
            (timestamp, semester_id),
        )
        connection.execute(
            "DELETE FROM teacher_subject_overrides WHERE semester_id=?",
            (semester_id,),
        )
        connection.execute(
            "DELETE FROM teacher_grade_overrides WHERE semester_id=?",
            (semester_id,),
        )
        for teacher_order, teacher in enumerate(state["teachers"]):
            connection.execute(
                """
                INSERT INTO teachers(
                    teacher_id, teacher_name, status, notes,
                    created_at_utc, updated_at_utc, display_order
                ) VALUES (?, ?, ?, '', ?, ?, ?)
                ON CONFLICT(teacher_id) DO UPDATE SET
                    teacher_name=excluded.teacher_name,
                    status=excluded.status,
                    updated_at_utc=excluded.updated_at_utc,
                    display_order=excluded.display_order
                """,
                (
                    teacher["id"],
                    teacher["name"],
                    "active" if teacher.get("active", True) else "inactive",
                    timestamp,
                    timestamp,
                    teacher_order,
                ),
            )
            extra = teacher.get("additionalCapabilities") or {}
            for subject_id in extra.get("subjects", []):
                connection.execute(
                    """
                    INSERT INTO teacher_subject_overrides
                    VALUES (?, ?, ?, 1, '')
                    """,
                    (semester_id, teacher["id"], subject_id),
                )
            for grade_id in extra.get("grades", []):
                connection.execute(
                    """
                    INSERT INTO teacher_grade_overrides
                    VALUES (?, ?, ?, 1, '')
                    """,
                    (semester_id, teacher["id"], grade_id),
                )

        if prune_omitted_teachers:
            self._prune_omitted_teachers(
                connection, {teacher["id"] for teacher in state["teachers"]}
            )

        business_time = state.get("businessTime") or {
            "mode": "system",
            "manualDate": "",
            "manualTime": "",
        }
        connection.execute(
            """
            INSERT INTO settings(setting_key, value_json, updated_at_utc)
            VALUES ('businessTime', ?, ?)
            ON CONFLICT(setting_key) DO UPDATE SET
                value_json=excluded.value_json,
                updated_at_utc=excluded.updated_at_utc
            """,
            (_json_dump(business_time), timestamp),
        )

        active_entries = {
            entry["leaveRequest"]["id"]: entry for entry in active_leave_batch
        }
        current_batch_id = "current-batch:" + semester_id
        history_batch_id = "history-batch:" + semester_id
        history_ids = [
            leave["id"]
            for leave in state["leaveRequests"]
            if leave["id"] not in active_entries
        ]
        if active_entries:
            connection.execute(
                """
                INSERT INTO leave_batches
                VALUES (?, ?, 'pending', '', '', ?, ?)
                """,
                (current_batch_id, semester_id, timestamp, timestamp),
            )
        if history_ids:
            connection.execute(
                """
                INSERT INTO leave_batches
                VALUES (?, ?, 'history', '', '', ?, ?)
                """,
                (history_batch_id, semester_id, timestamp, timestamp),
            )
        for leave_order, leave in enumerate(state["leaveRequests"]):
            entry = active_entries.get(leave["id"])
            batch_id = current_batch_id if entry else history_batch_id
            connection.execute(
                """
                INSERT INTO leave_items(
                    leave_item_id, batch_id, external_leave_id, teacher_id,
                    start_datetime, end_datetime, status, reason, notes,
                    created_at_utc, start_date, start_period, end_date, end_period,
                    affected_occurrence_ids_json, affected_json, updated_at_utc,
                    client_order, leave_type, reason_code
                ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    leave["id"],
                    batch_id,
                    leave["teacher"],
                    leave["startDate"] + "T00:00:00",
                    leave["endDate"] + "T00:00:00",
                    "pending" if entry else "recorded",
                    leave.get("reason", ""),
                    leave.get("notes", ""),
                    leave.get("createdAt") or timestamp,
                    leave["startDate"],
                    leave["startPeriod"],
                    leave["endDate"],
                    leave["endPeriod"],
                    _json_dump(leave.get("affectedOccurrenceIds", [])),
                    _json_dump(entry.get("affected", []) if entry else []),
                    leave.get("updatedAt") or leave.get("createdAt") or timestamp,
                    leave_order,
                    leave.get("leaveType", "unclassified"),
                    leave.get("reasonCode", ""),
                ),
            )

        for plan_order, plan in enumerate(generated_plans):
            self._insert_plan(
                connection,
                semester_id,
                "generated",
                plan,
                None,
                False,
                plan_order,
            )
        for plan_order, draft in enumerate(state["drafts"]):
            self._insert_plan(
                connection,
                semester_id,
                "draft",
                draft,
                None,
                False,
                plan_order,
            )
        for plan_order, plan in enumerate(state["confirmedPlans"]):
            self._insert_plan(
                connection,
                semester_id,
                "confirmed",
                plan,
                plan.get("versionNumber"),
                bool(plan.get("reverted")),
                plan_order,
            )
        for version in state["versions"]:
            version_id = (
                "version:" + semester_id + ":" + version["versionNumber"]
            )
            connection.execute(
                """
                INSERT INTO schedule_versions(
                    version_id, semester_id, version_number, action_type,
                    source_draft_id, reverted_version_id, reason, notes,
                    state_snapshot_json, created_at_utc, leave_request_ids_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    version_id,
                    semester_id,
                    version["versionNumber"],
                    version["actionType"],
                    version.get("sourceDraftId"),
                    version.get("revertedVersion"),
                    version.get("reason", ""),
                    version.get("notes", ""),
                    _json_dump(version.get("stateSnapshot", {})),
                    version.get("timestamp") or timestamp,
                    _json_dump(version.get("leaveRequests", [])),
                ),
            )
            self._insert_moves(
                connection,
                "schedule_version_moves",
                "version_id",
                version_id,
                version.get("moves", []),
            )

    def _prune_omitted_teachers(
        self, connection, retained_teacher_ids: set[str]
    ) -> None:
        placeholders = ",".join("?" for _ in retained_teacher_ids)
        retained_clause = (
            f"teachers.teacher_id NOT IN ({placeholders})"
            if retained_teacher_ids
            else "1=1"
        )
        connection.execute(
            f"""
            DELETE FROM teachers
            WHERE {retained_clause}
              AND NOT EXISTS (
                  SELECT 1 FROM teacher_capabilities item
                  WHERE item.teacher_id=teachers.teacher_id
              )
              AND NOT EXISTS (
                  SELECT 1 FROM teacher_subject_overrides item
                  WHERE item.teacher_id=teachers.teacher_id
              )
              AND NOT EXISTS (
                  SELECT 1 FROM teacher_grade_overrides item
                  WHERE item.teacher_id=teachers.teacher_id
              )
              AND NOT EXISTS (
                  SELECT 1 FROM weekly_courses item
                  WHERE item.teacher_id=teachers.teacher_id
              )
              AND NOT EXISTS (
                  SELECT 1 FROM leave_items item
                  WHERE item.teacher_id=teachers.teacher_id
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM plan_moves item
                  JOIN plans plan ON plan.plan_id=item.plan_id
                  WHERE item.teacher_id=teachers.teacher_id
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM schedule_version_moves item
                  JOIN schedule_versions version ON version.version_id=item.version_id
                  WHERE item.teacher_id=teachers.teacher_id
              )
              AND NOT EXISTS (
                  SELECT 1 FROM audit_events event
                  WHERE event.object_type='teacher'
                    AND event.object_id=teachers.teacher_id
              )
            """,
            tuple(sorted(retained_teacher_ids)),
        )

    def _insert_plan(
        self,
        connection,
        semester_id: str,
        status: str,
        plan: dict[str, Any],
        version_number: str | None,
        reverted: bool,
        client_order: int,
    ) -> None:
        database_id = semester_id + ":" + status + ":" + plan["id"]
        timestamp = plan.get("createdAt") or utc_now()
        connection.execute(
            """
            INSERT INTO plans(
                plan_id, batch_id, status, score_summary_json, unresolved_json,
                reason, notes, created_at_utc, updated_at_utc, client_plan_id,
                semester_id, leave_request_ids_json, explanation_json,
                version_number, reverted, client_order
            ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                database_id,
                status,
                _json_dump(plan.get("scoreSummary", {})),
                _json_dump(plan.get("unresolvedOccurrenceIds", [])),
                plan.get("reason", ""),
                plan.get("notes", ""),
                timestamp,
                plan.get("updatedAt") or timestamp,
                plan["id"],
                semester_id,
                _json_dump(plan.get("leaveRequestIds", [])),
                _json_dump(plan.get("explanation", {})),
                version_number,
                1 if reverted else 0,
                client_order,
            ),
        )
        self._insert_moves(
            connection, "plan_moves", "plan_id", database_id, plan.get("moves", [])
        )
        existing_leave_ids = {
            row[0] for row in connection.execute("SELECT leave_item_id FROM leave_items")
        }
        for leave_id in plan.get("leaveRequestIds", []):
            if leave_id in existing_leave_ids:
                connection.execute(
                    "INSERT INTO plan_leave_items VALUES (?, ?)",
                    (database_id, leave_id),
                )

    def _insert_moves(
        self,
        connection,
        table: str,
        key_column: str,
        key_value: str,
        moves: list[dict[str, Any]],
    ) -> None:
        for sequence, move in enumerate(moves):
            connection.execute(
                f"""
                INSERT INTO {table}(
                    {key_column}, sequence, occurrence_id, base_course_id,
                    teacher_id, subject_id, grade_id, from_date, from_period,
                    to_date, to_period
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    key_value,
                    sequence,
                    move["occurrenceId"],
                    move.get("baseCourseId"),
                    move["teacher"],
                    move["subject"],
                    move["grade"],
                    move["fromDate"],
                    move["fromPeriod"],
                    move["toDate"],
                    move["toPeriod"],
                ),
            )

    def reset(
        self,
        expected_revision: int,
        *,
        audit_log: AuditLog | None = None,
        audit_context: AuditContext | None = None,
        audit_event: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        seed = json.loads(self.database.seed_path.read_text(encoding="utf-8"))
        state = {
            "schemaVersion": 1,
            "leaveRequests": [],
            "drafts": [],
            "confirmedPlans": [],
            "versions": [],
            "teachers": seed["teachers"],
            "businessTime": {
                "mode": "system",
                "manualDate": "",
                "manualTime": "",
            },
        }
        return self.write_state(
            expected_revision,
            state,
            [],
            [],
            allow_history_rewrite=True,
            prune_omitted_teachers=True,
            audit_log=audit_log,
            audit_context=audit_context,
            audit_event=audit_event,
        )

    def preview_legacy_import(self, text: str) -> dict[str, Any]:
        try:
            state = json.loads(text)
        except json.JSONDecodeError as error:
            raise StateValidationError("导入文件不是有效 JSON。") from error
        self._validate_state(
            _normalize_legacy_leave_classification(state), [], [],
            allow_unclassified_new=True,
        )
        with self.database.read() as connection:
            course_count = connection.execute(
                """
                SELECT COUNT(*)
                FROM weekly_courses
                WHERE semester_id=(
                    SELECT semester_id FROM semesters WHERE is_active=1
                ) AND status='active'
                """
            ).fetchone()[0]
            revision = self._revision(connection)
        moves = sum(
            len(item.get("moves", []))
            for item in state["drafts"]
            + state["confirmedPlans"]
            + state["versions"]
        )
        capabilities = sum(
            len((teacher.get("additionalCapabilities") or {}).get("subjects", []))
            + len((teacher.get("additionalCapabilities") or {}).get("grades", []))
            for teacher in state["teachers"]
        )
        return {
            "ok": True,
            "summary": {
                "teachers": len(state["teachers"]),
                "courses": course_count,
                "capabilities": capabilities,
                "leaveRequests": len(state["leaveRequests"]),
                "leaveBatches": 0,
                "drafts": len(state["drafts"]),
                "confirmedPlans": len(state["confirmedPlans"]),
                "versions": len(state["versions"]),
                "moves": moves,
                "businessTime": state.get("businessTime")
                or {"mode": "system", "manualDate": "", "manualTime": ""},
            },
            "data_revision": revision,
            "source_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            "requires_overwrite_confirmation": revision > 1,
            "message": (
                "数据库已有用户操作记录，不支持自动合并；请先备份并明确确认覆盖。"
                if revision > 1
                else "可导入到当前新建共享数据库。"
            ),
        }

    def import_legacy(
        self,
        text: str,
        expected_revision: int,
        confirm_overwrite: bool,
        *,
        audit_log: AuditLog | None = None,
        audit_context: AuditContext | None = None,
        audit_event: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        preview = self.preview_legacy_import(text)
        if preview["requires_overwrite_confirmation"] and not confirm_overwrite:
            raise ExistingDataError(
                "数据库已有记录；不支持自动合并，请先备份并明确确认覆盖。"
            )
        state = _normalize_legacy_leave_classification(json.loads(text))
        source_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()
        with self.database.exclusive():
            backup_dir = self.database.path.parent / "backups"
            backup_dir.mkdir(parents=True, exist_ok=True)
            backup_id = "backup-" + uuid.uuid4().hex
            backup_path = backup_dir / f"legacy-import-before-{backup_id}.sqlite3"
            create_sqlite_backup(self.database.path, backup_path)
            backup_hash = hashlib.sha256(backup_path.read_bytes()).hexdigest()
            return self.write_state(
                expected_revision,
                state,
                [],
                [],
                allow_history_rewrite=True,
                prune_omitted_teachers=True,
                backup_record={
                    "backup_id": backup_id,
                    "filename": str(backup_path.relative_to(self.database.path.parent)),
                    "sha256": backup_hash,
                    "schema_version": self.database.schema_version(),
                    "reason": "legacy_import",
                },
                source_metadata={
                    "legacy_source_sha256": source_hash,
                    "legacy_imported_at_utc": utc_now(),
                },
                audit_log=audit_log,
                audit_context=audit_context,
                audit_event=audit_event,
                allow_unclassified_new=True,
            )
