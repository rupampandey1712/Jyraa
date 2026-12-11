"""Azure DevOps style work tracking: hierarchy, states, backlog order, sprints,
capacity, queries, wiki and membership, all through the real /work routes.

Runs under pytest, or standalone with ``python tests/test_work_tracking.py``.
"""

from __future__ import annotations

import os
import sys
import warnings
from datetime import date, timedelta
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

os.environ.setdefault("DATABASE_SERVER", "sqlite://")

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import SAWarning
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1 import api_router
from app.api.v1.dependencies import get_current_user
from app.database import Base, get_db
from app.migrations import run_migrations
from app.models import (
    Issue,
    IssueHistory,
    IssueLink,
    IssuePriority,
    IssueStatus,
    IssueType,
    Project,
    ProjectRole,
    User,
)

warnings.filterwarnings("ignore", category=SAWarning)

ADMIN_ID = 1
LEAD_ID = 2
OTHER_ID = 3

STATE = {}


def build_client(acting_user_id: int = LEAD_ID):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool, future=True)
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    db = Session()
    db.add_all([
        IssueStatus(status_id=1, name="To Do", sort_order=1, is_final_status=False),
        IssueStatus(status_id=2, name="In Progress", sort_order=2, is_final_status=False),
        IssueStatus(status_id=3, name="In Review", sort_order=3, is_final_status=False),
        IssueStatus(status_id=4, name="Done", sort_order=4, is_final_status=True),
        IssueStatus(status_id=5, name="Cancelled", sort_order=5, is_final_status=True),
        IssueType(issue_type_id=1, name="Epic"),
        IssueType(issue_type_id=2, name="Feature"),
        IssueType(issue_type_id=3, name="Story"),
        IssueType(issue_type_id=4, name="Task"),
        IssueType(issue_type_id=5, name="Bug"),
        IssuePriority(priority_id=1, name="Highest", sort_order=1),
        IssuePriority(priority_id=2, name="High", sort_order=2),
        IssuePriority(priority_id=3, name="Medium", sort_order=3),
        IssuePriority(priority_id=4, name="Low", sort_order=4),
        User(user_id=ADMIN_ID, username="root", email="root@example.com", password_hash="x", display_name="Root", is_admin=True),
        User(user_id=LEAD_ID, username="mira", email="mira@example.com", password_hash="x", display_name="Mira Shah"),
        User(user_id=OTHER_ID, username="dev", email="dev@example.com", password_hash="x", display_name="Dev Rao"),
        Project(project_id=1, project_key="FAB", name="Fabrikam", lead_user_id=LEAD_ID),
    ])
    db.commit()
    db.close()

    def override_get_db():
        session = Session()
        try:
            yield session
        finally:
            session.close()

    acting = {"id": acting_user_id}

    def override_current_user():
        session = Session()
        try:
            return session.query(User).filter(User.user_id == acting["id"]).first()
        finally:
            session.close()

    app = FastAPI()
    app.include_router(api_router)
    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = override_current_user
    client = TestClient(app)
    client.acting = acting  # type: ignore[attr-defined]
    return client, Session


def create(client, **fields):
    response = client.post("/api/v1/work/projects/FAB/items", json=fields)
    assert response.status_code == 201, response.text
    return response.json()


def test_project_gets_root_area_and_three_sprints():
    client, _ = build_client()
    iterations = client.get("/api/v1/work/projects/FAB/iterations").json()
    assert [row["path"] for row in iterations] == ["Fabrikam", "Fabrikam\\Sprint 1", "Fabrikam\\Sprint 2", "Fabrikam\\Sprint 3"]
    assert sum(1 for row in iterations if row["is_current"]) == 1
    areas = client.get("/api/v1/work/projects/FAB/areas").json()
    assert [row["path"] for row in areas] == ["Fabrikam"]


