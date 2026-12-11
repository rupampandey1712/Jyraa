"""Idempotent schema upgrades for databases created before a column existed.

``Base.metadata.create_all`` creates missing tables but never alters an existing
one, so columns added to a model after a database was first created have to be
added here. Every step checks the live schema first, which makes this safe to run
on every startup, against SQL Server or SQLite.
"""

from __future__ import annotations

import logging

from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

logger = logging.getLogger(__name__)

# table -> [(column, SQL Server type, SQLite type)]
ADDED_COLUMNS: dict[str, list[tuple[str, str, str]]] = {
    "issues": [
        ("parent_issue_id", "INT NULL", "INTEGER"),
        ("area_id", "INT NULL", "INTEGER"),
        ("iteration_id", "INT NULL", "INTEGER"),
        ("story_points", "DECIMAL(10,2) NULL", "NUMERIC"),
        ("stack_rank", "FLOAT NULL", "FLOAT"),
        ("acceptance_criteria", "NVARCHAR(MAX) NULL", "TEXT"),
        ("repro_steps", "NVARCHAR(MAX) NULL", "TEXT"),
        ("reason", "NVARCHAR(100) NULL", "VARCHAR(100)"),
        ("activity", "NVARCHAR(50) NULL", "VARCHAR(50)"),
        ("value_area", "NVARCHAR(50) NULL", "VARCHAR(50)"),
        ("risk", "NVARCHAR(30) NULL", "VARCHAR(30)"),
        ("severity", "NVARCHAR(30) NULL", "VARCHAR(30)"),
        ("start_date", "DATE NULL", "DATE"),
        ("target_date", "DATE NULL", "DATE"),
        ("closed_at", "DATETIME NULL", "DATETIME"),
        ("rev", "INT NOT NULL CONSTRAINT df_issues_rev DEFAULT 1", "INTEGER NOT NULL DEFAULT 1"),
        ("deleted_at", "DATETIME NULL", "DATETIME"),
        ("deleted_by", "INT NULL", "INTEGER"),
    ],
    "users": [
        ("is_admin", "BIT NOT NULL CONSTRAINT df_users_is_admin DEFAULT 0", "BOOLEAN NOT NULL DEFAULT 0"),
        ("token_version", "INT NOT NULL CONSTRAINT df_users_token_version DEFAULT 0", "INTEGER NOT NULL DEFAULT 0"),
        ("mfa_enabled", "BIT NOT NULL CONSTRAINT df_users_mfa_enabled DEFAULT 0", "BOOLEAN NOT NULL DEFAULT 0"),
        ("mfa_secret", "NVARCHAR(255) NULL", "VARCHAR(255)"),
        ("mfa_recovery_codes", "NVARCHAR(MAX) NULL", "TEXT"),
        ("mfa_last_used_step", "INT NULL", "INTEGER"),
        ("auth_provider", "NVARCHAR(50) NULL", "VARCHAR(50)"),
        ("external_subject", "NVARCHAR(255) NULL", "VARCHAR(255)"),
    ],
    "projects": [
        ("last_issue_number", "INT NOT NULL CONSTRAINT df_projects_last_issue DEFAULT 0", "INTEGER NOT NULL DEFAULT 0"),
    ],
}


def _add_missing_columns(engine: Engine) -> set[tuple[str, str]]:
    """Add absent columns and return the (table, column) pairs that were added."""
    added: set[tuple[str, str]] = set()
    inspector = inspect(engine)
    is_mssql = engine.dialect.name == "mssql"
    for table, columns in ADDED_COLUMNS.items():
        if not inspector.has_table(table):
            continue
        existing = {column["name"].lower() for column in inspector.get_columns(table)}
        for name, mssql_type, sqlite_type in columns:
            if name.lower() in existing:
                continue
            column_type = mssql_type if is_mssql else sqlite_type
            logger.info("Adding column %s.%s", table, name)
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {table} ADD {name} {column_type}"))
            added.add((table, name))
    return added


def _backfill(engine: Engine) -> None:
    """Carry existing data into the new columns once."""
    with engine.begin() as conn:
        # Epic membership used to be a 'parent-child' issue link; the hierarchy is
        # now a column. Copy any link whose child has no parent yet.
        conn.execute(
            text(
                """
                UPDATE issues
                SET parent_issue_id = (
                    SELECT MIN(l.issue_id_from) FROM issue_links l
                    WHERE l.issue_id_to = issues.issue_id AND l.link_type = 'parent-child'
                      AND l.issue_id_from IN (
                        SELECT i.issue_id FROM issues i
                        JOIN issue_types t ON t.issue_type_id = i.issue_type_id
                        WHERE t.name = 'Epic'
                      )
                )
                WHERE parent_issue_id IS NULL
                  AND EXISTS (
                    SELECT 1 FROM issue_links l
                    WHERE l.issue_id_to = issues.issue_id AND l.link_type = 'parent-child'
                      AND l.issue_id_from IN (
                        SELECT i.issue_id FROM issues i
                        JOIN issue_types t ON t.issue_type_id = i.issue_type_id
                        WHERE t.name = 'Epic'
                      )
                  )
                """
            )
        )
        # Backlog order starts as creation order.
        conn.execute(text("UPDATE issues SET stack_rank = issue_id WHERE stack_rank IS NULL"))


