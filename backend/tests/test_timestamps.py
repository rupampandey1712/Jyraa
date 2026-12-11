"""Timestamps are UTC everywhere, including on SQL Server.

SQL Server's GETDATE() is the server's local time while the code compares
against datetime.utcnow(); mixing them made ages negative and shifted every
time window by the server's UTC offset. These checks render the real table
definitions for the SQL Server dialect, so they need no SQL Server to run.

Runs under pytest, or standalone with ``python tests/test_timestamps.py``.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))
os.environ.setdefault("DATABASE_SERVER", "sqlite://")

from sqlalchemy import create_engine, func, select, update
from sqlalchemy.dialects import mssql
from sqlalchemy.schema import CreateTable

import app.database  # noqa: F401  (registers the SQL Server compile rule)
import app.models  # noqa: F401
from app.database import Base
from app.migrations import convert_timestamps_to_utc
from app.models import Issue


def test_now_is_utc_on_sql_server():
    assert str(func.now().compile(dialect=mssql.dialect())) == "GETUTCDATE()"


def test_no_table_defaults_to_the_local_clock_on_sql_server():
    offenders = []
    for table in Base.metadata.sorted_tables:
        ddl = str(CreateTable(table).compile(dialect=mssql.dialect())).upper()
        if "GETDATE()" in ddl:
            offenders.append(table.name)
    assert not offenders, f"tables defaulting to local time: {offenders}"


def test_update_timestamps_use_utc_on_sql_server():
    # onupdate=func.now() is rendered into the UPDATE statement itself.
    statement = update(Issue).where(Issue.issue_id == 1).values(summary="x")
    compiled = str(statement.compile(dialect=mssql.dialect(), column_keys=["summary"]))
    assert "GETUTCDATE()" in compiled and "GETDATE()" not in compiled.replace("GETUTCDATE()", "")


def test_conversion_is_a_no_op_off_sql_server():
    assert convert_timestamps_to_utc(create_engine("sqlite://")) == []


def main() -> int:
    tests = [(name, fn) for name, fn in sorted(globals().items()) if name.startswith("test_") and callable(fn)]
    failures = []
    for name, fn in tests:
        try:
            fn()
        except Exception as exc:  # noqa: BLE001 - this is the standalone reporter
            failures.append((name, exc))
            print(f"FAIL  {name}: {type(exc).__name__}: {exc}")
        else:
            print(f"ok    {name}")
    print(f"\n{len(tests) - len(failures)}/{len(tests)} passed")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
