"""Deterministically restore the public ClassSwap baseline or demo scenario."""

from __future__ import annotations

import argparse
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from server.backup import PortableBackupManager
from server.database import Database
from server.semester_import import SemesterImportService
from server.state_store import StateStore


DATABASE_FILENAME = "classswap_demo.sqlite3"
DEFAULT_DATA_DIR = PROJECT_ROOT / "runtime"
H2_PACKAGE = PROJECT_ROOT / "fixtures" / "classswap-semester-import-demo-2026-H2.zip"


def _database(data_dir: Path) -> Database:
    return Database(Path(data_dir).resolve() / DATABASE_FILENAME, PROJECT_ROOT / "data" / "seed.json")


def _backup_and_clear(database: Database) -> str | None:
    path = database.path
    data_dir = path.parent
    data_dir.mkdir(parents=True, exist_ok=True)
    backup_path = None
    with database.exclusive():
        if path.exists():
            database.initialize()
            stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
            backup_path = data_dir / "demo-reset-backups" / f"before-public-reset-{stamp}.zip"
            PortableBackupManager(path).export_package(backup_path)
        for suffix in ("", "-wal", "-shm"):
            Path(str(path) + suffix).unlink(missing_ok=True)
        for directory in ("imports", "backups"):
            shutil.rmtree(data_dir / directory, ignore_errors=True)
    return str(backup_path) if backup_path else None


def reset_public_baseline(data_dir: Path = DEFAULT_DATA_DIR, database: Database | None = None) -> dict:
    """Restore a blank, synthetic H1 database without operational history."""
    database = database or _database(data_dir)
    backup_path = _backup_and_clear(database)
    database.initialize()
    with database.read() as connection:
        semester_count = connection.execute("SELECT COUNT(*) FROM semesters").fetchone()[0]
        course_count = connection.execute("SELECT COUNT(*) FROM weekly_courses").fetchone()[0]
        if semester_count != 1 or course_count != 168:
            raise RuntimeError("Public baseline is not deterministic.")
        if connection.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            raise RuntimeError("Public baseline integrity check failed.")
        if connection.execute("PRAGMA foreign_key_check").fetchone() is not None:
            raise RuntimeError("Public baseline foreign key check failed.")
    return {"mode": "synthetic-baseline", "database_path": str(database.path), "backup_path": backup_path}


