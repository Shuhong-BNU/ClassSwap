"""SQLite connection, migration, seed and transaction helpers."""

from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from . import APPLICATION_VERSION
from .migrations import LATEST_SCHEMA_VERSION, apply_migrations, utc_now


class Database:
    def __init__(self, path: Path, seed_path: Path | None = None) -> None:
        self.path = Path(path).resolve()
        self.seed_path = seed_path or Path(__file__).resolve().parents[1] / "data" / "seed.json"
        # Every connection is short-lived, so the lock is the boundary that
        # keeps transactions, snapshots, backups and file replacement ordered.
        self._lock = threading.RLock()

    @contextmanager
    def exclusive(self) -> Iterator[None]:
        """Serialize operations which may overlap a database file swap."""
        with self._lock:
            yield

    def connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=5.0)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 5000")
        connection.execute("PRAGMA journal_mode = WAL")
        return connection

    def initialize(self) -> int:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            connection = self.connect()
            try:
                version = apply_migrations(connection)
            finally:
                connection.close()
            self._seed_if_empty()
            self._ensure_seed_metadata()
        return version

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            connection = self.connect()
            try:
                connection.execute("BEGIN IMMEDIATE")
                yield connection
                connection.commit()
            except Exception:
                connection.rollback()
                raise
            finally:
                connection.close()

    @contextmanager
    def read(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            connection = self.connect()
            try:
                yield connection
            finally:
                connection.close()

    def schema_version(self) -> int:
        with self.read() as connection:
            row = connection.execute("SELECT MAX(schema_version) FROM schema_meta").fetchone()
            return int(row[0] or 0)

    def data_revision(self) -> int:
        with self.read() as connection:
            row = connection.execute(
                "SELECT value FROM app_meta WHERE key = 'data_revision'"
            ).fetchone()
            return int(row[0]) if row else 0

    def active_semester_id(self) -> str | None:
        with self.read() as connection:
            row = connection.execute(
                "SELECT semester_id FROM semesters WHERE is_active = 1"
            ).fetchone()
            return str(row[0]) if row else None

    def _seed_if_empty(self) -> None:
        with self.read() as connection:
            count = connection.execute("SELECT COUNT(*) FROM semesters").fetchone()[0]
        if count:
            return
        seed = json.loads(self.seed_path.read_text(encoding="utf-8"))
        term = seed["term"]
        timestamp = utc_now()
        semester_id = term["id"]
        with self.transaction() as connection:
            connection.execute(
                "INSERT INTO semesters VALUES (?, ?, ?, ?, 1, ?)",
                (semester_id, term["name"], term["startDate"], term["endDate"], "Technical default seed"),
            )
            for teacher_order, teacher in enumerate(seed["teachers"]):
                connection.execute(
                    """
                    INSERT INTO teachers(
                        teacher_id, teacher_name, status, notes,
                        created_at_utc, updated_at_utc, display_order
                    ) VALUES (?, ?, ?, '', ?, ?, ?)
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
            for subject in seed["subjects"]:
                connection.execute(
                    "INSERT INTO subjects VALUES (?, ?, 'active', '')", (subject, subject)
                )
            for index, grade in enumerate(seed["grades"], start=1):
                connection.execute(
                    "INSERT INTO grades VALUES (?, ?, ?, 'active', '')", (grade, grade, index)
                )
            for period in seed["periods"]:
                continuous_group = "morning" if int(period["order"]) <= 4 else "afternoon"
                connection.execute(
                    "INSERT INTO periods VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (semester_id, period["id"], period["name"], period["startTime"], period["endTime"], continuous_group, period["order"], 1 if period.get("allowsOrdinaryCourse", True) else 0),
                )
            capabilities: set[tuple[str, str, str]] = set()
            for course in seed["courses"]:
                connection.execute(
                    "INSERT INTO weekly_courses VALUES (?, ?, ?, ?, ?, ?, ?, 'active', '')",
                    (semester_id, course["id"], course["weekday"], course["period"], course["grade"], course["teacher"], course["subject"]),
                )
                capabilities.add((course["teacher"], course["subject"], course["grade"]))
            for teacher_id, subject_id, grade_id in sorted(capabilities):
                connection.execute(
                    "INSERT INTO teacher_capabilities VALUES (?, ?, ?, ?, 1, '')",
                    (semester_id, teacher_id, subject_id, grade_id),
                )
            for teacher in seed["teachers"]:
                extra = teacher.get("additionalCapabilities", {})
                for subject_id in extra.get("subjects", []):
                    connection.execute(
                        "INSERT INTO teacher_subject_overrides VALUES (?, ?, ?, 1, '')",
                        (semester_id, teacher["id"], subject_id),
                    )
                for grade_id in extra.get("grades", []):
                    connection.execute(
                        "INSERT INTO teacher_grade_overrides VALUES (?, ?, ?, 1, '')",
                        (semester_id, teacher["id"], grade_id),
                    )
            for blocked in seed.get("unavailableSlots", []):
                connection.execute(
                    "INSERT INTO blocked_slots VALUES (?, ?, ?, 'ALL', ?, 1)",
                    (semester_id, blocked["weekday"], blocked["period"], blocked.get("label", "禁用时段")),
                )
            connection.executemany(
                "INSERT INTO app_meta(key, value, updated_at_utc) VALUES (?, ?, ?)",
                (
                    ("data_revision", "1", timestamp),
                    ("application_version", APPLICATION_VERSION, timestamp),
                    ("seed_version", seed.get("seedVersion", "1"), timestamp),
                    ("weekdays_json", json.dumps(seed["weekdays"], ensure_ascii=False), timestamp),
                ),
            )
            connection.execute(
                "INSERT INTO settings(setting_key, value_json, updated_at_utc) VALUES (?, ?, ?)",
                ("businessTime", json.dumps({"mode": "system", "manualDate": "", "manualTime": ""}, ensure_ascii=False), timestamp),
            )
        if self.schema_version() != LATEST_SCHEMA_VERSION:
            raise RuntimeError("Database schema changed while seeding")

    def _ensure_seed_metadata(self) -> None:
        seed = json.loads(self.seed_path.read_text(encoding="utf-8"))
        timestamp = utc_now()
        with self.transaction() as connection:
            connection.execute(
                """
                INSERT INTO app_meta(key, value, updated_at_utc)
                VALUES ('weekdays_json', ?, ?)
                ON CONFLICT(key) DO NOTHING
                """,
                (json.dumps(seed["weekdays"], ensure_ascii=False), timestamp),
            )