def test_hierarchy_is_epic_feature_story_task():
    client, _ = build_client()
    epic = create(client, type="Epic", title="Checkout")
    feature = create(client, type="Feature", title="Payments", parent_id=epic["id"])
    story = create(client, type="User Story", title="Pay by card", parent_id=feature["id"], story_points=5)
    task = create(client, type="Task", title="Card form", parent_id=story["id"], original_estimate=6)

    assert story["type"] == "User Story" and story["story_points"] == 5
    assert task["remaining_work"] == 6, "remaining work starts at the original estimate"
    assert story["priority"] == 2 and task["priority"] is None

    bad = client.post("/api/v1/work/projects/FAB/items", json={"type": "Task", "title": "x", "parent_id": epic["id"]})
    assert bad.status_code == 400 and "only be a child of" in bad.json()["detail"]

    cycle = client.patch(f"/api/v1/work/items/{epic['id']}", json={"parent_id": task["id"]})
    assert cycle.status_code == 400

    links = client.get(f"/api/v1/work/items/{feature['id']}/links").json()
    assert links["parent"]["id"] == epic["id"]
    assert [child["id"] for child in links["children"]] == [story["id"]]

    legacy = client.get(f"/api/v1/issues/{story['id']}").json()
    assert legacy["epic_issue_key"] == epic["key"], "legacy API still finds the epic above the feature"


def test_children_inherit_iteration_and_area():
    client, _ = build_client()
    sprint = client.get("/api/v1/work/projects/FAB/iterations").json()[1]
    story = create(client, type="User Story", title="S", iteration_id=sprint["id"])
    task = create(client, type="Task", title="T", parent_id=story["id"])
    assert task["iteration_id"] == sprint["id"]
    assert task["iteration_path"] == "Fabrikam\\Sprint 1"


def test_states_map_to_storage_and_set_reason_and_closed_date():
    client, Session = build_client()
    story = create(client, type="User Story", title="S")
    assert story["state"] == "New" and story["reason"] == "New"

    active = client.patch(f"/api/v1/work/items/{story['id']}", json={"state": "Active"}).json()
    assert active["state"] == "Active" and active["reason"] == "Implementation started"
    closed = client.patch(f"/api/v1/work/items/{story['id']}", json={"state": "Closed"}).json()
    assert closed["closed_at"] is not None

    db = Session()
    issue = db.get(Issue, story["id"])
    assert issue.status.name == "Done", "storage keeps the name analytics expects"
    statuses = [row.new_value for row in db.query(IssueHistory).filter_by(issue_id=story["id"], field_name="status")]
    assert statuses == ["In Progress", "Done"]
    db.close()

    task = create(client, type="Task", title="T")
    invalid = client.patch(f"/api/v1/work/items/{task['id']}", json={"state": "Resolved"})
    assert invalid.status_code == 400


def test_history_groups_changes_with_display_values():
    client, _ = build_client()
    story = create(client, type="User Story", title="Old title")
    client.patch(f"/api/v1/work/items/{story['id']}", json={"title": "New title", "state": "Active", "priority": 1})
    history = client.get(f"/api/v1/work/items/{story['id']}/history").json()
    first = {change["label"]: change for change in history[0]["changes"]}
    assert first["Title"]["old_value"] == "Old title" and first["Title"]["new_value"] == "New title"
    assert first["State"]["old_value"] == "New" and first["State"]["new_value"] == "Active"
    assert first["Priority"]["new_value"] == "1"
    assert history[-1]["changes"][0]["field"] == "created"


def test_backlog_reorder_places_item_between_neighbours():
    client, _ = build_client()
    a = create(client, type="User Story", title="A")
    b = create(client, type="User Story", title="B")
    c = create(client, type="User Story", title="C")
    client.post(f"/api/v1/work/items/{c['id']}/reorder", json={"previous_id": a["id"], "next_id": b["id"]})
    order = [item["title"] for item in client.get("/api/v1/work/projects/FAB/items?types=User Story").json()]
    assert order == ["A", "C", "B"]

    top = create(client, type="User Story", title="Top", position="top")
    order = [item["title"] for item in client.get("/api/v1/work/projects/FAB/items?types=User Story").json()]
    assert order[0] == top["title"]


def test_reorder_can_reparent_and_move_to_sprint():
    client, _ = build_client()
    sprint = client.get("/api/v1/work/projects/FAB/iterations").json()[2]
    feature = create(client, type="Feature", title="F")
    story = create(client, type="User Story", title="S")
    moved = client.post(
        f"/api/v1/work/items/{story['id']}/reorder",
        json={"change_parent": True, "parent_id": feature["id"], "iteration_id": sprint["id"]},
    ).json()
    assert moved["parent_id"] == feature["id"] and moved["iteration_id"] == sprint["id"]


