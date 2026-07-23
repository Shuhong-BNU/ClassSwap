"""Versioned CSV semester templates and shared validation."""

from __future__ import annotations

import csv
import io
import json
import re
import zipfile
from dataclasses import dataclass
from datetime import date, datetime, timezone
from hashlib import sha256
from pathlib import PurePosixPath


TEMPLATE_TYPE = "classswap-semester-import"
TEMPLATE_VERSION = "1"
MAX_TEMPLATE_BYTES = 16 * 1024 * 1024
WEEKDAYS = ("星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日")
PACKAGE_MODES = {"blank", "current_semester_reference"}


@dataclass(frozen=True)
class CsvSpec:
    filename: str
    columns: tuple[str, ...]
    required: tuple[str, ...]
    key: tuple[str, ...]
    optional_file: bool = False


SPECS = (
    CsvSpec("semesters.csv", ("semester_id", "semester_name", "start_date", "end_date", "notes"), ("semester_id", "semester_name", "start_date", "end_date"), ("semester_id",)),
    CsvSpec("teachers.csv", ("teacher_id", "teacher_name", "status", "notes"), ("teacher_id", "teacher_name", "status"), ("teacher_id",)),
    CsvSpec("subjects.csv", ("subject_id", "subject_name", "status", "notes"), ("subject_id", "subject_name", "status"), ("subject_id",)),
    CsvSpec("grades.csv", ("grade_id", "grade_name", "sort_order", "status", "notes"), ("grade_id", "grade_name", "sort_order", "status"), ("grade_id",)),
    CsvSpec("teacher_capabilities.csv", ("semester_id", "teacher_id", "subject_id", "grade_id", "enabled", "notes"), ("semester_id", "teacher_id", "subject_id", "grade_id", "enabled"), ("semester_id", "teacher_id", "subject_id", "grade_id")),
    CsvSpec("weekly_schedule.csv", ("semester_id", "course_id", "weekday", "period_id", "grade_id", "teacher_id", "subject_id", "status", "notes"), ("semester_id", "course_id", "weekday", "period_id", "grade_id", "teacher_id", "subject_id", "status"), ("semester_id", "course_id")),
    CsvSpec("periods.csv", ("semester_id", "period_id", "period_name", "start_time", "end_time", "continuous_group", "sort_order", "enabled"), ("semester_id", "period_id", "period_name", "start_time", "end_time", "continuous_group", "sort_order", "enabled"), ("semester_id", "period_id")),
    CsvSpec("school_calendar.csv", ("semester_id", "date", "day_type", "weekday_override", "description", "notes"), ("semester_id", "date", "day_type"), ("semester_id", "date")),
    CsvSpec("blocked_slots.csv", ("semester_id", "weekday", "period_id", "grade_id", "reason", "enabled"), ("semester_id", "weekday", "period_id", "grade_id", "reason", "enabled"), ("semester_id", "weekday", "period_id", "grade_id")),
    CsvSpec("leave_requests.csv", ("semester_id", "leave_id", "teacher_id", "start_date", "start_period_id", "end_date", "end_period_id", "reason", "notes"), ("semester_id", "leave_id", "teacher_id", "start_date", "start_period_id", "end_date", "end_period_id"), ("semester_id", "leave_id"), True),
)
SPEC_BY_FILE = {spec.filename: spec for spec in SPECS}


EXAMPLE_ROWS = {
    "semesters.csv": [["demo-2026-H2", "ClassSwap 2026 下半年示例", "2026-09-01", "2027-01-31", "示例学期"]],
    "teachers.csv": [["teacher-01", "教师01", "active", ""]],
    "subjects.csv": [["S001", "数学", "active", ""]],
    "grades.csv": [["G01", "一年级", "1", "active", ""]],
    "teacher_capabilities.csv": [["demo-2026-H2", "teacher-01", "S001", "G01", "1", ""]],
    "weekly_schedule.csv": [["demo-2026-H2", "C001", "星期一", "P1", "G01", "teacher-01", "S001", "active", ""]],
    "periods.csv": [["demo-2026-H2", "P1", "第一节", "08:20", "09:00", "morning", "1", "1"]],
    "school_calendar.csv": [["demo-2026-H2", "2026-10-01", "holiday", "", "国庆节", ""]],
    "blocked_slots.csv": [["demo-2026-H2", "星期五", "P1", "ALL", "固定禁用时段", "1"]],
    "leave_requests.csv": [],
}


