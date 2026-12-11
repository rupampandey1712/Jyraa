"""Run schema upgrades once, outside the web process.

    python -m app.migrate

Use this from a deploy step when RUN_MIGRATIONS_ON_STARTUP=false, so several
web instances starting together do not race to alter the same tables.
"""

from app.database import Base, create_database_if_not_exists, engine, seed_reference_data
from app.migrations import run_migrations


def main() -> None:
    import sys

    import app.models  # noqa: F401  (register every table on Base.metadata)

    if "--dry-run-utc" in sys.argv:
        # Show what the UTC timestamp conversion would change, and change nothing.
        from app.migrations import convert_timestamps_to_utc

        report = convert_timestamps_to_utc(engine, dry_run=True)
        for item in report:
            print(f"{item['table']}.{item['column']}: shift {item['rows_shifted']} rows by {-item['offset_minutes']} minutes")
        print(f"{len(report)} columns, {sum(i['rows_shifted'] for i in report)} rows. Nothing changed (dry run).")
        return

    create_database_if_not_exists()
    Base.metadata.create_all(bind=engine)
    run_migrations(engine)
    seed_reference_data()
    print("Database schema is up to date.")


if __name__ == "__main__":
    main()