def reset_public_demo(data_dir: Path = DEFAULT_DATA_DIR, database: Database | None = None) -> dict:
    """Restore a repeatable public H2 scenario with leave, draft and version history."""
    database = database or _database(data_dir)
    result = reset_public_baseline(database=database)
    if not H2_PACKAGE.is_file():
        raise FileNotFoundError(f"Missing public H2 fixture: {H2_PACKAGE}")
    imports = SemesterImportService(database, PortableBackupManager(database.path))
    validated = imports.validate_upload(H2_PACKAGE.read_bytes())
    if not validated["ok"]:
        raise RuntimeError(f"Public H2 fixture validation failed: {validated['issues']}")
    imports.commit(validated["import_job_id"], database.data_revision(), True)
    imports.activate("demo-2026-H2", database.data_revision())

    store = StateStore(database)
    snapshot = store.read_snapshot()
    courses = snapshot["model_data"]["courses"]
    first, second, third = courses[0], courses[1], courses[2]
    monday = "2026-09-07"
    wednesday = "2026-09-09"

    def occurrence(course: dict, date: str) -> str:
        return f"{course['id']}@{date}"

    personal = {
        "id": "demo-leave-personal", "teacher": first["teacher"],
        "startDate": monday, "startPeriod": first["period"], "endDate": monday,
        "endPeriod": first["period"], "leaveType": "personal", "reasonCode": "sick",
        "reason": "健康原因", "notes": "完全合成的因私请假示例",
        "affectedOccurrenceIds": [occurrence(first, monday)],
        "createdAt": "2026-08-20T08:00:00Z", "updatedAt": "2026-08-20T08:00:00Z",
    }
    official = {
        "id": "demo-leave-official", "teacher": second["teacher"],
        "startDate": wednesday, "startPeriod": second["period"], "endDate": wednesday,
        "endPeriod": second["period"], "leaveType": "official", "reasonCode": "training",
        "reason": "公开培训", "notes": "完全合成的因公请假示例",
        "affectedOccurrenceIds": [occurrence(second, wednesday)],
        "createdAt": "2026-08-21T08:00:00Z", "updatedAt": "2026-08-21T08:00:00Z",
    }
    pending = {
        "id": "demo-leave-pending", "teacher": third["teacher"],
        "startDate": monday, "startPeriod": third["period"], "endDate": monday,
        "endPeriod": third["period"], "leaveType": "official", "reasonCode": "business_trip",
        "reason": "校际交流", "notes": "保留待处理状态的合成请假",
        "affectedOccurrenceIds": [occurrence(third, monday)],
        "createdAt": "2026-08-22T08:00:00Z", "updatedAt": "2026-08-22T08:00:00Z",
    }
    move = {
        "occurrenceId": occurrence(first, monday), "baseCourseId": first["id"],
        "teacher": first["teacher"], "subject": first["subject"], "grade": first["grade"],
        "fromDate": monday, "fromPeriod": first["period"], "toDate": monday,
        "toPeriod": second["period"],
    }
    partner_move = {
        "occurrenceId": occurrence(second, monday), "baseCourseId": second["id"],
        "teacher": second["teacher"], "subject": second["subject"], "grade": second["grade"],
        "fromDate": monday, "fromPeriod": second["period"], "toDate": monday,
        "toPeriod": first["period"],
    }
    reverted_move = {
        "occurrenceId": occurrence(second, wednesday), "baseCourseId": second["id"],
        "teacher": second["teacher"], "subject": second["subject"], "grade": second["grade"],
        "fromDate": wednesday, "fromPeriod": second["period"], "toDate": "2026-09-10",
        "toPeriod": "第五节",
    }
    state = snapshot["state"]
    state["leaveRequests"] = [personal, official, pending]
    state["drafts"] = [{
        "id": "demo-draft", "leaveRequestIds": [pending["id"]], "moves": [],
        "unresolvedOccurrenceIds": pending["affectedOccurrenceIds"], "scoreSummary": {"covered": 0},
        "reason": "待确认草稿", "notes": "合成草稿", "createdAt": "2026-08-22T08:00:00Z",
        "updatedAt": "2026-08-22T08:00:00Z",
    }]
    state["confirmedPlans"] = [
        {"id": "demo-confirmed", "versionNumber": "V1", "leaveRequestIds": [personal["id"]], "moves": [move, partner_move], "unresolvedOccurrenceIds": [], "reverted": False},
        {"id": "demo-reverted", "versionNumber": "V2", "leaveRequestIds": [official["id"]], "moves": [reverted_move], "unresolvedOccurrenceIds": [], "reverted": True},
    ]
    state["versions"] = [
        {"versionNumber": "V1", "timestamp": "2026-08-23T08:00:00Z", "actionType": "confirm", "sourceDraftId": "demo-confirmed", "leaveRequests": [personal["id"]], "moves": [move, partner_move], "reason": "合成确认", "notes": "", "stateSnapshot": {"activeMoves": [move, partner_move]}},
        {"versionNumber": "V2", "timestamp": "2026-08-24T08:00:00Z", "actionType": "confirm", "sourceDraftId": "demo-reverted", "leaveRequests": [official["id"]], "moves": [reverted_move], "reason": "合成确认", "notes": "", "stateSnapshot": {"activeMoves": [move, partner_move, reverted_move]}},
        {"versionNumber": "V3", "timestamp": "2026-08-25T08:00:00Z", "actionType": "revert", "sourceDraftId": None, "revertedVersion": "V2", "leaveRequests": [], "moves": [], "reason": "合成撤销", "notes": "", "stateSnapshot": {"activeMoves": [move, partner_move]}},
    ]
    store.write_state(snapshot["data_revision"], state, [{"valid": True, "leaveRequest": pending, "affected": []}], [], allow_history_rewrite=True)
    return {**result, "mode": "synthetic-demo", "semester_id": "demo-2026-H2"}


def main() -> int:
    parser = argparse.ArgumentParser(description="Restore ClassSwap synthetic public demo data")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR)
    parser.add_argument("--demo", action="store_true", help="restore the full synthetic scenario")
    args = parser.parse_args()
    print(reset_public_demo(args.data_dir) if args.demo else reset_public_baseline(args.data_dir))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