def _manifest(metadata: dict | None = None) -> dict:
    manifest = {
        "template_type": TEMPLATE_TYPE,
        "template_version": TEMPLATE_VERSION,
        "encoding": "UTF-8",
        "files": [
            {
                "filename": spec.filename,
                "required": not spec.optional_file,
                "columns": list(spec.columns),
            }
            for spec in SPECS
        ],
    }
    if metadata:
        manifest.update(metadata)
    return manifest


def build_template_zip(rows_by_file: dict[str, list[list[str]]] | None = None) -> bytes:
    return _build_template_zip(EXAMPLE_ROWS if rows_by_file is None else rows_by_file)


def build_blank_template_zip() -> bytes:
    """Build a header-only package for creating a new semester from scratch."""
    return _build_template_zip(
        {spec.filename: [] for spec in SPECS},
        {
            "package_mode": "blank",
            "contains_base_schedule_only": True,
            "contains_operational_history": False,
        },
    )


def build_current_semester_reference_zip(database) -> tuple[bytes, str]:
    """Export only the active semester's reusable reference data from SQLite."""
    with database.read() as connection:
        semester = connection.execute(
            """
            SELECT semester_id, semester_name, start_date, end_date, notes
            FROM semesters WHERE is_active=1
            """
        ).fetchone()
        if semester is None:
            raise ValueError("当前没有活动学期，无法下载当前学期数据模板。")
        semester_id = semester["semester_id"]
        rows = {
            "semesters.csv": [[
                semester_id, semester["semester_name"], semester["start_date"],
                semester["end_date"], semester["notes"],
            ]],
            "teachers.csv": [
                [row["teacher_id"], row["teacher_name"], row["status"], row["notes"]]
                for row in connection.execute(
                    "SELECT teacher_id, teacher_name, status, notes FROM teachers ORDER BY display_order, rowid"
                )
            ],
            "subjects.csv": [
                [row["subject_id"], row["subject_name"], row["status"], row["notes"]]
                for row in connection.execute(
                    "SELECT subject_id, subject_name, status, notes FROM subjects ORDER BY rowid"
                )
            ],
            "grades.csv": [
                [row["grade_id"], row["grade_name"], str(row["sort_order"]), row["status"], row["notes"]]
                for row in connection.execute(
                    "SELECT grade_id, grade_name, sort_order, status, notes FROM grades ORDER BY sort_order, rowid"
                )
            ],
            "weekly_schedule.csv": [
                [semester_id, row["course_id"], row["weekday"], row["period"], row["grade_id"], row["teacher_id"], row["subject_id"], row["status"], row["notes"]]
                for row in connection.execute(
                    "SELECT course_id, weekday, period, grade_id, teacher_id, subject_id, status, notes FROM weekly_courses WHERE semester_id=? ORDER BY rowid",
                    (semester_id,),
                )
            ],
            "periods.csv": [
                [semester_id, row["period"], row["period_name"], row["start_time"], row["end_time"], row["continuous_group"], str(row["sort_order"]), str(row["enabled"])]
                for row in connection.execute(
                    "SELECT period, period_name, start_time, end_time, continuous_group, sort_order, enabled FROM periods WHERE semester_id=? ORDER BY sort_order, rowid",
                    (semester_id,),
                )
            ],
            "school_calendar.csv": [
                [semester_id, row["date"], row["day_type"], row["weekday_override"] or "", row["description"], row["notes"]]
                for row in connection.execute(
                    "SELECT date, day_type, weekday_override, description, notes FROM calendar_exceptions WHERE semester_id=? ORDER BY date",
                    (semester_id,),
                )
            ],
            "blocked_slots.csv": [
                [semester_id, row["weekday"], row["period"], row["grade_id"], row["reason"], str(row["enabled"])]
                for row in connection.execute(
                    "SELECT weekday, period, grade_id, reason, enabled FROM blocked_slots WHERE semester_id=? ORDER BY weekday, period, grade_id",
                    (semester_id,),
                )
            ],
            "leave_requests.csv": [],
        }
        rows["teacher_capabilities.csv"] = _effective_capability_rows(connection, semester_id)
    generated_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    return (
        _build_template_zip(
            rows,
            {
                "package_mode": "current_semester_reference",
                "source_semester_id": semester_id,
                "generated_at_utc": generated_at,
                "contains_base_schedule_only": True,
                "contains_operational_history": False,
            },
        ),
        semester_id,
    )


