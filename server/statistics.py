"""Public-demo read models derived from current SQLite scheduling facts."""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date, timedelta
from typing import Any

from .database import Database
from .state_store import StateStore


TYPE_LABELS = {"personal": "因私请假", "official": "因公请假", "unclassified": "未分类"}
REASON_LABELS = {
    "sick": "病假", "personal": "事假", "business_trip": "公差",
    "training": "培训", "team_competition": "比赛带队",
    "teaching_research": "教研活动", "other": "其他",
}
STATUS_LABELS = {
    "pending": "待处理", "draft_pending": "草稿待确认",
    "confirmed_partial": "已确认部分解决", "confirmed_complete": "已确认全部解决",
    "reverted_pending": "撤销后待处理",
}


def _dates(start: str, end: str):
    current, final = date.fromisoformat(start), date.fromisoformat(end)
    while current <= final:
        yield current.isoformat()
        current += timedelta(days=1)


class StatisticsService:
    """Read-only ledger and aggregate statistics for the synthetic demo."""

    def __init__(self, database: Database) -> None:
        self.database = database
        self.store = StateStore(database)

    def report(self, filters: dict[str, str]) -> dict[str, Any]:
        snapshot = self.store.read_snapshot()
        model, state = snapshot["model_data"], snapshot["state"]
        term = model["term"]
        start = max(filters.get("start_date") or term["startDate"], term["startDate"])
        end = min(filters.get("end_date") or term["endDate"], term["endDate"])
        if start > end:
            raise ValueError("统计开始日期不能晚于结束日期。")
        teacher_names = {item["id"]: item["name"] for item in model["teachers"]}
        course_by_id = {item["id"]: item for item in model["courses"]}
        versions = {item["versionNumber"]: item for item in state["versions"]}
        active_plans = [item for item in state["confirmedPlans"] if not item.get("reverted")]
        active_moves = {move["occurrenceId"]: move for plan in active_plans for move in plan.get("moves", [])}
        drafts = {leave_id for draft in state["drafts"] for leave_id in draft.get("leaveRequestIds", [])}
        reverted = {item.get("revertedVersion") for item in state["versions"] if item.get("actionType") == "revert"}
        move_version = {}
        for plan in active_plans:
            for move in plan.get("moves", []):
                move_version[move["occurrenceId"]] = plan.get("versionNumber", "")

        rows: list[dict[str, Any]] = []
        for leave in state["leaveRequests"]:
            if leave["endDate"] < start or leave["startDate"] > end:
                continue
            if filters.get("teacher_id") and leave["teacher"] != filters["teacher_id"]:
                continue
            if filters.get("leave_type") and leave.get("leaveType", "unclassified") != filters["leave_type"]:
                continue
            if filters.get("reason_code") and leave.get("reasonCode", "") != filters["reason_code"]:
                continue
            affected = [item for item in leave.get("affectedOccurrenceIds", []) if "@" in item]
            resolved = [item for item in affected if item in active_moves]
            linked_versions = [item for item in state["versions"] if leave["id"] in item.get("leaveRequests", [])]
            if resolved and len(resolved) == len(affected):
                status = "confirmed_complete"
            elif resolved:
                status = "confirmed_partial"
            elif leave["id"] in drafts:
                status = "draft_pending"
            elif any(item.get("versionNumber") in reverted for item in linked_versions):
                status = "reverted_pending"
            else:
                status = "pending"
            if filters.get("processing_status") and status != filters["processing_status"]:
                continue
            details = []
            for occurrence_id in affected:
                course_id, original_date = occurrence_id.rsplit("@", 1)
                course = course_by_id.get(course_id, {})
                move = active_moves.get(occurrence_id)
                version_number = move_version.get(occurrence_id, "")
                version = versions.get(version_number, {})
                details.append({
                    "occurrence_id": occurrence_id, "original_date": original_date,
                    "original_period": course.get("period", ""), "grade": course.get("grade", ""),
                    "subject": course.get("subject", ""), "teacher": teacher_names.get(course.get("teacher"), course.get("teacher", "")),
                    "status_label": "已确认调整" if move else "未调整",
                    "adjusted_date": move.get("toDate", "") if move else "",
                    "adjusted_period": move.get("toPeriod", "") if move else "",
                    "adjusted_teacher": teacher_names.get(move.get("teacher"), move.get("teacher", "")) if move else "",
                    "confirmed_version": version_number,
                    "confirmed_at_utc": version.get("timestamp", ""),
                })
            rows.append({
                "leave_item_id": leave["id"], "teacher_id": leave["teacher"], "teacher_name": teacher_names.get(leave["teacher"], leave["teacher"]),
                "leave_type": leave.get("leaveType", "unclassified"), "leave_type_label": TYPE_LABELS.get(leave.get("leaveType"), "未分类"),
                "reason_code": leave.get("reasonCode", ""), "reason_label": REASON_LABELS.get(leave.get("reasonCode"), leave.get("reason") or "未填写"),
                "start_date": leave["startDate"], "start_period": leave["startPeriod"], "end_date": leave["endDate"], "end_period": leave["endPeriod"],
                "notes": leave.get("notes", ""), "created_at_utc": leave.get("createdAt", ""),
                "processing_status": status, "processing_status_label": STATUS_LABELS[status],
                "affected_periods": len(affected), "resolved_periods": len(resolved), "course_details": details,
            })
        rows.sort(key=lambda item: (item["start_date"], item["teacher_name"], item["leave_item_id"]))
        types = Counter(item["leave_type"] for item in rows)
        teacher_rows = defaultdict(lambda: {"teacher_name": "", "leave_records": 0, "affected_periods": 0, "resolved_periods": 0})
        collaborators = Counter()
        for row in rows:
            aggregate = teacher_rows[row["teacher_id"]]
            aggregate["teacher_name"] = row["teacher_name"]
            aggregate["leave_records"] += 1
            aggregate["affected_periods"] += row["affected_periods"]
            aggregate["resolved_periods"] += row["resolved_periods"]
            for detail in row["course_details"]:
                if detail["adjusted_teacher"] and detail["adjusted_teacher"] != row["teacher_name"]:
                    collaborators[detail["adjusted_teacher"]] += 1
        return {
            "ok": True, "semester": {"semester_id": term["id"], "semester_name": term["name"]},
            "filters": {"start_date": start, "end_date": end},
            "overview": {"leave_records": len(rows), "personal_count": types["personal"], "official_count": types["official"], "affected_periods": sum(item["affected_periods"] for item in rows), "resolved_periods": sum(item["resolved_periods"] for item in rows), "unresolved_periods": sum(item["affected_periods"] - item["resolved_periods"] for item in rows), "collaborator_count": len(collaborators)},
            "leave_details": rows,
            "leave_statistics": [{"teacher_id": key, **value, "unresolved_periods": value["affected_periods"] - value["resolved_periods"]} for key, value in teacher_rows.items()],
            "collaboration_statistics": [{"teacher_name": key, "accepted_periods": value} for key, value in collaborators.items()],
        }
