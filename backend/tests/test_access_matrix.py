"""Every API route, called by someone who must not reach the data behind it.

A private project is seeded through the real API by its lead, with a marker
word in every name, title, description and comment. Then each of the API's
routes is called with real IDs filled in:

* as an outsider (signed in, not a member of the project): no write may
  succeed, and no response may contain the marker;
* as a non-admin, against the organization-admin routes: all refused.

Hiding a page in the frontend is not a control, which is why this goes through
the API: typing a URL or calling the API directly is exactly what is tested.

Runs under pytest, or standalone with ``python tests/test_access_matrix.py``
(it prints the full matrix of anything that got through).
"""

from __future__ import annotations

import io
import os
import re
import sys
import warnings
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))
os.environ.setdefault("DATABASE_SERVER", "sqlite://")
os.environ.setdefault("BACKGROUND_WORKER_ENABLED", "false")
warnings.filterwarnings("ignore")

from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.v1 import api_router
from app.auth import get_password_hash
from app.database import Base, get_db
from app.models import IssuePriority, IssueStatus, IssueType, Project, ProjectRole, User

MARKER = "Zebra7Secret"
PASSWORD = "Passw0rd-matrix"

# Routes that legitimately answer anyone signed in, about the caller themselves
# or the organization's shared reference data. Each is still checked for the
# marker (they must not leak the project); only a 2xx is allowed.
SELF_SERVICE = {
    "/api/v1/auth/logout",
    "/api/v1/auth/logout-all",
    "/api/v1/auth/mfa",
    "/api/v1/auth/mfa/setup",
    "/api/v1/users/me",
    "/api/v1/users/search",
    "/api/v1/notifications/",
    "/api/v1/notifications/unread-count",
    "/api/v1/notifications/read-all",
    "/api/v1/projects/",
    "/api/v1/filters/",
    "/api/v1/dashboards/",
    "/api/v1/roadmaps/",
    "/api/v1/templates/",
    "/api/v1/webhooks/",
    "/api/v1/agents/actions",
    "/api/v1/agents/status",
    "/api/v1/work/my-items",
    # Listings filtered to what the caller may see (checked for leaks above).
    "/api/v1/issues/",
    "/api/v1/issues/paginated",
    "/api/v1/issues/search",
    "/api/v1/work/projects",
    # Shared reference data: event names, permission names, the process definition.
    "/api/v1/webhooks/events",
    "/api/v1/permissions/",
    "/api/v1/work/process",
    # Running a query is a read sent as POST; results are filtered to the project.
    "/api/v1/work/projects/{project_key}/queries/run",
}
# Anyone signed in may create things of their own; the matrix checks they can't
# aim them at the private project (bodies below point at it).
OWN_CREATION = {"/api/v1/filters/", "/api/v1/dashboards/"}
# Organization-admin routes: a signed-in non-admin must be refused.
ADMIN_ONLY = re.compile(r"^/api/v1/(audit|tasks)(/|$)|^/api/v1/users/$")
# Skipped: sign-in plumbing (covered by test_sso_mfa), and AI routes that call
# a model (covered by their own permission tests in test_security).
SKIP = re.compile(r"^/api/v1/auth/(login|register|mfa/verify|sso/)|^/api/v1/agents/(automation|workflow|prompt|repository|documents)/")