def _effective_capability_rows(connection, semester_id: str) -> list[list[str]]:
    """Match the runtime's independent subject/grade capability sets."""
    capabilities: dict[str, dict[str, object]] = {}
    for row in connection.execute(
        """
        SELECT teacher_id, subject_id, grade_id, notes
        FROM teacher_capabilities
        WHERE semester_id=? AND enabled=1
        """,
        (semester_id,),
    ):
        record = capabilities.setdefault(row["teacher_id"], {"subjects": set(), "grades": set(), "notes": {}})
        record["subjects"].add(row["subject_id"])
        record["grades"].add(row["grade_id"])
        record["notes"][(row["subject_id"], row["grade_id"])] = row["notes"]
    for table, field in (("teacher_subject_overrides", "subject_id"), ("teacher_grade_overrides", "grade_id")):
        for row in connection.execute(
            f"SELECT teacher_id, {field} FROM {table} WHERE semester_id=? AND enabled=1",
            (semester_id,),
        ):
            record = capabilities.setdefault(row["teacher_id"], {"subjects": set(), "grades": set(), "notes": {}})
            record["subjects" if field == "subject_id" else "grades"].add(row[field])
    rows: list[list[str]] = []
    for teacher_id, record in sorted(capabilities.items()):
        subjects = sorted(record["subjects"])
        grades = sorted(record["grades"])
        notes = record["notes"]
        for subject_id in subjects:
            for grade_id in grades:
                rows.append([semester_id, teacher_id, subject_id, grade_id, "1", notes.get((subject_id, grade_id), "")])
    return rows


def _build_template_zip(rows_by_file: dict[str, list[list[str]]], metadata: dict | None = None) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "template_manifest.json",
            json.dumps(_manifest(metadata), ensure_ascii=False, indent=2).encode("utf-8"),
        )
        for spec in SPECS:
            text = io.StringIO(newline="")
            writer = csv.writer(text, lineterminator="\n")
            writer.writerow(spec.columns)
            writer.writerows(rows_by_file.get(spec.filename, []))
            archive.writestr(spec.filename, text.getvalue().encode("utf-8-sig"))
    return output.getvalue()


def build_template_zip_from_text_files(files: dict[str, str]) -> bytes:
    if not isinstance(files, dict) or not files:
        raise ValueError("至少选择一个 CSV 文件。")
    allowed = set(SPEC_BY_FILE) | {"template_manifest.json"}
    if any(name not in allowed or not isinstance(content, str) for name, content in files.items()):
        raise ValueError("逐文件上传只接受标准 CSV 和模板清单。")
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        if "template_manifest.json" not in files:
            archive.writestr("template_manifest.json", json.dumps(_manifest(), ensure_ascii=False, indent=2).encode("utf-8"))
        for name, content in files.items():
            archive.writestr(name, content.encode("utf-8"))
    return output.getvalue()


def _issue(
    issues: list[dict],
    *,
    filename: str,
    code: str,
    message: str,
    row: int | None = None,
    field: str | None = None,
    value: str | None = None,
    suggestion: str = "请按标准模板修正后重新校验。",
    level: str = "error",
) -> None:
    issues.append(
        {
            "file": filename,
            "row": row,
            "field": field,
            "error_code": code,
            "message": message,
            "value": value,
            "suggestion": suggestion,
            "level": level,
        }
    )


def _valid_member(name: str) -> bool:
    path = PurePosixPath(name)
    return bool(name) and not path.is_absolute() and len(path.parts) == 1 and name not in {".", ".."}


def _parse_date(value: str) -> date | None:
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _parse_time(value: str) -> datetime | None:
    if not re.fullmatch(r"\d{2}:\d{2}", value):
        return None
    try:
        return datetime.strptime(value, "%H:%M")
    except ValueError:
        return None


def _integer(value: str, minimum: int = 0) -> bool:
    try:
        return int(value) >= minimum
    except ValueError:
        return False


