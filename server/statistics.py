"""Read-time leave and rescheduling statistics derived from SQLite facts."""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
import json
from typing import Any

from .database import Database


WEEKDAYS = ("星期一", "星期二", "星期三", "星期四", "星期五")
PERSONAL_REASONS = {"sick", "personal", "other"}
OFFICIAL_REASONS = {
    "business_trip", "training", "team_competition", "teaching_research", "other"
}
PROCESSING_STATUSES = {
    "pending", "draft_pending", "confirmed_partial", "confirmed_complete", "reverted_pending"
}
LEAVE_TYPE_LABELS = {
    "personal": "因私请假", "official": "因公请假", "unclassified": "未分类"
}
REASON_LABELS = {
    "sick": "病假", "personal": "事假", "business_trip": "公差", "training": "培训",
    "team_competition": "比赛带队", "teaching_research": "教研活动", "other": "其他",
}
PROCESSING_STATUS_LABELS = {
    "pending": "待处理", "draft_pending": "草稿待确认",
    "confirmed_partial": "已确认部分解决", "confirmed_complete": "已确认全部解决",
    "reverted_pending": "撤销后待处理",
}


def _parse(value: str) -> date:
    return date.fromisoformat(value)


def _dates(start: str, end: str):
    current = _parse(start)
    final = _parse(end)
    while current <= final:
        yield current.isoformat()
        current += timedelta(days=1)


def _week_key(value: str) -> str:
    current = _parse(value)
    return (current - timedelta(days=current.weekday())).isoformat()


def _within_period_range(periods: list[str], leave: dict[str, Any], value: str, period: str) -> bool:
    if value < leave["start_date"] or value > leave["end_date"]:
        return False
    index = periods.index(period)
    if value == leave["start_date"] and index < periods.index(leave["start_period"]):
        return False
    if value == leave["end_date"] and index > periods.index(leave["end_period"]):
        return False
    return True


def _json_list(value: str | None) -> list[Any]:
    try:
        result = json.loads(value or "[]")
    except (TypeError, json.JSONDecodeError):
        return []
    return result if isinstance(result, list) else []


def _json_object(value: str | None) -> dict[str, Any]:
    try:
        result = json.loads(value or "{}")
    except (TypeError, json.JSONDecodeError):
        return {}
    return result if isinstance(result, dict) else {}


def _leave_type_label(value: str) -> str:
    return LEAVE_TYPE_LABELS.get(value, "未分类")


def _reason_label(leave: dict[str, Any]) -> str:
    if leave.get("leave_type") == "unclassified":
        return leave.get("reason") or "未分类"
    return REASON_LABELS.get(leave.get("reason_code", ""), leave.get("reason") or "未填写")