def _backfill_new_columns(engine: Engine, added: set[tuple[str, str]]) -> None:
    """One-time data for columns that did not exist before this run."""
    with engine.begin() as conn:
        if ("users", "is_admin") in added:
            # Admin rights used to be implied by being user 1. Keep that person
            # an administrator; everyone after must be granted it explicitly.
            conn.execute(text("UPDATE users SET is_admin = 1 WHERE user_id = 1"))
        if ("projects", "last_issue_number") in added:
            rows = conn.execute(text("SELECT p.project_id, i.issue_key FROM projects p JOIN issues i ON i.project_id = p.project_id")).fetchall()
            highest: dict[int, int] = {}
            for project_id, issue_key in rows:
                tail = str(issue_key).rsplit("-", 1)[-1]
                if tail.isdigit():
                    highest[project_id] = max(highest.get(project_id, 0), int(tail))
            for project_id, number in highest.items():
                conn.execute(
                    text("UPDATE projects SET last_issue_number = :n WHERE project_id = :p"),
                    {"n": number, "p": project_id},
                )


# Columns whose stored values were always written in UTC by the code, even
# though their default used the local clock: only their default is changed.
_ALREADY_UTC = {("api_rate_limits", "window_start")}


def local_clock_columns(conn) -> list[tuple[str, str, str]]:
    """(table, column, constraint) for SQL Server defaults on the local clock."""
    return [
        tuple(row)
        for row in conn.execute(
            text(
                """
                SELECT t.name, c.name, dc.name
                FROM sys.default_constraints dc
                JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id
                JOIN sys.tables t ON t.object_id = dc.parent_object_id
                WHERE LOWER(dc.definition) LIKE '%getdate()%'
                ORDER BY t.name, c.name
                """
            )
        )
    ]


def convert_timestamps_to_utc(engine: Engine, dry_run: bool = False) -> list[dict]:
    """Move SQL Server timestamps written with the local clock (GETDATE) to UTC.

    Databases created before timestamps were standardized on UTC have defaults of
    GETDATE(), the server's local time, while the code compares against
    datetime.utcnow(). For each such column, existing values are shifted by the
    server's current UTC offset and the default is replaced with GETUTCDATE(),
    all in one transaction. A converted column no longer matches, so this runs
    once per column. Assumes the server's UTC offset has not changed while the
    data was written (true for time zones without daylight saving time).
    """
    if engine.dialect.name != "mssql":
        return []
    report: list[dict] = []
    offset = 0
    with (engine.connect() if dry_run else engine.begin()) as conn:
        columns = local_clock_columns(conn)
        if not columns:
            return []
        offset = int(conn.execute(text("SELECT DATEDIFF(minute, GETUTCDATE(), GETDATE())")).scalar() or 0)
        for table, column, constraint in columns:
            shift = offset != 0 and (table, column) not in _ALREADY_UTC
            rows = conn.execute(text(f"SELECT COUNT(*) FROM [{table}] WHERE [{column}] IS NOT NULL")).scalar() if shift else 0
            report.append({"table": table, "column": column, "rows_shifted": int(rows or 0), "offset_minutes": offset if shift else 0})
            if dry_run:
                continue
            if shift and rows:
                conn.execute(text(f"UPDATE [{table}] SET [{column}] = DATEADD(minute, :delta, [{column}]) WHERE [{column}] IS NOT NULL"), {"delta": -offset})
            conn.execute(text(f"ALTER TABLE [{table}] DROP CONSTRAINT [{constraint}]"))
            conn.execute(text(f"ALTER TABLE [{table}] ADD CONSTRAINT [{constraint}] DEFAULT (GETUTCDATE()) FOR [{column}]"))
    if report and not dry_run:
        logger.info(
            "Converted %d timestamp columns to UTC (%d rows shifted by %d minutes)",
            len(report),
            sum(item["rows_shifted"] for item in report),
            offset,
        )
    return report


def run_migrations(engine: Engine) -> None:
    added = _add_missing_columns(engine)
    _backfill_new_columns(engine, added)
    _backfill(engine)
    convert_timestamps_to_utc(engine)