def validate_template_zip(source: bytes, *, include_rows: bool = False) -> dict:
    issues: list[dict] = []
    rows: dict[str, list[dict[str, str]]] = {}
    file_summary: list[dict] = []
    if not source or len(source) > MAX_TEMPLATE_BYTES:
        _issue(issues, filename="template.zip", code="invalid_package_size", message="模板包为空或超过大小限制。")
        return _result(issues, rows, file_summary, source, include_rows)
    try:
        archive = zipfile.ZipFile(io.BytesIO(source))
    except (zipfile.BadZipFile, OSError):
        _issue(issues, filename="template.zip", code="invalid_zip", message="上传内容不是有效的 ZIP 模板包。")
        return _result(issues, rows, file_summary, source, include_rows)

    with archive:
        names = [entry.filename for entry in archive.infolist()]
        if len(names) != len(set(names)):
            _issue(issues, filename="template.zip", code="duplicate_zip_entry", message="ZIP 中存在重名文件。")
        for name in names:
            if not _valid_member(name):
                _issue(issues, filename=name, code="unsafe_zip_path", message="ZIP 只允许根目录中的标准模板文件。")
        if issues:
            return _result(issues, rows, file_summary, source, include_rows)
        try:
            manifest = json.loads(archive.read("template_manifest.json").decode("utf-8-sig"))
        except KeyError:
            _issue(issues, filename="template_manifest.json", code="missing_manifest", message="模板包缺少版本清单。")
            return _result(issues, rows, file_summary, source, include_rows)
        except (UnicodeDecodeError, json.JSONDecodeError):
            _issue(issues, filename="template_manifest.json", code="invalid_manifest", message="模板清单不是有效的 UTF-8 JSON。")
            return _result(issues, rows, file_summary, source, include_rows)
        if not isinstance(manifest, dict) or manifest.get("template_type") != TEMPLATE_TYPE:
            _issue(issues, filename="template_manifest.json", code="invalid_template_type", message="模板类型不受支持。")
        if isinstance(manifest, dict) and manifest.get("template_version") != TEMPLATE_VERSION:
            _issue(issues, filename="template_manifest.json", code="unsupported_template_version", message="模板版本不受支持。", field="template_version", value=str(manifest.get("template_version", "")), suggestion=f"请使用版本 {TEMPLATE_VERSION} 的标准模板。")
        if isinstance(manifest, dict):
            _validate_manifest_metadata(manifest, issues)

        for spec in SPECS:
            if spec.filename not in names:
                if not spec.optional_file:
                    _issue(issues, filename=spec.filename, code="missing_file", message="模板包缺少必需文件。")
                else:
                    _issue(issues, filename=spec.filename, code="optional_file_missing", message="模板包未包含可选文件。", suggestion="如无批量请假可忽略此警告。", level="warning")
                continue
            try:
                decoded = archive.read(spec.filename).decode("utf-8-sig")
            except UnicodeDecodeError:
                _issue(issues, filename=spec.filename, code="invalid_encoding", message="CSV 必须使用 UTF-8 编码。")
                continue
            try:
                reader = csv.DictReader(io.StringIO(decoded, newline=""))
                headers = tuple(reader.fieldnames or ())
                missing = [column for column in spec.columns if column not in headers]
                for column in missing:
                    _issue(issues, filename=spec.filename, code="missing_column", message="CSV 缺少必需列。", field=column, suggestion=f"请增加列 {column}。")
                if missing:
                    continue
                parsed: list[dict[str, str]] = []
                seen: dict[tuple[str, ...], int] = {}
                for line_number, raw in enumerate(reader, start=2):
                    row = {column: (raw.get(column) or "").strip() for column in spec.columns}
                    if not any(row.values()):
                        continue
                    parsed.append(row)
                    for field in spec.required:
                        if not row[field]:
                            _issue(issues, filename=spec.filename, row=line_number, field=field, code="required_value_missing", message="必填字段不能为空。", value=row[field])
                    key = tuple(row[field] for field in spec.key)
                    if all(key):
                        if key in seen:
                            _issue(issues, filename=spec.filename, row=line_number, field=",".join(spec.key), code="duplicate_key", message=f"记录与第 {seen[key]} 行重复。", value=" | ".join(key), suggestion="请删除重复记录或使用唯一标识。")
                        else:
                            seen[key] = line_number
                rows[spec.filename] = parsed
                file_summary.append({"filename": spec.filename, "row_count": len(parsed), "sha256": sha256(archive.read(spec.filename)).hexdigest()})
            except csv.Error as error:
                _issue(issues, filename=spec.filename, code="invalid_csv", message=f"CSV 格式错误：{error}")

    _validate_values(rows, issues)
    return _result(issues, rows, file_summary, source, include_rows)