def test_list_filters_by_iteration_including_children():
    client, _ = build_client()
    sprint = client.get("/api/v1/work/projects/FAB/iterations").json()[1]
    create(client, type="User Story", title="In sprint", iteration_id=sprint["id"])
    create(client, type="User Story", title="Backlog")
    titles = [item["title"] for item in client.get(f"/api/v1/work/projects/FAB/items?iteration_id={sprint['id']}").json()]
    assert titles == ["In sprint"]
    root_id = client.get("/api/v1/work/projects/FAB/iterations").json()[0]["id"]
    every = client.get(f"/api/v1/work/projects/FAB/items?iteration_id={root_id}").json()
    assert len(every) == 2


def test_delete_goes_to_recycle_bin_and_can_be_restored_or_purged():
    client, Session = build_client()
    story = create(client, type="User Story", title="S")
    task = create(client, type="Task", title="T", parent_id=story["id"])
    other = create(client, type="User Story", title="O")
    client.post(f"/api/v1/work/items/{story['id']}/links", json={"target": other["key"], "link_type": "related"})

    assert client.delete(f"/api/v1/work/items/{story['id']}").status_code == 204
    # Gone from every list, the item itself, and the old API.
    assert story["id"] not in [item["id"] for item in client.get("/api/v1/work/projects/FAB/items").json()]
    assert client.get(f"/api/v1/work/items/{story['id']}").status_code == 404
    assert client.get(f"/api/v1/issues/{story['id']}").status_code == 404
    assert client.get(f"/api/v1/work/items/{task['id']}").json()["parent_id"] is None, "a hidden parent reads as none"
    binned = client.get("/api/v1/work/projects/FAB/recycle-bin").json()
    assert [row["id"] for row in binned] == [story["id"]] and binned[0]["deleted_by"]["username"] == "mira"

    restored = client.post(f"/api/v1/work/items/{story['id']}/restore").json()
    assert restored["title"] == "S"
    assert client.get(f"/api/v1/work/items/{task['id']}").json()["parent_id"] == story["id"], "restore brings the hierarchy back"

    client.delete(f"/api/v1/work/items/{story['id']}")
    assert client.delete(f"/api/v1/work/items/{story['id']}/permanent").status_code == 204
    assert client.get("/api/v1/work/projects/FAB/recycle-bin").json() == []
    db = Session()
    assert db.query(IssueLink).count() == 0
    assert db.query(Issue).execution_options(include_deleted=True).filter(Issue.issue_id == story["id"]).first() is None
    db.close()
    assert client.delete(f"/api/v1/work/items/{other['id']}/permanent").status_code == 404, "only binned items can be purged"


def test_stale_revision_is_refused_instead_of_overwriting():
    client, _ = build_client()
    story = create(client, type="User Story", title="Original")
    first = client.patch(f"/api/v1/work/items/{story['id']}", json={"title": "Alice's edit", "rev": story["rev"]})
    assert first.status_code == 200 and first.json()["rev"] == story["rev"] + 1
    late = client.patch(f"/api/v1/work/items/{story['id']}", json={"title": "Bob's edit", "rev": story["rev"]})
    assert late.status_code == 409 and "changed by someone else" in late.json()["detail"]
    assert client.get(f"/api/v1/work/items/{story['id']}").json()["title"] == "Alice's edit"


def test_keys_come_from_a_counter_and_are_never_reused():
    client, _ = build_client()
    a = create(client, type="Task", title="a")
    b = create(client, type="Task", title="b")
    assert (a["key"], b["key"]) == ("FAB-1", "FAB-2")
    client.delete(f"/api/v1/work/items/{b['id']}")
    client.delete(f"/api/v1/work/items/{b['id']}/permanent")
    c = create(client, type="Task", title="c")
    assert c["key"] == "FAB-3", "a purged item's number is not handed out again"


def test_backlog_renumbers_when_reorder_gap_runs_out():
    client, Session = build_client()
    a = create(client, type="User Story", title="A")
    b = create(client, type="User Story", title="B")
    db = Session()
    db.query(Issue).filter(Issue.issue_id == b["id"]).update({Issue.stack_rank: a["stack_rank"] + 1e-9})
    db.commit()
    db.close()
    c = create(client, type="User Story", title="C")
    client.post(f"/api/v1/work/items/{c['id']}/reorder", json={"previous_id": a["id"], "next_id": b["id"]})
    order = [item["title"] for item in client.get("/api/v1/work/projects/FAB/items?types=User Story").json()]
    assert order == ["A", "C", "B"]