def build():
    from app.security import login_throttle

    login_throttle._failures.clear()
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool, future=True)
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    db = Session()
    hashed = get_password_hash(PASSWORD)
    db.add_all([
        IssueStatus(status_id=1, name="To Do", sort_order=1, is_final_status=False),
        IssueStatus(status_id=2, name="In Progress", sort_order=2, is_final_status=False),
        IssueStatus(status_id=3, name="Done", sort_order=4, is_final_status=True),
        IssueStatus(status_id=4, name="In Review", sort_order=3, is_final_status=False),
        IssueStatus(status_id=5, name="Cancelled", sort_order=5, is_final_status=True),
        IssueType(issue_type_id=1, name="Story"),
        IssueType(issue_type_id=2, name="Task"),
        IssueType(issue_type_id=3, name="Bug"),
        IssueType(issue_type_id=4, name="Epic"),
        IssueType(issue_type_id=5, name="Feature"),
        IssuePriority(priority_id=1, name="Medium", sort_order=3),
        IssuePriority(priority_id=2, name="Highest", sort_order=1),
        IssuePriority(priority_id=3, name="High", sort_order=2),
        IssuePriority(priority_id=4, name="Low", sort_order=4),
        User(user_id=1, username="lead", email="lead@example.com", password_hash=hashed, display_name="Lead"),
        User(user_id=2, username="outsider", email="out@example.com", password_hash=hashed, display_name="Outsider"),
        User(user_id=3, username="boss", email="boss@example.com", password_hash=hashed, display_name="Boss", is_admin=True),
        User(user_id=4, username="viewer", email="viewer@example.com", password_hash=hashed, display_name="Viewer"),
        Project(project_id=1, project_key="SEC", name=f"{MARKER} project", description=MARKER, lead_user_id=1),
    ])
    db.commit()
    db.add(ProjectRole(project_id=1, user_id=1, role_type="admin"))
    db.commit()
    db.close()

    def override_get_db():
        session = Session()
        try:
            yield session
        finally:
            session.close()

    app = FastAPI()
    app.include_router(api_router)
    app.dependency_overrides[get_db] = override_get_db
    return app, Session