def _validate_manifest_metadata(manifest: dict, issues: list[dict]) -> None:
    mode = manifest.get("package_mode")
    if mode is None:
        return
    if mode not in PACKAGE_MODES:
        _issue(issues, filename="template_manifest.json", code="invalid_package_mode", message="模板包模式不受支持。", field="package_mode", value=str(mode))
        return
    if type(manifest.get("contains_base_schedule_only")) is not bool:
        _issue(issues, filename="template_manifest.json", code="invalid_manifest_metadata", message="contains_base_schedule_only 必须是布尔值。", field="contains_base_schedule_only")
    if type(manifest.get("contains_operational_history")) is not bool:
        _issue(issues, filename="template_manifest.json", code="invalid_manifest_metadata", message="contains_operational_history 必须是布尔值。", field="contains_operational_history")
    generated_at = manifest.get("generated_at_utc")
    if generated_at is not None and not isinstance(generated_at, str):
        _issue(issues, filename="template_manifest.json", code="invalid_manifest_metadata", message="generated_at_utc 必须是字符串。", field="generated_at_utc")
    source_semester_id = manifest.get("source_semester_id")
    if mode == "current_semester_reference":
        if not isinstance(source_semester_id, str) or not source_semester_id:
            _issue(issues, filename="template_manifest.json", code="invalid_manifest_metadata", message="当前学期数据模板必须标明来源学期。", field="source_semester_id")
        if not isinstance(generated_at, str) or not generated_at:
            _issue(issues, filename="template_manifest.json", code="invalid_manifest_metadata", message="当前学期数据模板必须标明生成时间。", field="generated_at_utc")
    elif source_semester_id is not None and not isinstance(source_semester_id, str):
        _issue(issues, filename="template_manifest.json", code="invalid_manifest_metadata", message="source_semester_id 必须是字符串或 null。", field="source_semester_id")


