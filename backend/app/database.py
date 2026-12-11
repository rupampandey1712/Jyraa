import logging
import os
import urllib.parse
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker, declarative_base
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)


# Every timestamp is stored as naive UTC, the same clock as datetime.utcnow()
# in the code. SQL Server's NOW()/GETDATE() is the server's *local* time, so
# func.now() (column defaults, onupdate) is compiled to GETUTCDATE() instead.
# SQLite's CURRENT_TIMESTAMP is already UTC.
from sqlalchemy.ext.compiler import compiles  # noqa: E402
from sqlalchemy.sql import functions as _functions  # noqa: E402


@compiles(_functions.now, "mssql")
def _utc_now_on_mssql(element, compiler, **kw):  # noqa: ANN001
    return "GETUTCDATE()"

# Database configuration. DATABASE_SERVER may be a full SQLAlchemy URL; if omitted
# we keep the original trusted local SQL Server default for Windows development.
SERVER = os.getenv("DATABASE_HOST", "localhost\\SQLEXPRESS02")
DATABASE = os.getenv("DATABASE_NAME", "JiraDB")
DRIVER = os.getenv("DATABASE_DRIVER", "ODBC+Driver+18+for+SQL+Server")
TRUSTED_CONNECTION = os.getenv("DATABASE_TRUSTED_CONNECTION", "yes")
TRUST_SERVER_CERT = os.getenv("DATABASE_TRUST_SERVER_CERT", "yes")

DEFAULT_DATABASE_URL = (
    f"mssql+pyodbc://@{SERVER}/{DATABASE}"
    f"?driver={DRIVER}"
    f"&trusted_connection={TRUSTED_CONNECTION}"
    f"&TrustServerCertificate={TRUST_SERVER_CERT}"
)

DATABASE_URL = os.getenv("DATABASE_SERVER", DEFAULT_DATABASE_URL)


def _master_url_from_database_url(database_url: str) -> str:
    marker = f"/{DATABASE}"
    if marker in database_url:
        return database_url.replace(marker, "/master", 1)
    return (
        f"mssql+pyodbc://@{SERVER}/master"
        f"?driver={DRIVER}"
        f"&trusted_connection={TRUSTED_CONNECTION}"
        f"&TrustServerCertificate={TRUST_SERVER_CERT}"
    )


MASTER_URL = _master_url_from_database_url(DATABASE_URL)


def create_database_if_not_exists():
    """Create the database if it doesn't exist."""
    # Create a temporary engine to connect to the 'master' database
    master_engine = create_engine(MASTER_URL, echo=False)
    
    try:
        with master_engine.connect() as conn:
            # Set autocommit for DDL operations
            conn = conn.execution_options(isolation_level="AUTOCOMMIT")
            
            # Check if database exists
            result = conn.execute(
                text("SELECT database_id FROM sys.databases WHERE name = :db_name"),
                {"db_name": DATABASE}
            )
            
            if result.fetchone() is None:
                logger.info("Database '%s' does not exist. Creating...", DATABASE)
                conn.execute(text(f"CREATE DATABASE [{DATABASE}]"))
                logger.info("Database '%s' created.", DATABASE)
            else:
                logger.debug("Database '%s' already exists.", DATABASE)
                
    except Exception as e:
        logger.error("Could not check or create database '%s': %s", DATABASE, e)
        raise
    finally:
        master_engine.dispose()


engine = create_engine(
    DATABASE_URL,
    echo=os.getenv("SQL_ECHO", "").lower() in {"1", "true", "yes"},
    pool_pre_ping=True,
)

SessionLocal = sessionmaker(
    autocommit=False,
    autoflush=False,
    bind=engine
)

Base = declarative_base()