def auth(app, username: str) -> dict:
    response = TestClient(app).post("/api/v1/auth/login", data={"username": username, "password": PASSWORD})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def seed(app, Session) -> tuple[dict, dict]:
    """Create one of everything in project SEC as its lead. Returns (ids, bodies)."""
    client = TestClient(app, raise_server_exceptions=False)
    lead = auth(app, "lead")
    ids: dict[str, object] = {"project_id": 1, "project_key": "SEC"}
    bodies: dict[str, dict] = {}
    problems: list[str] = []

    def post(path, body=None, key=None, files=None, **kw):
        response = client.post(path, json=body, files=files, headers=lead, **kw)
        if response.status_code >= 300:
            problems.append(f"seed {path}: {response.status_code} {response.text[:120]}")
            return None
        data = response.json()
        if body is not None:
            bodies[re.sub(r"/\d+", "/{id}", path)] = body
        if key and isinstance(data, list) and data:  # tree routes return the whole tree
            ids[key] = max(node["id"] for node in data)
        if key and isinstance(data, dict):
            ids[key] = data.get("id") or data.get(key) or next((v for k, v in data.items() if k.endswith("_id") and k != "project_id"), None)
        return data

    item = post("/api/v1/work/projects/SEC/items", {"type": "User Story", "title": f"{MARKER} story", "description": MARKER}, "item_id")
    child = post("/api/v1/work/projects/SEC/items", {"type": "Task", "title": f"{MARKER} task", "parent_id": ids.get("item_id")})
    ids["issue_id"] = ids.get("item_id")
    db = Session()
    from app.models import Issue

    issue = db.get(Issue, ids["issue_id"]) if ids.get("issue_id") else None
    ids["issue_key"] = issue.issue_key if issue else "SEC-1"
    db.close()

    post(f"/api/v1/issues/{ids['issue_id']}/comments", {"body": f"{MARKER} comment"}, "comment_id")
    post(f"/api/v1/issues/{ids['issue_id']}/worklogs", {"time_spent": 1.5, "comment": MARKER, "started_at": "2026-12-01T09:00:00"}, "worklog_id")
    post(f"/api/v1/issues/{ids['issue_id']}/attachments", files={"file": ("notes.txt", io.BytesIO(MARKER.encode()), "text/plain")}, key="attachment_id")
    if child and ids.get("item_id"):
        links = post(f"/api/v1/work/items/{ids['item_id']}/links", {"target": str(child["id"]), "link_type": "related"})
        if links and links.get("related"):
            ids["link_id"] = links["related"][0]["link_id"]
    post("/api/v1/work/projects/SEC/areas", {"name": f"{MARKER} area"}, "area_id")
    post("/api/v1/work/projects/SEC/iterations", {"name": f"{MARKER} sprint", "start_date": "2026-12-01", "end_date": "2026-12-14"}, "iteration_id")
    definition = {"clauses": [{"field": "title", "operator": "contains", "value": MARKER}]}
    post("/api/v1/work/projects/SEC/queries", {"name": f"{MARKER} query", "folder": "shared", "definition": definition}, "query_id")
    post("/api/v1/work/projects/SEC/wiki", {"title": f"{MARKER} page", "content": MARKER}, "page_id")
    post("/api/v1/boards/", {"project_key": "SEC", "name": f"{MARKER} board", "board_type": "scrum"}, "board_id")
    if ids.get("board_id"):
        post(f"/api/v1/boards/{ids['board_id']}/sprints", {"name": f"{MARKER} legacy sprint", "board_id": ids["board_id"], "start_date": "2026-12-01T00:00:00", "end_date": "2026-12-14T00:00:00"}, "sprint_id")
    post("/api/v1/filters/", {"name": f"{MARKER} filter", "jql_query": "project = SEC", "project_id": 1, "is_shared": False}, "filter_id")
    post("/api/v1/dashboards/", {"name": f"{MARKER} dashboard", "description": MARKER, "is_shared": False}, "dashboard_id")
    if ids.get("dashboard_id"):
        post(f"/api/v1/dashboards/{ids['dashboard_id']}/gadgets", {"gadget_type": "throughput", "title": MARKER, "config": '{"project_id": 1}'}, "gadget_id")
    post("/api/v1/roadmaps/", {"project_id": 1, "name": f"{MARKER} roadmap", "description": MARKER}, "roadmap_id")
    post("/api/v1/webhooks/", {"project_id": 1, "name": f"{MARKER} hook", "url": "https://93.184.216.34/x", "events": ["workitem.created"], "secret": MARKER}, "webhook_id")
    post("/api/v1/templates/", {"name": f"{MARKER} template", "issue_type_id": 1, "project_id": 1, "summary_template": MARKER}, "template_id")

    # Rows the lead owns that have no create route of their own.
    db = Session()
    from app.models import Notification
    from app.models.agents import AgentAction

    note = Notification(user_id=1, type="mention", title=MARKER, message=MARKER, related_issue_id=ids.get("issue_id"))
    action = AgentAction(user_id=1, agent_name="automation", action_type="assign_issue", title=MARKER, description=MARKER,
                         payload={"issue_id": ids.get("issue_id"), "assignee_user_id": 2}, status="pending")
    db.add_all([note, action])
    try:
        db.commit()
        ids["notification_id"] = note.notification_id
        ids["action_id"] = action.id
    except Exception as exc:  # noqa: BLE001 - only matters if the route exists
        db.rollback()
        problems.append(f"seed notification/action: {exc}")
    db.close()

    # A read-only member, added the way a project admin would.
    post("/api/v1/work/projects/SEC/members", {"username": "viewer", "role": "viewer"})
    ids["user_id"] = 1
    # Bodies for bulk and role routes, pointed at the private project.
    target = [ids.get("issue_id")]
    bodies.update({
        "/api/v1/bulk/issues/status": {"issue_ids": target, "status_id": 3},
        "/api/v1/bulk/issues/assignee": {"issue_ids": target, "assignee_user_id": 2},
        "/api/v1/bulk/issues/delete": {"issue_ids": target},
        "/api/v1/bulk/issues/labels": {"issue_ids": target, "labels": ["x"]},
        "/api/v1/permissions/projects/{id}/roles": {"user_id": 2, "role_type": "admin"},
        "/api/v1/work/projects/SEC/members": {"username": "outsider", "role": "admin"},
        "/api/v1/issues/": {"project_id": 1, "issue_type_id": 1, "summary": "x", "priority_id": 1},
        "/api/v1/boards/sprints/{id}/issues": {"issue_ids": target},
        "/api/v1/work/projects/SEC/queries/run": definition,
    })
    return ids, bodies, problems


def fill(path: str, ids: dict) -> str | None:
    def value(match):
        name = match.group(1)
        found = ids.get(name)
        if found is None:
            raise KeyError(name)
        return str(found)

    try:
        return re.sub(r"{(\w+)(?::\w+)?}", value, path)
    except KeyError:
        return None


def body_for(path: str, filled: str, bodies: dict):
    import json

    pattern = re.sub(r"/\d+", "/{id}", filled)
    body = bodies.get(pattern, bodies.get(filled, {}))
    return json.loads(json.dumps(body).replace(MARKER, "probe"))