def _validate_values(rows: dict[str, list[dict[str, str]]], issues: list[dict]) -> None:
    semesters = {row["semester_id"]: row for row in rows.get("semesters.csv", []) if row["semester_id"]}
    teachers = {row["teacher_id"] for row in rows.get("teachers.csv", []) if row["teacher_id"]}
    subjects = {row["subject_id"] for row in rows.get("subjects.csv", []) if row["subject_id"]}
    grades = {row["grade_id"] for row in rows.get("grades.csv", []) if row["grade_id"]}
    periods = {(row["semester_id"], row["period_id"]): row for row in rows.get("periods.csv", []) if row["semester_id"] and row["period_id"]}

    for index, row in enumerate(rows.get("semesters.csv", []), start=2):
        start = _parse_date(row["start_date"])
        end = _parse_date(row["end_date"])
        if not start:
            _issue(issues, filename="semesters.csv", row=index, field="start_date", code="invalid_date", message="日期必须使用 YYYY-MM-DD。", value=row["start_date"])
        if not end:
            _issue(issues, filename="semesters.csv", row=index, field="end_date", code="invalid_date", message="日期必须使用 YYYY-MM-DD。", value=row["end_date"])
        if start and end and start > end:
            _issue(issues, filename="semesters.csv", row=index, field="end_date", code="invalid_date_range", message="学期结束日期不能早于开始日期。", value=row["end_date"])

    for filename, id_field in (("teachers.csv", "status"), ("subjects.csv", "status"), ("grades.csv", "status"), ("weekly_schedule.csv", "status")):
        for index, row in enumerate(rows.get(filename, []), start=2):
            if row[id_field] not in {"active", "inactive"}:
                _issue(issues, filename=filename, row=index, field=id_field, code="invalid_status", message="状态只能是 active 或 inactive。", value=row[id_field])
    for index, row in enumerate(rows.get("grades.csv", []), start=2):
        if not _integer(row["sort_order"], 1):
            _issue(issues, filename="grades.csv", row=index, field="sort_order", code="invalid_integer", message="排序必须是大于等于 1 的整数。", value=row["sort_order"])

    period_ranges: dict[str, list[tuple[datetime, datetime, int]]] = {}
    for index, row in enumerate(rows.get("periods.csv", []), start=2):
        _reference(issues, "periods.csv", index, "semester_id", row["semester_id"], semesters, "学期")
        start = _parse_time(row["start_time"])
        end = _parse_time(row["end_time"])
        if not start:
            _issue(issues, filename="periods.csv", row=index, field="start_time", code="invalid_time", message="时间必须使用 HH:MM 的 24 小时格式。", value=row["start_time"])
        if not end:
            _issue(issues, filename="periods.csv", row=index, field="end_time", code="invalid_time", message="时间必须使用 HH:MM 的 24 小时格式。", value=row["end_time"])
        if start and end:
            if start >= end:
                _issue(issues, filename="periods.csv", row=index, field="end_time", code="invalid_time_range", message="节次结束时间必须晚于开始时间。", value=row["end_time"])
            else:
                period_ranges.setdefault(row["semester_id"], []).append((start, end, index))
        if not _integer(row["sort_order"], 1):
            _issue(issues, filename="periods.csv", row=index, field="sort_order", code="invalid_integer", message="排序必须是大于等于 1 的整数。", value=row["sort_order"])
        _boolean(issues, "periods.csv", index, "enabled", row["enabled"])
    for ranges in period_ranges.values():
        ranges.sort()
        for previous, current in zip(ranges, ranges[1:]):
            if current[0] < previous[1]:
                _issue(issues, filename="periods.csv", row=current[2], field="start_time", code="period_time_conflict", message=f"节次时间与第 {previous[2]} 行重叠。", value=current[0].strftime("%H:%M"))

    for filename in ("teacher_capabilities.csv", "weekly_schedule.csv", "school_calendar.csv", "blocked_slots.csv", "leave_requests.csv"):
        for index, row in enumerate(rows.get(filename, []), start=2):
            _reference(issues, filename, index, "semester_id", row["semester_id"], semesters, "学期")

    for index, row in enumerate(rows.get("teacher_capabilities.csv", []), start=2):
        _reference(issues, "teacher_capabilities.csv", index, "teacher_id", row["teacher_id"], teachers, "教师")
        _reference(issues, "teacher_capabilities.csv", index, "subject_id", row["subject_id"], subjects, "学科")
        _reference(issues, "teacher_capabilities.csv", index, "grade_id", row["grade_id"], grades, "年级")
        _boolean(issues, "teacher_capabilities.csv", index, "enabled", row["enabled"])

    teacher_slots: dict[tuple[str, str, str, str], int] = {}
    grade_slots: dict[tuple[str, str, str, str], int] = {}
    meeting_periods = {
        (row["semester_id"], row["period_id"])
        for row in rows.get("periods.csv", [])
        if row["period_id"] == "第五节" or row["period_name"] == "第五节" or row["sort_order"] == "5"
    }
    capabilities = {
        (row["semester_id"], row["teacher_id"], row["subject_id"], row["grade_id"])
        for row in rows.get("teacher_capabilities.csv", [])
        if row["enabled"] == "1"
    }
    for index, row in enumerate(rows.get("weekly_schedule.csv", []), start=2):
        _weekday(issues, "weekly_schedule.csv", index, row["weekday"])
        _reference(issues, "weekly_schedule.csv", index, "period_id", (row["semester_id"], row["period_id"]), periods, "节次")
        _reference(issues, "weekly_schedule.csv", index, "teacher_id", row["teacher_id"], teachers, "教师")
        _reference(issues, "weekly_schedule.csv", index, "subject_id", row["subject_id"], subjects, "学科")
        _reference(issues, "weekly_schedule.csv", index, "grade_id", row["grade_id"], grades, "年级")
        if row["status"] == "active":
            if row["weekday"] == "星期五" and (row["semester_id"], row["period_id"]) in meeting_periods:
                _issue(issues, filename="weekly_schedule.csv", row=index, field="weekday,period_id", code="friday_meeting_conflict", message="星期五第五节固定为班会，不能安排普通课程。", value="星期五 | 第五节")
            capability = (row["semester_id"], row["teacher_id"], row["subject_id"], row["grade_id"])
            if capability not in capabilities:
                _issue(issues, filename="weekly_schedule.csv", row=index, field="teacher_id,subject_id,grade_id", code="capability_mismatch", message="教师能力表未授权该教师教授此学科和年级。", value=" | ".join(capability[1:]))
            _slot_conflict(issues, "weekly_schedule.csv", index, teacher_slots, (row["semester_id"], row["weekday"], row["period_id"], row["teacher_id"]), "teacher_slot_conflict", "同一教师同一时段存在多节课。")
            _slot_conflict(issues, "weekly_schedule.csv", index, grade_slots, (row["semester_id"], row["weekday"], row["period_id"], row["grade_id"]), "grade_slot_conflict", "同一年级同一时段存在多节课。")

    allowed_day_types = {"normal", "holiday", "makeup_workday", "no_class", "exam", "school_event"}
    for index, row in enumerate(rows.get("school_calendar.csv", []), start=2):
        value = _parse_date(row["date"])
        if not value:
            _issue(issues, filename="school_calendar.csv", row=index, field="date", code="invalid_date", message="日期必须使用 YYYY-MM-DD。", value=row["date"])
        semester = semesters.get(row["semester_id"])
        if value and semester:
            start, end = _parse_date(semester["start_date"]), _parse_date(semester["end_date"])
            if start and end and not start <= value <= end:
                _issue(issues, filename="school_calendar.csv", row=index, field="date", code="date_outside_semester", message="校历日期不在学期范围内。", value=row["date"])
        if row["day_type"] not in allowed_day_types:
            _issue(issues, filename="school_calendar.csv", row=index, field="day_type", code="invalid_day_type", message="校历日期类型不受支持。", value=row["day_type"])
        if row["weekday_override"]:
            _weekday(issues, "school_calendar.csv", index, row["weekday_override"], "weekday_override")
        if row["day_type"] == "makeup_workday" and not row["weekday_override"]:
            _issue(issues, filename="school_calendar.csv", row=index, field="weekday_override", code="calendar_override_required", message="补班日必须指定采用哪一天的周课表。", value="")

    for index, row in enumerate(rows.get("blocked_slots.csv", []), start=2):
        _weekday(issues, "blocked_slots.csv", index, row["weekday"])
        _reference(issues, "blocked_slots.csv", index, "period_id", (row["semester_id"], row["period_id"]), periods, "节次")
        if row["grade_id"] != "ALL":
            _reference(issues, "blocked_slots.csv", index, "grade_id", row["grade_id"], grades, "年级")
        _boolean(issues, "blocked_slots.csv", index, "enabled", row["enabled"])

    enabled_blocks = {
        (row["semester_id"], row["weekday"], row["period_id"], row["grade_id"])
        for row in rows.get("blocked_slots.csv", [])
        if row["enabled"] == "1"
    }
    for index, row in enumerate(rows.get("weekly_schedule.csv", []), start=2):
        if row["status"] != "active":
            continue
        period = periods.get((row["semester_id"], row["period_id"]))
        if period and period["enabled"] != "1":
            _issue(issues, filename="weekly_schedule.csv", row=index, field="period_id", code="disabled_period_course", message="普通课程不能安排在停用节次。", value=row["period_id"])
        exact = (row["semester_id"], row["weekday"], row["period_id"], row["grade_id"])
        all_grades = (row["semester_id"], row["weekday"], row["period_id"], "ALL")
        if exact in enabled_blocks or all_grades in enabled_blocks:
            _issue(issues, filename="weekly_schedule.csv", row=index, field="weekday,period_id", code="blocked_course_conflict", message="普通课程与启用的禁用时段冲突。", value=row["weekday"] + " | " + row["period_id"])

    leave_ranges: dict[tuple[str, ...], int] = {}
    for index, row in enumerate(rows.get("leave_requests.csv", []), start=2):
        _reference(issues, "leave_requests.csv", index, "teacher_id", row["teacher_id"], teachers, "教师")
        _reference(issues, "leave_requests.csv", index, "start_period_id", (row["semester_id"], row["start_period_id"]), periods, "节次")
        _reference(issues, "leave_requests.csv", index, "end_period_id", (row["semester_id"], row["end_period_id"]), periods, "节次")
        start, end = _parse_date(row["start_date"]), _parse_date(row["end_date"])
        if not start:
            _issue(issues, filename="leave_requests.csv", row=index, field="start_date", code="invalid_date", message="日期必须使用 YYYY-MM-DD。", value=row["start_date"])
        if not end:
            _issue(issues, filename="leave_requests.csv", row=index, field="end_date", code="invalid_date", message="日期必须使用 YYYY-MM-DD。", value=row["end_date"])
        if start and end and start > end:
            _issue(issues, filename="leave_requests.csv", row=index, field="end_date", code="invalid_date_range", message="请假结束日期不能早于开始日期。", value=row["end_date"])
        semester = semesters.get(row["semester_id"])
        if semester and start and end:
            term_start, term_end = _parse_date(semester["start_date"]), _parse_date(semester["end_date"])
            if term_start and term_end and (start < term_start or end > term_end):
                _issue(issues, filename="leave_requests.csv", row=index, field="start_date,end_date", code="date_outside_semester", message="请假日期不在学期范围内。", value=row["start_date"] + " | " + row["end_date"])
        start_period = periods.get((row["semester_id"], row["start_period_id"]))
        end_period = periods.get((row["semester_id"], row["end_period_id"]))
        if start and end and start == end and start_period and end_period and int(start_period["sort_order"]) > int(end_period["sort_order"]):
            _issue(issues, filename="leave_requests.csv", row=index, field="end_period_id", code="invalid_period_range", message="同日请假结束节次不能早于开始节次。", value=row["end_period_id"])
        range_key = (row["semester_id"], row["teacher_id"], row["start_date"], row["start_period_id"], row["end_date"], row["end_period_id"])
        if all(range_key):
            if range_key in leave_ranges:
                _issue(issues, filename="leave_requests.csv", row=index, field="teacher_id,start_date,start_period_id,end_date,end_period_id", code="duplicate_leave_range", message=f"请假时段与第 {leave_ranges[range_key]} 行重复。", value=" | ".join(range_key[1:]))
            else:
                leave_ranges[range_key] = index