def seed_reference_data():
    """Ensure core lookup tables contain the values the API expects."""
    from app.models import IssuePriority, IssueStatus, IssueType, Permission, Resolution

    reference_sets = (
        (
            IssueType,
            "name",
            [
                {"name": "Epic", "description": "Large body of work", "icon_name": "epic", "is_subtask_enabled": False},
                {"name": "Feature", "description": "A shippable capability grouping user stories", "icon_name": "feature", "is_subtask_enabled": False},
                {
                    "name": "Story",
                    "description": "User story representing a feature from user perspective",
                    "icon_name": "story",
                    "is_subtask_enabled": False,
                },
                {"name": "Task", "description": "General task", "icon_name": "task", "is_subtask_enabled": False},
                {"name": "Bug", "description": "Problem that needs fixing", "icon_name": "bug", "is_subtask_enabled": False},
                {"name": "Subtask", "description": "Child work item", "icon_name": "subtask", "is_subtask_enabled": True},
            ],
        ),
        (
            IssuePriority,
            "name",
            [
                {"name": "Highest", "description": "Critical priority", "color_hex": "#C0392B", "sort_order": 1},
                {"name": "High", "description": "High priority", "color_hex": "#E67E22", "sort_order": 2},
                {"name": "Medium", "description": "Normal priority", "color_hex": "#F1C40F", "sort_order": 3},
                {"name": "Low", "description": "Low priority", "color_hex": "#3498DB", "sort_order": 4},
                {"name": "Lowest", "description": "Lowest priority", "color_hex": "#95A5A6", "sort_order": 5},
            ],
        ),
        (
            IssueStatus,
            "name",
            [
                {"name": "To Do", "description": "Issue is ready to be worked on", "color_hex": "#6BA4FF", "sort_order": 1, "is_final_status": False},
                {"name": "In Progress", "description": "Issue is actively being worked on", "color_hex": "#F39C12", "sort_order": 2, "is_final_status": False},
                {"name": "In Review", "description": "Issue is awaiting review", "color_hex": "#9B59B6", "sort_order": 3, "is_final_status": False},
                {"name": "Done", "description": "Issue is completed", "color_hex": "#28B463", "sort_order": 4, "is_final_status": True},
                {"name": "Cancelled", "description": "Issue has been cancelled", "color_hex": "#7F8C8D", "sort_order": 5, "is_final_status": True},
            ],
        ),
        (
            Resolution,
            "name",
            [
                {"name": "Done", "description": "Issue completed successfully"},
                {"name": "Won't Do", "description": "Issue will not be worked on"},
                {"name": "Duplicate", "description": "Issue is tracked elsewhere"},
                {"name": "Cannot Reproduce", "description": "Problem could not be reproduced"},
            ],
        ),
        (
            Permission,
            "permission_key",
            [
                {"permission_key": "project.admin", "description": "Manage project settings, roles, and integrations"},
                {"permission_key": "project.read", "description": "View project work items and planning data"},
                {"permission_key": "issue.create", "description": "Create issues in a project"},
                {"permission_key": "issue.update", "description": "Update issues in a project"},
                {"permission_key": "issue.delete", "description": "Delete issues in a project"},
                {"permission_key": "sprint.manage", "description": "Create and update sprints"},
                {"permission_key": "roadmap.manage", "description": "Create and update roadmaps"},
                {"permission_key": "webhook.manage", "description": "Manage project webhooks"},
                {"permission_key": "template.manage", "description": "Manage issue templates"},
                {"permission_key": "dashboard.manage", "description": "Manage dashboards and gadgets"},
            ],
        ),
    )

    db = SessionLocal()
    try:
        for model, key_field, rows in reference_sets:
            existing_values = {value for (value,) in db.query(getattr(model, key_field)).all()}
            for row in rows:
                if row[key_field] not in existing_values:
                    db.add(model(**row))
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


# Dependency to get DB session
def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db():
    """Initialize the database and all tables."""
    # First, ensure the database exists
    create_database_if_not_exists()
    
    # Now import models and create tables
    from app import models  # noqa: F401
    Base.metadata.create_all(bind=engine)
    from app.migrations import run_migrations
    run_migrations(engine)
    seed_reference_data()
    logger.info("Database schema is up to date.")


if __name__ == "__main__":
    init_db()