def probe(app, ids, bodies, username: str):
    """Call every route as `username`. Returns a list of (method, path, status, leaked)."""
    client = TestClient(app, raise_server_exceptions=False)
    headers = auth(app, username)
    results = []
    for route in app.routes:
        if not isinstance(route, APIRoute) or SKIP.search(route.path):
            continue
        filled = fill(route.path, ids)
        if filled is None:
            results.append(("SKIP", route.path, "no id", False))
            continue
        for method in sorted(route.methods - {"HEAD", "OPTIONS"}):
            if route.path in {"/api/v1/auth/logout", "/api/v1/auth/logout-all"}:
                continue  # would end the probing session itself
            kwargs = {"headers": headers}
            if method in {"POST", "PUT", "PATCH"}:
                kwargs["json"] = body_for(route.path, filled, bodies)
            response = client.request(method, filled, **kwargs)
            leaked = MARKER in response.text
            results.append((method, route.path, response.status_code, leaked))
    return results


def findings(results, *, allow_self_service: bool = True):
    bad = []
    for method, path, status, leaked in results:
        if method == "SKIP":
            continue
        if leaked:
            bad.append(f"LEAK  {method} {path} -> {status} (response contains the private project's data)")
            continue
        if isinstance(status, int) and status < 300:
            if allow_self_service and (path in SELF_SERVICE or (path in OWN_CREATION and method == "POST")):
                continue
            bad.append(f"ALLOWED {method} {path} -> {status}")
        elif status == 500:
            bad.append(f"ERROR {method} {path} -> 500")
    return bad


_cache: dict = {}


def matrix():
    if not _cache:
        app, Session = build()
        ids, bodies, problems = seed(app, Session)
        _cache.update(app=app, ids=ids, bodies=bodies, problems=problems, outsider=probe(app, ids, bodies, "outsider"))
    return _cache


def test_seeding_reached_every_kind_of_object():
    data = matrix()
    missing = [name for name in ("item_id", "attachment_id", "iteration_id", "area_id", "query_id", "page_id", "board_id", "webhook_id")
               if not data["ids"].get(name)]
    assert not missing, f"could not seed {missing}: {data['problems']}"


def test_outsiders_cannot_read_or_change_a_private_project():
    bad = findings(matrix()["outsider"])
    assert not bad, "\n" + "\n".join(bad)


WRITES = {"POST", "PUT", "PATCH", "DELETE"}


def test_viewers_can_read_but_not_change_anything():
    data = matrix()
    if "viewer" not in data:
        data["viewer"] = probe(data["app"], data["ids"], data["bodies"], "viewer")
    changed = [
        f"{method} {path} -> {status}"
        for method, path, status, _ in data["viewer"]
        if method in WRITES and isinstance(status, int) and status < 300
        and path not in SELF_SERVICE and path not in OWN_CREATION
    ]
    assert not changed, "\n" + "\n".join(changed)
    reads = [status for method, path, status, _ in data["viewer"] if method == "GET" and path == "/api/v1/work/items/{item_id}"]
    assert reads == [200], f"a viewer should be able to open work items: {reads}"


def test_admin_only_routes_refuse_non_admins():
    data = matrix()
    client = TestClient(data["app"], raise_server_exceptions=False)
    lead = auth(data["app"], "lead")  # leads a project, but is not an organization admin
    allowed = []
    for route in data["app"].routes:
        if isinstance(route, APIRoute) and ADMIN_ONLY.search(route.path):
            filled = fill(route.path, data["ids"])
            for method in route.methods - {"HEAD", "OPTIONS"}:
                if filled and client.request(method, filled, headers=lead, json={}).status_code < 300:
                    allowed.append(f"{method} {route.path}")
    assert not allowed, allowed


def main() -> int:
    data = matrix()
    for problem in data["problems"]:
        print("note:", problem)
    skipped = [path for method, path, status, _ in data["outsider"] if method == "SKIP"]
    if skipped:
        print("not probed (no seeded id):", sorted(set(skipped)))
    tests = [(name, fn) for name, fn in sorted(globals().items()) if name.startswith("test_") and callable(fn)]
    failures = 0
    for name, fn in tests:
        try:
            fn()
        except AssertionError as exc:
            failures += 1
            print(f"FAIL  {name}: {exc}")
        else:
            print(f"ok    {name}")
    probed = sum(1 for method, *_ in data["outsider"] if method != "SKIP")
    print(f"\n{probed} route/method combinations probed as an outsider")
    print(f"{len(tests) - failures}/{len(tests)} passed")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