def _reference(issues: list[dict], filename: str, row: int, field: str, value, allowed, label: str) -> None:
    if value and value not in allowed:
        shown = " | ".join(value) if isinstance(value, tuple) else str(value)
        _issue(issues, filename=filename, row=row, field=field, code="unknown_reference", message=f"引用的{label}不存在。", value=shown, suggestion=f"请先在对应主数据文件中定义该{label}。")


def _boolean(issues: list[dict], filename: str, row: int, field: str, value: str) -> None:
    if value not in {"0", "1"}:
        _issue(issues, filename=filename, row=row, field=field, code="invalid_boolean", message="布尔字段只能填写 0 或 1。", value=value)


def _weekday(issues: list[dict], filename: str, row: int, value: str, field: str = "weekday") -> None:
    if value not in WEEKDAYS:
        _issue(issues, filename=filename, row=row, field=field, code="invalid_weekday", message="星期字段不受支持。", value=value)


def _slot_conflict(issues: list[dict], filename: str, row: int, seen: dict, key: tuple, code: str, message: str) -> None:
    if all(key):
        if key in seen:
            _issue(issues, filename=filename, row=row, field="weekday,period_id", code=code, message=f"{message} 与第 {seen[key]} 行冲突。", value=" | ".join(key))
        else:
            seen[key] = row


def _result(issues: list[dict], rows: dict, files: list[dict], source: bytes, include_rows: bool) -> dict:
    errors = [issue for issue in issues if issue["level"] == "error"]
    warnings = [issue for issue in issues if issue["level"] == "warning"]
    result = {
        "ok": not errors,
        "template_version": TEMPLATE_VERSION,
        "package_sha256": sha256(source).hexdigest(),
        "files": files,
        "summary": {"files": len(files), "rows": sum(item["row_count"] for item in files), "errors": len(errors), "warnings": len(warnings)},
        "issues": issues,
    }
    if include_rows:
        result["rows"] = rows
    return result
