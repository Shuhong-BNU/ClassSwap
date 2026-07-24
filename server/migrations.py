"""Explicit, transactional SQLite schema migrations."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from typing import Iterable, Sequence


class DatabaseCompatibilityError(RuntimeError):
    """Raised when an existing database cannot be upgraded safely."""


MIGRATION_001 = """
CREATE TABLE schema_meta (
    schema_version INTEGER PRIMARY KEY,
    applied_at_utc TEXT NOT NULL
);
CREATE TABLE app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);
CREATE TABLE operators (
    operator_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);
CREATE TABLE devices (
    device_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);
CREATE TABLE settings (
    setting_key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);
CREATE TABLE semesters (
    semester_id TEXT PRIMARY KEY,
    semester_name TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
    notes TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX one_active_semester ON semesters(is_active) WHERE is_active = 1;
CREATE TABLE teachers (
    teacher_id TEXT PRIMARY KEY,
    teacher_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    notes TEXT NOT NULL DEFAULT '',
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);
CREATE TABLE subjects (
    subject_id TEXT PRIMARY KEY,
    subject_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE grades (
    grade_id TEXT PRIMARY KEY,
    grade_name TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE periods (
    semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    period TEXT NOT NULL,
    period_name TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    continuous_group TEXT NOT NULL,
    sort_order INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    PRIMARY KEY (semester_id, period)
);
CREATE TABLE teacher_capabilities (
    semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    teacher_id TEXT NOT NULL REFERENCES teachers(teacher_id) ON DELETE RESTRICT,
    subject_id TEXT NOT NULL REFERENCES subjects(subject_id) ON DELETE RESTRICT,
    grade_id TEXT NOT NULL REFERENCES grades(grade_id) ON DELETE RESTRICT,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    notes TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (semester_id, teacher_id, subject_id, grade_id)
);
CREATE TABLE teacher_subject_overrides (
    semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    teacher_id TEXT NOT NULL REFERENCES teachers(teacher_id) ON DELETE RESTRICT,
    subject_id TEXT NOT NULL REFERENCES subjects(subject_id) ON DELETE RESTRICT,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    notes TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (semester_id, teacher_id, subject_id)
);
CREATE TABLE teacher_grade_overrides (
    semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    teacher_id TEXT NOT NULL REFERENCES teachers(teacher_id) ON DELETE RESTRICT,
    grade_id TEXT NOT NULL REFERENCES grades(grade_id) ON DELETE RESTRICT,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    notes TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (semester_id, teacher_id, grade_id)
);
CREATE TABLE weekly_courses (
    semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    course_id TEXT NOT NULL,
    weekday TEXT NOT NULL,
    period TEXT NOT NULL,
    grade_id TEXT NOT NULL REFERENCES grades(grade_id) ON DELETE RESTRICT,
    teacher_id TEXT NOT NULL REFERENCES teachers(teacher_id) ON DELETE RESTRICT,
    subject_id TEXT NOT NULL REFERENCES subjects(subject_id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    notes TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (semester_id, course_id),
    FOREIGN KEY (semester_id, period) REFERENCES periods(semester_id, period) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX weekly_teacher_slot ON weekly_courses(semester_id, weekday, period, teacher_id) WHERE status = 'active';
CREATE UNIQUE INDEX weekly_grade_slot ON weekly_courses(semester_id, weekday, period, grade_id) WHERE status = 'active';
CREATE TABLE calendar_exceptions (
    semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    date TEXT NOT NULL,
    day_type TEXT NOT NULL CHECK (day_type IN ('normal', 'holiday', 'makeup_workday', 'no_class', 'exam', 'school_event')),
    weekday_override TEXT,
    description TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (semester_id, date)
);
CREATE TABLE blocked_slots (
    semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    weekday TEXT NOT NULL,
    period TEXT NOT NULL,
    grade_id TEXT NOT NULL DEFAULT 'ALL',
    reason TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    PRIMARY KEY (semester_id, weekday, period, grade_id),
    FOREIGN KEY (semester_id, period) REFERENCES periods(semester_id, period) ON DELETE RESTRICT
);
CREATE TABLE leave_batches (
    batch_id TEXT PRIMARY KEY,
    semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'pending',
    reason TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);
CREATE TABLE leave_items (
    leave_item_id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL REFERENCES leave_batches(batch_id) ON DELETE CASCADE,
    external_leave_id TEXT UNIQUE,
    teacher_id TEXT NOT NULL REFERENCES teachers(teacher_id) ON DELETE RESTRICT,
    start_datetime TEXT NOT NULL,
    end_datetime TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    reason TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at_utc TEXT NOT NULL
);
CREATE TABLE plans (
    plan_id TEXT PRIMARY KEY,
    batch_id TEXT REFERENCES leave_batches(batch_id) ON DELETE SET NULL,
    status TEXT NOT NULL,
    score_summary_json TEXT NOT NULL DEFAULT '{}',
    unresolved_json TEXT NOT NULL DEFAULT '[]',
    reason TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at_utc TEXT NOT NULL,
    updated_at_utc TEXT NOT NULL
);
CREATE TABLE plan_moves (
    plan_id TEXT NOT NULL REFERENCES plans(plan_id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL,
    occurrence_id TEXT NOT NULL,
    base_course_id TEXT,
    teacher_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    grade_id TEXT NOT NULL,
    from_date TEXT NOT NULL,
    from_period TEXT NOT NULL,
    to_date TEXT NOT NULL,
    to_period TEXT NOT NULL,
    PRIMARY KEY (plan_id, sequence)
);
CREATE TABLE schedule_versions (
    version_id TEXT PRIMARY KEY,
    semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    version_number TEXT NOT NULL,
    action_type TEXT NOT NULL CHECK (action_type IN ('initial', 'confirm', 'revert')),
    source_draft_id TEXT,
    reverted_version_id TEXT,
    reason TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    state_snapshot_json TEXT NOT NULL DEFAULT '{}',
    created_at_utc TEXT NOT NULL,
    UNIQUE (semester_id, version_number)
);
CREATE TABLE schedule_version_moves (
    version_id TEXT NOT NULL REFERENCES schedule_versions(version_id) ON DELETE CASCADE,
    sequence INTEGER NOT NULL,
    occurrence_id TEXT NOT NULL,
    base_course_id TEXT,
    teacher_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    grade_id TEXT NOT NULL,
    from_date TEXT NOT NULL,
    from_period TEXT NOT NULL,
    to_date TEXT NOT NULL,
    to_period TEXT NOT NULL,
    PRIMARY KEY (version_id, sequence)
);
CREATE TABLE audit_events (
    event_id TEXT PRIMARY KEY,
    server_time_utc TEXT NOT NULL,
    display_timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    operator_id TEXT,
    operator_name_snapshot TEXT NOT NULL DEFAULT '',
    device_id TEXT,
    device_name_snapshot TEXT NOT NULL DEFAULT '',
    browser_user_agent TEXT NOT NULL DEFAULT '',
    action_type TEXT NOT NULL,
    object_type TEXT NOT NULL,
    object_id TEXT,
    success INTEGER NOT NULL CHECK (success IN (0, 1)),
    previous_revision INTEGER,
    new_revision INTEGER,
    change_summary TEXT NOT NULL DEFAULT '',
    request_id TEXT NOT NULL,
    error_code TEXT,
    metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_events_time ON audit_events(server_time_utc);
CREATE TABLE backups (
    backup_id TEXT PRIMARY KEY,
    filename TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    application_version TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    created_at_utc TEXT NOT NULL
);
CREATE TABLE import_jobs (
    import_job_id TEXT PRIMARY KEY,
    template_version TEXT NOT NULL,
    semester_id TEXT,
    status TEXT NOT NULL,
    warnings_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (warnings_confirmed IN (0, 1)),
    source_summary_json TEXT NOT NULL DEFAULT '{}',
    backup_id TEXT REFERENCES backups(backup_id) ON DELETE SET NULL,
    created_at_utc TEXT NOT NULL,
    completed_at_utc TEXT
);
CREATE TABLE import_files (
    import_job_id TEXT NOT NULL REFERENCES import_jobs(import_job_id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    row_count INTEGER NOT NULL,
    PRIMARY KEY (import_job_id, filename)
);
"""

MIGRATION_002 = """
ALTER TABLE leave_items ADD COLUMN start_date TEXT;
ALTER TABLE leave_items ADD COLUMN start_period TEXT;
ALTER TABLE leave_items ADD COLUMN end_date TEXT;
ALTER TABLE leave_items ADD COLUMN end_period TEXT;
ALTER TABLE leave_items ADD COLUMN affected_occurrence_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE leave_items ADD COLUMN affected_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE leave_items ADD COLUMN updated_at_utc TEXT;
ALTER TABLE leave_items ADD COLUMN client_order INTEGER NOT NULL DEFAULT 0;

ALTER TABLE plans ADD COLUMN client_plan_id TEXT;
ALTER TABLE plans ADD COLUMN semester_id TEXT REFERENCES semesters(semester_id) ON DELETE RESTRICT;
ALTER TABLE plans ADD COLUMN leave_request_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE plans ADD COLUMN explanation_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE plans ADD COLUMN version_number TEXT;
ALTER TABLE plans ADD COLUMN reverted INTEGER NOT NULL DEFAULT 0 CHECK (reverted IN (0, 1));
ALTER TABLE plans ADD COLUMN client_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE teachers ADD COLUMN display_order INTEGER NOT NULL DEFAULT 0;

CREATE TABLE plan_leave_items (
    plan_id TEXT NOT NULL REFERENCES plans(plan_id) ON DELETE CASCADE,
    leave_item_id TEXT NOT NULL REFERENCES leave_items(leave_item_id) ON DELETE RESTRICT,
    PRIMARY KEY (plan_id, leave_item_id)
);

ALTER TABLE schedule_versions ADD COLUMN leave_request_ids_json TEXT NOT NULL DEFAULT '[]';
CREATE INDEX plans_status ON plans(status);
CREATE INDEX leave_batches_status ON leave_batches(status);
CREATE UNIQUE INDEX plan_moves_occurrence
ON plan_moves(plan_id, occurrence_id);
CREATE UNIQUE INDEX plan_moves_target_slot
ON plan_moves(plan_id, to_date, to_period);
CREATE UNIQUE INDEX schedule_version_moves_occurrence
ON schedule_version_moves(version_id, occurrence_id);
CREATE UNIQUE INDEX schedule_version_moves_target_slot
ON schedule_version_moves(version_id, to_date, to_period);
"""

MIGRATION_003 = """
CREATE TABLE semester_activation_history (
    activation_id TEXT PRIMARY KEY,
    target_semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    previous_semester_id TEXT NOT NULL REFERENCES semesters(semester_id) ON DELETE RESTRICT,
    status TEXT NOT NULL CHECK (status IN ('active', 'reverted')),
    backup_id TEXT NOT NULL REFERENCES backups(backup_id) ON DELETE RESTRICT,
    rollback_backup_id TEXT REFERENCES backups(backup_id) ON DELETE RESTRICT,
    activated_at_utc TEXT NOT NULL,
    reverted_at_utc TEXT,
    activated_revision INTEGER NOT NULL,
    reverted_revision INTEGER
);
CREATE INDEX semester_activation_history_active
ON semester_activation_history(status, activated_at_utc DESC);
"""

MIGRATION_004 = """
ALTER TABLE leave_items ADD COLUMN leave_type TEXT NOT NULL DEFAULT 'unclassified'
    CHECK (leave_type IN ('personal', 'official', 'unclassified'));
ALTER TABLE leave_items ADD COLUMN reason_code TEXT NOT NULL DEFAULT '';
CREATE INDEX leave_items_classification ON leave_items(leave_type, reason_code);
"""

MIGRATION_005 = """
DROP INDEX IF EXISTS plan_moves_target_slot;
DROP INDEX IF EXISTS schedule_version_moves_target_slot;

CREATE UNIQUE INDEX IF NOT EXISTS plan_moves_teacher_target_slot
ON plan_moves(plan_id, teacher_id, to_date, to_period);
CREATE UNIQUE INDEX IF NOT EXISTS plan_moves_grade_target_slot
ON plan_moves(plan_id, grade_id, to_date, to_period);
CREATE UNIQUE INDEX IF NOT EXISTS schedule_version_moves_teacher_target_slot
ON schedule_version_moves(version_id, teacher_id, to_date, to_period);
CREATE UNIQUE INDEX IF NOT EXISTS schedule_version_moves_grade_target_slot
ON schedule_version_moves(version_id, grade_id, to_date, to_period);
"""

MIGRATIONS: Sequence[tuple[int, str]] = (
    (1, MIGRATION_001),
    (2, MIGRATION_002),
    (3, MIGRATION_003),
    (4, MIGRATION_004),
    (5, MIGRATION_005),
)
LATEST_SCHEMA_VERSION = MIGRATIONS[-1][0]


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _statements(script: str) -> Iterable[str]:
    buffer = ""
    for line in script.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("--"):
            continue
        buffer += line + "\n"
        if sqlite3.complete_statement(buffer):
            yield buffer.strip()
            buffer = ""
    if buffer.strip():
        raise ValueError("Incomplete SQL migration statement")


def current_schema_version(connection: sqlite3.Connection) -> int:
    table = connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_meta'"
    ).fetchone()
    if not table:
        other_tables = connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        ).fetchall()
        if other_tables:
            raise DatabaseCompatibilityError(
                "Database contains unknown tables but no schema_meta; refusing to rebuild it."
            )
        return 0
    row = connection.execute("SELECT MAX(schema_version) FROM schema_meta").fetchone()
    return int(row[0] or 0)


def apply_migrations(
    connection: sqlite3.Connection,
    migrations: Sequence[tuple[int, str]] = MIGRATIONS,
) -> int:
    current = current_schema_version(connection)
    latest = migrations[-1][0] if migrations else 0
    if current > latest:
        raise DatabaseCompatibilityError(
            f"Database schema {current} is newer than supported schema {latest}."
        )
    for version, script in migrations:
        if version <= current:
            continue
        try:
            connection.execute("BEGIN IMMEDIATE")
            for statement in _statements(script):
                connection.execute(statement)
            connection.execute(
                "INSERT INTO schema_meta(schema_version, applied_at_utc) VALUES (?, ?)",
                (version, utc_now()),
            )
            connection.commit()
            current = version
        except sqlite3.IntegrityError as error:
            connection.rollback()
            raise DatabaseCompatibilityError(
                f"Database data violates schema migration {version}; no changes were applied."
            ) from error
        except Exception:
            connection.rollback()
            raise
    return current