def test_legacy_status_change_follows_the_same_rules():
    client, _ = build_client()
    task = create(client, type="Task", title="T")
    bad = client.put(f"/api/v1/issues/{task['id']}", json={"status": "In Review"})
    assert bad.status_code == 400 and "not a valid state for a Task" in bad.json()["detail"]
    ok = client.put(f"/api/v1/issues/{task['id']}", json={"status": "Done"})
    assert ok.status_code == 200
    item = client.get(f"/api/v1/work/items/{task['id']}").json()
    assert item["state"] == "Closed" and item["closed_at"] is not None and item["reason"] == "Acceptance tests pass"


def test_related_and_dependency_links_read_from_both_ends():
    client, _ = build_client()
    a = create(client, type="User Story", title="A")
    b = create(client, type="User Story", title="B")
    links = client.post(f"/api/v1/work/items/{a['id']}/links", json={"target": str(b["id"]), "link_type": "blocks"}).json()
    assert links["related"][0]["link_type"] == "Successor"
    reverse = client.get(f"/api/v1/work/items/{b['id']}/links").json()
    assert reverse["related"][0]["link_type"] == "Predecessor"
    link_id = reverse["related"][0]["link_id"]
    assert client.delete(f"/api/v1/work/items/{b['id']}/links/{link_id}").status_code == 204


def test_capacity_counts_working_days_and_assigned_remaining_work():
    client, _ = build_client()
    today = date.today()
    monday = today - timedelta(days=today.weekday())
    sprints = client.post(
        "/api/v1/work/projects/FAB/iterations",
        json={"name": "Capacity sprint", "start_date": str(monday + timedelta(days=7)), "end_date": str(monday + timedelta(days=18))},
    ).json()
    sprint = next(row for row in sprints if row["name"] == "Capacity sprint")
    create(client, type="Task", title="T", iteration_id=sprint["id"], assigned_to="mira", remaining_work=10, activity="Development")
    capacity = client.put(
        f"/api/v1/work/iterations/{sprint['id']}/capacity",
        json={"members": [{"user_id": LEAD_ID, "activity": "Development", "capacity_per_day": 6, "days_off": 2}]},
    ).json()
    assert capacity["working_days"] == 10
    mira = next(row for row in capacity["members"] if row["user"]["username"] == "mira")
    assert mira["capacity"] == 48 and mira["assigned_work"] == 10
    assert capacity["by_activity"][0] == {"activity": "Development", "capacity": 48, "assigned_work": 10}


def test_iteration_validation_and_delete_returns_work_to_backlog():
    client, _ = build_client()
    bad = client.post("/api/v1/work/projects/FAB/iterations", json={"name": "X", "start_date": "2026-01-10", "end_date": "2026-01-01"})
    assert bad.status_code == 400
    iterations = client.get("/api/v1/work/projects/FAB/iterations").json()
    root, sprint = iterations[0], iterations[1]
    story = create(client, type="User Story", title="S", iteration_id=sprint["id"])
    assert client.delete(f"/api/v1/work/iterations/{sprint['id']}").status_code == 204
    assert client.get(f"/api/v1/work/items/{story['id']}").json()["iteration_id"] == root["id"]
    assert client.delete(f"/api/v1/work/iterations/{root['id']}").status_code == 400


def test_areas_nest_and_rename_follows_project():
    client, _ = build_client()
    areas = client.post("/api/v1/work/projects/FAB/areas", json={"name": "Web"}).json()
    web = next(row for row in areas if row["name"] == "Web")
    areas = client.post("/api/v1/work/projects/FAB/areas", json={"name": "Checkout", "parent_id": web["id"]}).json()
    assert "Fabrikam\\Web\\Checkout" in [row["path"] for row in areas]
    assert client.post("/api/v1/work/projects/FAB/areas", json={"name": "a\\b"}).status_code == 400
    client.patch("/api/v1/work/projects/FAB", json={"name": "Fabrikam Fiber"})
    paths = [row["path"] for row in client.get("/api/v1/work/projects/FAB/areas").json()]
    assert "Fabrikam Fiber\\Web\\Checkout" in paths