class StatisticsService:
    """Calculates current statistics without storing redundant aggregates."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def report(self, filters: dict[str, str]) -> dict[str, Any]:
        with self.database.read() as connection:
            semester_id = filters.get("semester_id") or self.database.active_semester_id()
            semester = connection.execute(
                "SELECT semester_id, semester_name, start_date, end_date FROM semesters WHERE semester_id=?",
                (semester_id,),
            ).fetchone()
            if not semester:
                raise ValueError("请选择存在的学期。")
            start_date = max(filters.get("start_date") or semester["start_date"], semester["start_date"])
            end_date = min(filters.get("end_date") or semester["end_date"], semester["end_date"])
            if start_date > end_date:
                raise ValueError("统计开始日期不能晚于结束日期。")
            leave_type = filters.get("leave_type", "")
            reason_code = filters.get("reason_code", "")
            teacher_id = filters.get("teacher_id", "")
            processing_status = filters.get("processing_status", "")
            batch_id_filter = filters.get("batch_id", "")
            if leave_type and leave_type not in {"personal", "official", "unclassified"}:
                raise ValueError("请假性质筛选无效。")
            if reason_code and reason_code not in PERSONAL_REASONS | OFFICIAL_REASONS:
                raise ValueError("请假原因筛选无效。")
            if processing_status and processing_status not in PROCESSING_STATUSES:
                raise ValueError("处理状态筛选无效。")

            candidate_leaves = [dict(row) for row in connection.execute(
                """
                SELECT li.*, lb.semester_id
                FROM leave_items li JOIN leave_batches lb ON lb.batch_id=li.batch_id
                WHERE lb.semester_id=? AND li.start_date<=? AND li.end_date>=?
                ORDER BY li.created_at_utc, li.leave_item_id
                """,
                (semester_id, end_date, start_date),
            )]
            candidate_leaves = [leave for leave in candidate_leaves if (
                (not leave_type or leave["leave_type"] == leave_type)
                and (not reason_code or leave["reason_code"] == reason_code)
                and (not teacher_id or leave["teacher_id"] == teacher_id)
                and (not batch_id_filter or leave["batch_id"] == batch_id_filter)
            )]

            teachers = {
                row["teacher_id"]: row["teacher_name"]
                for row in connection.execute("SELECT teacher_id, teacher_name FROM teachers")
            }
            periods = [row["period"] for row in connection.execute(
                "SELECT period FROM periods WHERE semester_id=? ORDER BY sort_order", (semester_id,)
            )]
            courses = [dict(row) for row in connection.execute(
                """SELECT course_id, weekday, period, grade_id, teacher_id, subject_id
                   FROM weekly_courses WHERE semester_id=? AND status='active'""",
                (semester_id,),
            )]
            calendar = {
                row["date"]: dict(row) for row in connection.execute(
                    "SELECT date, day_type, weekday_override, description FROM calendar_exceptions WHERE semester_id=?",
                    (semester_id,),
                )
            }
            blocked = {
                (row["weekday"], row["period"], row["grade_id"])
                for row in connection.execute(
                    """SELECT weekday, period, grade_id FROM blocked_slots
                       WHERE semester_id=? AND enabled=1""",
                    (semester_id,),
                )
            }

            def instructional_weekday(value: str) -> str | None:
                exception = calendar.get(value)
                if exception and exception["day_type"] in {"holiday", "no_class", "exam", "school_event"}:
                    return None
                if exception and exception["day_type"] == "makeup_workday":
                    return exception["weekday_override"]
                current = _parse(value)
                return WEEKDAYS[current.weekday()] if current.weekday() < 5 else None

            def blocked_slot(weekday: str, period: str, grade: str) -> bool:
                if (weekday, period, "ALL") in blocked or (weekday, period, grade) in blocked:
                    return True
                return weekday == "星期五" and period == "第五节"

            affected: dict[str, set[str]] = {}
            absence_days: dict[str, set[str]] = defaultdict(set)
            for leave in candidate_leaves:
                occurrences: set[str] = set()
                scoped_start = max(start_date, leave["start_date"])
                scoped_end = min(end_date, leave["end_date"])
                for value in _dates(scoped_start, scoped_end):
                    weekday = instructional_weekday(value)
                    if not weekday:
                        continue
                    for course in courses:
                        if course["teacher_id"] != leave["teacher_id"] or course["weekday"] != weekday:
                            continue
                        if blocked_slot(weekday, course["period"], course["grade_id"]):
                            continue
                        if _within_period_range(periods, leave, value, course["period"]):
                            occurrences.add(course["course_id"] + "@" + value)
                affected[leave["leave_item_id"]] = occurrences
                if occurrences:
                    absence_days[leave["teacher_id"]].update(item.rsplit("@", 1)[1] for item in occurrences)

            leave_batches = {
                row["leave_item_id"]: row["batch_id"]
                for row in connection.execute(
                    """SELECT li.leave_item_id, li.batch_id FROM leave_items li
                       JOIN leave_batches lb ON lb.batch_id=li.batch_id
                       WHERE lb.semester_id=?""",
                    (semester_id,),
                )
            }
            version_rows = [dict(row) for row in connection.execute(
                """SELECT version_id, version_number, action_type, reverted_version_id,
                          leave_request_ids_json, state_snapshot_json, created_at_utc
                   FROM schedule_versions WHERE semester_id=?
                   ORDER BY CAST(SUBSTR(version_number, 2) AS INTEGER), created_at_utc""",
                (semester_id,),
            )]
            version_timestamps = {
                row["version_number"]: row["created_at_utc"]
                for row in version_rows
            }
            version_moves: dict[str, list[dict[str, Any]]] = defaultdict(list)
            for row in connection.execute(
                """SELECT svm.*, sv.version_number FROM schedule_version_moves svm
                   JOIN schedule_versions sv ON sv.version_id=svm.version_id
                   WHERE sv.semester_id=?
                   ORDER BY CAST(SUBSTR(sv.version_number, 2) AS INTEGER), sv.created_at_utc, svm.sequence""",
                (semester_id,),
            ):
                version_moves[row["version_number"]].append(dict(row))

            # The newest version snapshot is the same append-only state the
            # actual timetable projects. It carries accumulated confirms and
            # drops moves removed by a later revert.
            latest_snapshot: dict[str, Any] = {}
            source_by_occurrence: dict[str, dict[str, Any]] = {}
            version_by_number = {row["version_number"]: row for row in version_rows}
            for version in version_rows:
                snapshot = _json_object(version["state_snapshot_json"])
                if isinstance(snapshot.get("activeMoves"), list):
                    latest_snapshot = snapshot
                leave_ids = _json_list(version["leave_request_ids_json"])
                for move in version_moves[version["version_number"]]:
                    source_by_occurrence[move["occurrence_id"]] = {
                        **move, "leave_ids": leave_ids,
                        "version_number": version["version_number"],
                    }
            final_moves: dict[str, dict[str, Any]] = {}
            for move in latest_snapshot.get("activeMoves", []):
                if not isinstance(move, dict) or not isinstance(move.get("occurrenceId"), str):
                    continue
                final_moves[move["occurrenceId"]] = move
            active_version_moves: list[dict[str, Any]] = []
            for occurrence_id, move in final_moves.items():
                source = source_by_occurrence.get(occurrence_id)
                if not source:
                    continue
                target_date = move.get("toDate", source["to_date"])
                target_period = move.get("toPeriod", source["to_period"])
                if not isinstance(target_date, str) or not isinstance(target_period, str) or not instructional_weekday(target_date):
                    continue
                active_version_moves.append({**source, "to_date": target_date, "to_period": target_period})

            batch_members: dict[str, set[str]] = defaultdict(set)
            for row in connection.execute(
                """SELECT li.batch_id, li.teacher_id FROM leave_items li
                   JOIN leave_batches lb ON lb.batch_id=li.batch_id WHERE lb.semester_id=?""",
                (semester_id,),
            ):
                batch_members[row["batch_id"]].add(row["teacher_id"])

            draft_leave_ids: dict[str, set[str]] = defaultdict(set)
            draft_occurrences: dict[str, set[str]] = defaultdict(set)
            draft_plans = [dict(row) for row in connection.execute(
                "SELECT plan_id, leave_request_ids_json FROM plans WHERE semester_id=? AND status='draft'",
                (semester_id,),
            )]
            for plan in draft_plans:
                draft_leave_ids[plan["plan_id"]].update(_json_list(plan["leave_request_ids_json"]))
            for row in connection.execute(
                """SELECT pli.plan_id, pli.leave_item_id FROM plan_leave_items pli
                   JOIN plans p ON p.plan_id=pli.plan_id WHERE p.semester_id=? AND p.status='draft'""",
                (semester_id,),
            ):
                draft_leave_ids[row["plan_id"]].add(row["leave_item_id"])
            for plan in draft_plans:
                move_ids = [row["occurrence_id"] for row in connection.execute(
                    "SELECT occurrence_id FROM plan_moves WHERE plan_id=?", (plan["plan_id"],)
                )]
                for leave_id in draft_leave_ids[plan["plan_id"]]:
                    draft_occurrences[leave_id].update(move_ids)
            draft_leave_item_ids = {leave_id for leave_ids in draft_leave_ids.values() for leave_id in leave_ids}

            confirmed_versions_by_leave: dict[str, list[str]] = defaultdict(list)
            historical_resolutions: dict[str, set[str]] = defaultdict(set)
            for version in version_rows:
                if version["action_type"] != "confirm":
                    continue
                leave_ids = _json_list(version["leave_request_ids_json"])
                for leave_id in leave_ids:
                    confirmed_versions_by_leave[leave_id].append(version["version_number"])
                for move in version_moves[version["version_number"]]:
                    for leave_id in leave_ids:
                        leave = next((item for item in candidate_leaves if item["leave_item_id"] == leave_id), None)
                        if leave and move["occurrence_id"] in affected[leave_id] and not _within_period_range(periods, leave, move["to_date"], move["to_period"]):
                            historical_resolutions[leave_id].add(move["occurrence_id"])

            creation_audits: dict[str, dict[str, Any]] = {}
            for row in connection.execute(
                """SELECT object_id, operator_name_snapshot, server_time_utc
                   FROM audit_events WHERE object_type='leave' AND action_type='leave_added'
                   ORDER BY server_time_utc"""
            ):
                if row["object_id"] and row["object_id"] not in creation_audits:
                    creation_audits[row["object_id"]] = dict(row)

            course_by_id = {course["course_id"]: course for course in courses}
            active_move_by_occurrence = {move["occurrence_id"]: move for move in active_version_moves}
            leave_details: list[dict[str, Any]] = []
            leaves: list[dict[str, Any]] = []
            for leave in candidate_leaves:
                leave_id = leave["leave_item_id"]
                covered = {
                    move["occurrence_id"] for move in active_version_moves
                    if leave_id in move["leave_ids"]
                    and move["occurrence_id"] in affected[leave_id]
                    and not _within_period_range(periods, leave, move["to_date"], move["to_period"])
                }
                resolved_count = len(covered)
                affected_count = len(affected[leave_id])
                unresolved_count = max(0, affected_count - resolved_count)
                has_draft = leave_id in draft_leave_item_ids
                if affected_count and not unresolved_count:
                    status = "confirmed_complete"
                elif resolved_count:
                    status = "confirmed_partial"
                elif historical_resolutions[leave_id]:
                    status = "reverted_pending"
                elif has_draft:
                    status = "draft_pending"
                else:
                    status = "pending"
                if processing_status and status != processing_status:
                    continue
                leaves.append(leave)
                audit = creation_audits.get(leave_id, {})
                active_versions = sorted({
                    move["version_number"] for move in active_version_moves
                    if leave_id in move["leave_ids"] and move["occurrence_id"] in covered
                })
                related_version = "、".join(active_versions)
                if not related_version and historical_resolutions[leave_id]:
                    related_version = (confirmed_versions_by_leave[leave_id][-1] if confirmed_versions_by_leave[leave_id] else "") + "（已撤销）"
                course_details: list[dict[str, Any]] = []
                for occurrence_id in sorted(affected[leave_id], key=lambda item: (item.rsplit("@", 1)[1], periods.index(course_by_id[item.rsplit("@", 1)[0]]["period"]), item)):
                    course_id, original_date = occurrence_id.rsplit("@", 1)
                    course = course_by_id[course_id]
                    move = active_move_by_occurrence.get(occurrence_id)
                    resolved = bool(move and leave_id in move["leave_ids"] and occurrence_id in covered)
                    if resolved:
                        course_status = "confirmed_resolved"
                        course_status_label = "已确认解决"
                    elif occurrence_id in historical_resolutions[leave_id]:
                        course_status = "reverted_unresolved"
                        course_status_label = "已撤销后未解决"
                    elif occurrence_id in draft_occurrences[leave_id]:
                        course_status = "draft"
                        course_status_label = "草稿中"
                    else:
                        course_status = "unresolved"
                        course_status_label = "未确认解决"
                    course_details.append({
                        "occurrence_id": occurrence_id,
                        "original_date": original_date,
                        "original_period": course["period"],
                        "grade": course["grade_id"], "subject": course["subject_id"],
                        "teacher": teachers.get(course["teacher_id"], course["teacher_id"]),
                        "status": course_status, "status_label": course_status_label,
                        "adjusted_date": move["to_date"] if resolved else "",
                        "adjusted_period": move["to_period"] if resolved else "",
                        "adjusted_grade": move["grade_id"] if resolved else "",
                        "adjusted_subject": move["subject_id"] if resolved else "",
                        "adjusted_teacher": teachers.get(move["teacher_id"], move["teacher_id"]) if resolved else "",
                        "confirmed_version": move["version_number"] if resolved else (confirmed_versions_by_leave[leave_id][-1] if historical_resolutions[leave_id] else ""),
                    })
                leave_details.append({
                    "leave_item_id": leave_id, "batch_id": leave["batch_id"],
                    "batch_label": "同批次 " + str(len(batch_members[leave["batch_id"]])) + " 位教师",
                    "batch_teacher_count": len(batch_members[leave["batch_id"]]),
                    "teacher_id": leave["teacher_id"], "teacher_name": teachers.get(leave["teacher_id"], leave["teacher_id"]),
                    "leave_type": leave["leave_type"], "leave_type_label": _leave_type_label(leave["leave_type"]),
                    "reason_code": leave["reason_code"], "reason_label": _reason_label(leave),
                    "reason_text": leave.get("reason") or "", "notes": leave.get("notes") or "",
                    "start_date": leave["start_date"], "start_period": leave["start_period"],
                    "end_date": leave["end_date"], "end_period": leave["end_period"],
                    "start_display": leave["start_date"] + " " + leave["start_period"],
                    "end_display": leave["end_date"] + " " + leave["end_period"],
                    "absence_days": len({item.rsplit("@", 1)[1] for item in affected[leave_id]}),
                    "affected_periods": affected_count, "resolved_periods": resolved_count,
                    "unresolved_periods": unresolved_count, "processing_status": status,
                    "processing_status_label": PROCESSING_STATUS_LABELS[status],
                    "related_version": related_version,
                    "created_at_utc": leave["created_at_utc"],
                    "created_by": audit.get("operator_name_snapshot") or "—",
                    "course_details": course_details,
                })

            leave_rows: dict[str, dict[str, Any]] = {}
            for leave in leaves:
                row = leave_rows.setdefault(leave["teacher_id"], {
                    "teacher_id": leave["teacher_id"], "teacher_name": teachers.get(leave["teacher_id"], leave["teacher_id"]),
                    "personal_count": 0, "official_count": 0, "unclassified_count": 0,
                    "absence_days": 0, "affected_periods": 0, "resolved_periods": 0, "unresolved_periods": 0,
                })
                row[leave["leave_type"] + "_count"] += 1
            for leave in leaves:
                row = leave_rows[leave["teacher_id"]]
                covered = {
                    move["occurrence_id"] for move in active_version_moves
                    if leave["leave_item_id"] in move["leave_ids"]
                    and move["occurrence_id"] in affected[leave["leave_item_id"]]
                    and not _within_period_range(periods, leave, move["to_date"], move["to_period"])
                }
                row["affected_periods"] += len(affected[leave["leave_item_id"]])
                row["resolved_periods"] += len(covered)
            for teacher, row in leave_rows.items():
                row["absence_days"] = len({
                    occurrence.rsplit("@", 1)[1]
                    for leave in leaves
                    if leave["teacher_id"] == teacher
                    for occurrence in affected[leave["leave_item_id"]]
                })
                row["unresolved_periods"] = max(0, row["affected_periods"] - row["resolved_periods"])

            selected_leave_ids = {leave["leave_item_id"] for leave in leaves}
            batch_leave_teachers: dict[str, set[str]] = defaultdict(set)
            for row in connection.execute(
                "SELECT batch_id, teacher_id FROM leave_items WHERE batch_id IN (SELECT batch_id FROM leave_batches WHERE semester_id=?)", (semester_id,)
            ):
                batch_leave_teachers[row["batch_id"]].add(row["teacher_id"])
            collaboration: dict[str, dict[str, Any]] = {}
            active_seen: set[tuple[str, str, str, str, str, str]] = set()
            reverted_seen: set[tuple[str, str, str]] = set()
            for move in active_version_moves:
                for leave_id in move["leave_ids"]:
                    if leave_id not in selected_leave_ids:
                        continue
                    batch_id = leave_batches.get(leave_id)
                    if not batch_id or move["teacher_id"] in batch_leave_teachers[batch_id]:
                        continue
                    row = collaboration.setdefault(move["teacher_id"], {
                        "teacher_id": move["teacher_id"], "teacher_name": teachers.get(move["teacher_id"], move["teacher_id"]),
                        "batch_count": 0, "adjusted_periods": 0, "same_day": 0,
                        "cross_day": 0, "cross_week": 0, "reverted_involvements": 0,
                    })
                    key = (batch_id, move["teacher_id"], move["from_date"], move["from_period"], move["grade_id"], move["subject_id"])
                    if key in active_seen:
                        continue
                    active_seen.add(key)
                    row["adjusted_periods"] += 1
                    if move["from_date"] == move["to_date"]:
                        row["same_day"] += 1
                    elif _week_key(move["from_date"]) == _week_key(move["to_date"]):
                        row["cross_day"] += 1
                    else:
                        row["cross_week"] += 1

            for version in version_rows:
                if version["action_type"] != "revert" or not version["reverted_version_id"]:
                    continue
                reverted = version_by_number.get(version["reverted_version_id"])
                if not reverted:
                    continue
                for move in version_moves[reverted["version_number"]]:
                    for leave_id in _json_list(reverted["leave_request_ids_json"]):
                        batch_id = leave_batches.get(leave_id)
                        if not batch_id or move["teacher_id"] in batch_leave_teachers[batch_id]:
                            continue
                        reverted_seen.add((move["teacher_id"], batch_id, reverted["version_number"]))
            for teacher, batch_id, _version_number in reverted_seen:
                row = collaboration.setdefault(teacher, {
                    "teacher_id": teacher, "teacher_name": teachers.get(teacher, teacher),
                    "batch_count": 0, "adjusted_periods": 0, "same_day": 0,
                    "cross_day": 0, "cross_week": 0, "reverted_involvements": 0,
                })
                row["reverted_involvements"] += 1
            for teacher, row in collaboration.items():
                row["batch_count"] = len({key[0] for key in active_seen if key[1] == teacher})

            leave_table = sorted(leave_rows.values(), key=lambda item: (-item["affected_periods"], item["teacher_name"]))
            collaboration_table = sorted(collaboration.values(), key=lambda item: (-item["adjusted_periods"], item["teacher_name"]))
            overview = {
                "leave_records": len(leaves),
                "personal_count": sum(item["personal_count"] for item in leave_table),
                "official_count": sum(item["official_count"] for item in leave_table),
                "unclassified_count": sum(item["unclassified_count"] for item in leave_table),
                "teacher_count": len(leave_table),
                "affected_periods": sum(item["affected_periods"] for item in leave_table),
                "resolved_periods": sum(item["resolved_periods"] for item in leave_table),
                "unresolved_periods": sum(item["unresolved_periods"] for item in leave_table),
                "collaborator_count": len([item for item in collaboration_table if item["adjusted_periods"]]),
            }
            return {
                "ok": True,
                "filters": {
                    "semester_id": semester_id, "start_date": start_date, "end_date": end_date,
                    "leave_type": leave_type, "reason_code": reason_code, "teacher_id": teacher_id,
                    "processing_status": processing_status, "batch_id": batch_id_filter,
                },
                "semester": dict(semester), "overview": overview,
                "leave_details": leave_details,
                "version_timestamps": version_timestamps,
                "leave_statistics": leave_table, "collaboration_statistics": collaboration_table,
            }