def test_queries_support_macros_and_and_or():
    client, _ = build_client()
    sprint = client.get("/api/v1/work/projects/FAB/iterations").json()
    current = next(row for row in sprint if row["is_current"])
    create(client, type="Bug", title="Crash on login", assigned_to="mira", tags=["mobile"], iteration_id=current["id"])
    create(client, type="User Story", title="Login page", assigned_to="dev")
    create(client, type="Task", title="Unrelated")

    def run(clauses):
        response = client.post("/api/v1/work/projects/FAB/queries/run", json={"clauses": clauses})
        assert response.status_code == 200, response.text
        return sorted(item["title"] for item in response.json())

    assert run([{"field": "assigned_to", "operator": "=", "value": "@Me"}]) == ["Crash on login"]
    assert run([{"field": "title", "operator": "contains", "value": "login"}]) == ["Crash on login", "Login page"]
    assert run([
        {"field": "type", "operator": "=", "value": "Bug"},
        {"field": "type", "and_or": "or", "operator": "=", "value": "Task"},
    ]) == ["Crash on login", "Unrelated"]
    assert run([{"field": "iteration_path", "operator": "=", "value": "@CurrentIteration"}]) == ["Crash on login"]
    assert run([{"field": "tags", "operator": "contains", "value": "mobile"}]) == ["Crash on login"]
    assert run([{"field": "created_at", "operator": ">=", "value": "@Today - 1"}]) == ["Crash on login", "Login page", "Unrelated"]
    assert run([{"field": "assigned_to", "operator": "is empty", "value": ""}]) == ["Unrelated"]

    saved = client.post(
        "/api/v1/work/projects/FAB/queries",
        json={"name": "My bugs", "folder": "my", "definition": {"clauses": [{"field": "type", "operator": "=", "value": "Bug"}]}},
    ).json()
    assert [query["name"] for query in client.get("/api/v1/work/projects/FAB/queries").json()] == ["My bugs"]
    client.acting["id"] = OTHER_ID
    # dev can open the project (they have work assigned in it) but not mira's private query.
    assert client.post("/api/v1/work/projects/FAB/members", json={"username": "dev"}).status_code == 403
    assert client.get("/api/v1/work/projects/FAB/queries").json() == []
    assert client.delete(f"/api/v1/work/queries/{saved['id']}").status_code == 403
    client.acting["id"] = LEAD_ID
    assert client.delete(f"/api/v1/work/queries/{saved['id']}").status_code == 204


def test_wiki_pages_nest_and_delete_with_children():
    client, _ = build_client()
    home = client.post("/api/v1/work/projects/FAB/wiki", json={"title": "Home", "content": "# Welcome"}).json()
    child = client.post("/api/v1/work/projects/FAB/wiki", json={"title": "Runbook", "parent_id": home["id"]}).json()
    assert client.patch(f"/api/v1/work/wiki/{home['id']}", json={"parent_id": child["id"]}).status_code == 400
    updated = client.patch(f"/api/v1/work/wiki/{child['id']}", json={"content": "Steps"}).json()
    assert updated["content"] == "Steps" and updated["updated_by"]["username"] == "mira"
    assert len(client.get("/api/v1/work/projects/FAB/wiki").json()) == 2
    assert client.delete(f"/api/v1/work/wiki/{home['id']}").status_code == 204
    assert client.get("/api/v1/work/projects/FAB/wiki").json() == []


def test_members_grant_access_and_roles_limit_writes():
    client, _ = build_client()
    client.acting["id"] = OTHER_ID
    assert client.get("/api/v1/work/projects/FAB/items").status_code == 403

    client.acting["id"] = LEAD_ID
    members = client.post("/api/v1/work/projects/FAB/members", json={"username": "dev", "role": "viewer"}).json()
    assert {member["user"]["username"]: member["role"] for member in members} == {"mira": "admin", "dev": "viewer"}

    client.acting["id"] = OTHER_ID
    assert client.get("/api/v1/work/projects/FAB/items").status_code == 200
    denied = client.post("/api/v1/work/projects/FAB/items", json={"type": "Task", "title": "nope"})
    assert denied.status_code == 403

    client.acting["id"] = LEAD_ID
    client.patch(f"/api/v1/work/projects/FAB/members/{OTHER_ID}", json={"role": "member"})
    client.acting["id"] = OTHER_ID
    assert client.post("/api/v1/work/projects/FAB/items", json={"type": "Task", "title": "yes"}).status_code == 201
    assert client.patch("/api/v1/work/projects/FAB", json={"name": "Hijack"}).status_code == 403

    client.acting["id"] = LEAD_ID
    assert client.delete(f"/api/v1/work/projects/FAB/members/{LEAD_ID}").status_code == 400
    assert client.delete(f"/api/v1/work/projects/FAB/members/{OTHER_ID}").status_code == 204


def test_readers_cannot_comment_or_attach_but_assignees_can():
    client, _ = build_client()
    story = create(client, type="User Story", title="S")
    mine = create(client, type="Task", title="T", assigned_to="dev")
    client.post("/api/v1/work/projects/FAB/members", json={"username": "dev", "role": "viewer"})

    client.acting["id"] = OTHER_ID
    assert client.post(f"/api/v1/issues/{story['id']}/comments", json={"body": "hi"}).status_code == 403
    upload = client.post(f"/api/v1/issues/{story['id']}/attachments", files={"file": ("a.txt", b"x", "text/plain")})
    assert upload.status_code == 403
    # Their own assigned item stays editable, as with every other field.
    assert client.post(f"/api/v1/issues/{mine['id']}/comments", json={"body": "on it"}).status_code == 201

    client.acting["id"] = LEAD_ID
    assert client.post(f"/api/v1/issues/{story['id']}/comments", json={"body": "ok"}).status_code == 201
    assert len(client.get(f"/api/v1/issues/{story['id']}/comments").json()) == 1


def test_org_project_list_and_summary():
    client, _ = build_client()
    story = create(client, type="User Story", title="S")
    client.patch(f"/api/v1/work/items/{story['id']}", json={"state": "Closed"})
    create(client, type="Bug", title="B")
    projects = client.get("/api/v1/work/projects").json()
    assert projects[0]["work_item_count"] == 2 and projects[0]["open_count"] == 1
    summary = client.get("/api/v1/work/projects/FAB/summary").json()
    assert summary["completed_last_7_days"] == 1
    assert summary["by_type"] == {"User Story": {"Closed": 1}, "Bug": {"New": 1}}
    assert summary["current_sprint"] is not None


def test_migration_adds_columns_and_backfills_epic_links():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE issue_types (issue_type_id INTEGER PRIMARY KEY, name VARCHAR(50))"))
        conn.execute(text("CREATE TABLE issues (issue_id INTEGER PRIMARY KEY, issue_type_id INTEGER, summary VARCHAR(50))"))
        conn.execute(text("CREATE TABLE issue_links (link_id INTEGER PRIMARY KEY, issue_id_from INTEGER, issue_id_to INTEGER, link_type VARCHAR(50))"))
        conn.execute(text("INSERT INTO issue_types VALUES (1, 'Epic'), (2, 'Story')"))
        conn.execute(text("INSERT INTO issues VALUES (1, 1, 'epic'), (2, 2, 'story'), (3, 2, 'chained')"))
        conn.execute(text("INSERT INTO issue_links VALUES (1, 1, 2, 'parent-child'), (2, 2, 3, 'parent-child')"))
    run_migrations(engine)
    run_migrations(engine)  # idempotent
    columns = {column["name"] for column in inspect(engine).get_columns("issues")}
    assert {"parent_issue_id", "stack_rank", "iteration_id", "story_points"} <= columns
    with engine.connect() as conn:
        rows = dict(conn.execute(text("SELECT issue_id, parent_issue_id FROM issues")).fetchall())
    assert rows == {1: None, 2: 1, 3: None}, "only links from an epic become hierarchy"


def main() -> int:
    tests = [(name, fn) for name, fn in sorted(globals().items()) if name.startswith("test_") and callable(fn)]
    failures = []
    for name, fn in tests:
        try:
            fn()
        except Exception as exc:  # noqa: BLE001
            import traceback

            traceback.print_exc()
            failures.append((name, exc))
            print(f"FAIL  {name}: {type(exc).__name__}: {exc}")
        else:
            print(f"ok    {name}")
    print(f"\n{len(tests) - len(failures)}/{len(tests)} passed")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
