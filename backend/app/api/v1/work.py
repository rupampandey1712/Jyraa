"""Azure DevOps style work tracking API.

Everything here is scoped to a project by its key, the way every ADO URL carries
the project name: work items, backlogs, sprints (iterations), areas, capacity,
queries, the wiki and project membership.
"""

from __future__ import annotations

import json
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session, joinedload, selectinload

from app import crud
from app.api.v1.access_control import require_issue_permission, require_project_access, require_project_permission
from app.api.v1.dependencies import get_current_user
from app.database import get_db
from app.models import (
    AreaPath,
    Issue,
    IssueHistory,
    IssueLink,
    IssuePriority,
    IssueStatus,
    IssueType,
    Iteration,
    IterationCapacity,
    Project,
    ProjectRole,
    User,
    WikiPage,
    WorkItemQuery,
)
from app.services import work_tracking as wt
from app.services.permission_service import (
    add_role_permission,
    assign_project_role,
    has_admin_permissions,
    visible_project_ids,
)

router = APIRouter(prefix="/work", tags=["work tracking"])

ROLE_PERMISSIONS = {
    "admin": [
        "project.admin", "project.read", "issue.create", "issue.update", "issue.delete",
        "sprint.manage", "roadmap.manage", "webhook.manage", "template.manage", "dashboard.manage",
    ],
    "member": [
        "project.read", "issue.create", "issue.update", "issue.delete",
        "sprint.manage", "roadmap.manage", "dashboard.manage",
    ],
    "viewer": ["project.read"],
}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _project(db: Session, project_key: str, user: User) -> Project:
    project = crud.project.get_by_key(db, project_key=project_key)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    require_project_access(db, user, project.project_id)
    return project


def _item_query(db: Session):
    return db.query(Issue).options(
        joinedload(Issue.issue_type),
        joinedload(Issue.status),
        joinedload(Issue.priority),
        joinedload(Issue.assignee),
        joinedload(Issue.reporter),
        joinedload(Issue.parent),
        selectinload(Issue.labels),
    )


def _load_item(db: Session, item_id: int, user: User) -> tuple[Issue, Project]:
    issue = _item_query(db).filter(Issue.issue_id == item_id).first()
    if issue is None:
        raise HTTPException(status_code=404, detail="Work item not found")
    project = db.query(Project).filter(Project.project_id == issue.project_id).first()
    require_project_access_or_owner(db, user, issue)
    return issue, project


def require_project_access_or_owner(db: Session, user: User, issue: Issue) -> None:
    if user.user_id in {issue.assignee_user_id, issue.reporter_user_id}:
        return
    require_project_access(db, user, issue.project_id)


def _lookup(db: Session, model, name: str):
    row = db.query(model).filter(model.name == name).first()
    if row is None:
        raise HTTPException(status_code=500, detail=f"Reference value '{name}' is missing from {model.__tablename__}")
    return row


def _decimal(value: Optional[float]) -> Optional[Decimal]:
    if value is None:
        return None
    return Decimal(str(round(float(value), 2)))


def _user_by_name(db: Session, username: Optional[str]) -> Optional[User]:
    if not username:
        return None
    user = crud.user.get_by_username(db, username=username)
    if user is None:
        raise HTTPException(status_code=400, detail=f"User '{username}' not found")
    return user


def _check_node(db: Session, model, node_id: Optional[int], project: Project, label: str):
    if node_id is None:
        return None
    pk = model.area_id if model is AreaPath else model.iteration_id
    node = db.query(model).filter(pk == node_id, model.project_id == project.project_id).first()
    if node is None:
        raise HTTPException(status_code=400, detail=f"{label} does not belong to this project")
    return node


def _write_history(db: Session, issue: Issue, user: User, before: dict, after: dict) -> None:
    for field_name in wt.TRACKED_FIELDS:
        if before.get(field_name) != after.get(field_name):
            db.add(
                IssueHistory(
                    issue_id=issue.issue_id,
                    user_id=user.user_id,
                    field_name=field_name,
                    old_value=before.get(field_name),
                    new_value=after.get(field_name),
                )
            )


def _apply_state(db: Session, issue: Issue, work_item_type: str, state: str, reason: Optional[str] = None) -> None:
    allowed = wt.STATES_BY_TYPE.get(work_item_type, [])
    if state not in allowed:
        raise HTTPException(status_code=400, detail=f"'{state}' is not a valid state for a {work_item_type}")
    previous = wt.ado_state(issue) if issue.status else None
    issue.status_id = _lookup(db, IssueStatus, wt.STATE_TO_STORAGE[state]).status_id
    if previous != state or reason:
        issue.reason = reason or wt.default_reason(work_item_type, state)
    if state == "Closed":
        if previous != "Closed" or issue.closed_at is None:
            issue.closed_at = datetime.utcnow()
    else:
        issue.closed_at = None


def _next_key(db: Session, project: Project) -> str:
    from app.api.v1.issues import generate_issue_key

    return generate_issue_key(db, project.project_key, project.project_id)


def _queue_assignment(issue: Issue) -> None:
    try:
        from app.api.v1.issues import queue_issue_assignment

        queue_issue_assignment(issue)
    except Exception:
        pass


def _serialize_one(db: Session, issue: Issue, project: Project) -> dict[str, Any]:
    context = wt.load_context(db, project)
    return wt.serialize_work_item(issue, context)


def _emit(db: Session, project: Project, event: str, item: dict[str, Any]) -> None:
    from app.services.webhook_service import emit_event

    emit_event(db, project.project_id, event, item)


# ---------------------------------------------------------------------------
# Process and organization
# ---------------------------------------------------------------------------


@router.get("/process")
def get_process(current_user: User = Depends(get_current_user)) -> dict[str, Any]:
    return wt.process_definition()


@router.get("/projects")
def list_projects(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)) -> list[dict[str, Any]]:
    """Projects for the organization home page, with a little activity summary."""
    allowed = visible_project_ids(db, current_user)
    if not allowed:
        return []
    projects = db.query(Project).filter(Project.project_id.in_(allowed)).order_by(Project.name).all()
    done_statuses = {
        row.status_id for row in db.query(IssueStatus).filter(IssueStatus.is_final_status == True).all()  # noqa: E712 - SQL Server has no IS TRUE
    }
    issues = db.query(Issue.project_id, Issue.status_id, Issue.updated_at).filter(Issue.project_id.in_(allowed)).all()
    totals: Counter = Counter()
    open_counts: Counter = Counter()
    last_changed: dict[int, datetime] = {}
    for project_id, status_id, updated_at in issues:
        totals[project_id] += 1
        if status_id not in done_statuses:
            open_counts[project_id] += 1
        if updated_at and (project_id not in last_changed or updated_at > last_changed[project_id]):
            last_changed[project_id] = updated_at
    members: Counter = Counter(
        row[0] for row in db.query(ProjectRole.project_id).filter(ProjectRole.project_id.in_(allowed)).all()
    )
    return [
        {
            "project_id": project.project_id,
            "project_key": project.project_key,
            "name": project.name,
            "description": project.description,
            "is_archived": project.is_archived,
            "created_at": project.created_at,
            "work_item_count": totals[project.project_id],
            "open_count": open_counts[project.project_id],
            "member_count": members[project.project_id],
            "last_changed": last_changed.get(project.project_id) or project.updated_at,
        }
        for project in projects
    ]


class ProjectSettingsUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    description: Optional[str] = None
    is_archived: Optional[bool] = None


@router.get("/projects/{project_key}")
def get_project(project_key: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    from app.services.permission_service import get_user_permissions

    permissions = set(get_user_permissions(db, current_user.user_id, project.project_id))
    is_admin = has_admin_permissions(current_user) or project.lead_user_id == current_user.user_id
    return {
        "project_id": project.project_id,
        "project_key": project.project_key,
        "name": project.name,
        "description": project.description,
        "is_archived": project.is_archived,
        "lead": wt._person(project.lead),
        "created_at": project.created_at,
        "can_admin": is_admin or "project.admin" in permissions,
        "can_edit": is_admin or "issue.update" in permissions or "issue.create" in permissions,
    }


@router.patch("/projects/{project_key}")
def update_project_settings(
    project_key: str,
    payload: ProjectSettingsUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    project = _project(db, project_key, current_user)
    require_project_permission(db, current_user, project.project_id, "project.admin")
    data = payload.model_dump(exclude_unset=True)
    renamed = "name" in data and data["name"] != project.name
    for key, value in data.items():
        setattr(project, key, value)
    if renamed:
        # The root area and iteration carry the project name, as in ADO.
        for model in (AreaPath, Iteration):
            root = db.query(model).filter(model.project_id == project.project_id, model.parent_id.is_(None)).first()
            if root is not None:
                root.name = project.name
    db.commit()
    return get_project(project_key, db, current_user)


@router.get("/projects/{project_key}/summary")
def project_summary(project_key: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    context = wt.load_context(db, project, with_counts=False)
    issues = _item_query(db).filter(Issue.project_id == project.project_id).all()
    items = [wt.serialize_work_item(issue, context) for issue in issues]
    week_ago = datetime.utcnow() - timedelta(days=7)
    by_type: dict[str, Counter] = defaultdict(Counter)
    for item in items:
        by_type[item["type"]][item["state"]] += 1
    iterations = db.query(Iteration).filter(Iteration.project_id == project.project_id).all()
    current = wt.current_iteration(iterations)
    sprint = None
    if current is not None:
        sprint_items = [item for item in items if item["iteration_id"] == current.iteration_id]
        sprint = {
            **wt.serialize_iteration(current, context.iteration_paths),
            "item_count": len(sprint_items),
            "completed_count": sum(1 for item in sprint_items if item["state"] in ("Closed", "Removed")),
            "remaining_work": round(sum(item["remaining_work"] or 0 for item in sprint_items if item["type"] == "Task"), 2),
            "working_days_left": wt.working_days_left(current.start_date, current.end_date),
        }
    recent = sorted(items, key=lambda item: item["changed_at"] or datetime.min, reverse=True)[:8]
    return {
        "total": len(items),
        "created_last_7_days": sum(1 for item in items if item["created_at"] and item["created_at"] >= week_ago),
        "completed_last_7_days": sum(
            1 for item in items if item["closed_at"] and item["closed_at"] >= week_ago
        ),
        "active": sum(1 for item in items if item["state"] == "Active"),
        "by_type": {name: dict(counts) for name, counts in by_type.items()},
        "current_sprint": sprint,
        "recent": recent,
        "members": list_members(project_key, db, current_user),
    }


# ---------------------------------------------------------------------------
# Work items
# ---------------------------------------------------------------------------


class WorkItemFields(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=500)
    description: Optional[str] = None
    state: Optional[str] = None
    reason: Optional[str] = Field(None, max_length=100)
    assigned_to: Optional[str] = None
    priority: Optional[int] = Field(None, ge=1, le=4)
    story_points: Optional[float] = Field(None, ge=0)
    original_estimate: Optional[float] = Field(None, ge=0)
    remaining_work: Optional[float] = Field(None, ge=0)
    completed_work: Optional[float] = Field(None, ge=0)
    activity: Optional[str] = None
    value_area: Optional[str] = None
    risk: Optional[str] = None
    severity: Optional[str] = None
    acceptance_criteria: Optional[str] = None
    repro_steps: Optional[str] = None
    tags: Optional[list[str]] = None
    area_id: Optional[int] = None
    iteration_id: Optional[int] = None
    parent_id: Optional[int] = None
    start_date: Optional[date] = None
    target_date: Optional[date] = None
    due_date: Optional[date] = None


class WorkItemCreate(WorkItemFields):
    type: Literal["Epic", "Feature", "User Story", "Bug", "Task"]
    title: str = Field(..., min_length=1, max_length=500)
    position: Literal["top", "bottom"] = "bottom"


class WorkItemUpdate(WorkItemFields):
    type: Optional[Literal["Epic", "Feature", "User Story", "Bug", "Task"]] = None
    # The revision the client last saw. When it no longer matches, someone else
    # saved in between and this save is refused instead of overwriting them.
    rev: Optional[int] = None


def _apply_fields(
    db: Session,
    issue: Issue,
    project: Project,
    work_item_type: str,
    data: dict[str, Any],
) -> None:
    simple = {
        "title": "summary",
        "description": "description",
        "activity": "activity",
        "value_area": "value_area",
        "risk": "risk",
        "severity": "severity",
        "acceptance_criteria": "acceptance_criteria",
        "repro_steps": "repro_steps",
        "start_date": "start_date",
        "target_date": "target_date",
        "due_date": "due_date",
    }
    for key, attribute in simple.items():
        if key in data:
            value = data[key]
            if isinstance(value, str) and key != "description":
                value = value.strip() or None
            if key == "title":
                if not value:
                    raise HTTPException(status_code=400, detail="Title cannot be empty")
            setattr(issue, attribute, value)

    if "assigned_to" in data:
        assignee = _user_by_name(db, data["assigned_to"])
        issue.assignee_user_id = assignee.user_id if assignee else None
    if "priority" in data:
        issue.priority_id = (
            _lookup(db, IssuePriority, wt.PRIORITY_TO_STORAGE[data["priority"]]).priority_id
            if data["priority"]
            else None
        )
    if "story_points" in data:
        issue.story_points = _decimal(data["story_points"])
    if "original_estimate" in data:
        issue.original_estimate = _decimal(data["original_estimate"])
        if issue.remaining_estimate is None and "remaining_work" not in data:
            issue.remaining_estimate = _decimal(data["original_estimate"])
    if "remaining_work" in data:
        issue.remaining_estimate = _decimal(data["remaining_work"])
    if "completed_work" in data:
        issue.time_spent = _decimal(data["completed_work"] or 0)
    if "tags" in data:
        names = sorted({tag.strip() for tag in (data["tags"] or []) if tag and tag.strip()})
        issue.labels = [crud.label.get_or_create(db, name=name[:100]) for name in names]
    if "area_id" in data:
        _check_node(db, AreaPath, data["area_id"], project, "Area")
        issue.area_id = data["area_id"]
    if "iteration_id" in data:
        _check_node(db, Iteration, data["iteration_id"], project, "Iteration")
        issue.iteration_id = data["iteration_id"]
    if "parent_id" in data:
        parent = None
        if data["parent_id"] is not None:
            parent = _item_query(db).filter(Issue.issue_id == data["parent_id"]).first()
            if parent is None:
                raise HTTPException(status_code=400, detail="Parent work item not found")
            if parent.project_id != project.project_id:
                raise HTTPException(status_code=400, detail="Parent must be in the same project")
        error = wt.validate_parent(work_item_type, parent, issue if issue.issue_id else None)
        if error:
            raise HTTPException(status_code=400, detail=error)
        issue.parent_issue_id = parent.issue_id if parent else None
        issue.parent = parent


@router.get("/projects/{project_key}/items")
def list_work_items(
    project_key: str,
    types: Optional[str] = Query(None, description="Comma separated work item types"),
    states: Optional[str] = Query(None, description="Comma separated states"),
    assigned_to: Optional[str] = None,
    iteration_id: Optional[int] = None,
    area_id: Optional[int] = None,
    under: bool = True,
    parent_id: Optional[int] = None,
    q: Optional[str] = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[dict[str, Any]]:
    project = _project(db, project_key, current_user)
    context = wt.load_context(db, project)
    query = _item_query(db).filter(Issue.project_id == project.project_id)

    if types:
        stored = [wt.TYPE_TO_STORAGE.get(name.strip(), name.strip()) for name in types.split(",") if name.strip()]
        if "Task" in stored:
            stored.append("Subtask")
        query = query.join(IssueType, Issue.issue_type_id == IssueType.issue_type_id).filter(IssueType.name.in_(stored))
    if states:
        stored_states = [wt.STATE_TO_STORAGE.get(name.strip(), name.strip()) for name in states.split(",") if name.strip()]
        query = query.join(IssueStatus, Issue.status_id == IssueStatus.status_id).filter(IssueStatus.name.in_(stored_states))
    if assigned_to:
        if assigned_to == "@me":
            query = query.filter(Issue.assignee_user_id == current_user.user_id)
        else:
            user = _user_by_name(db, assigned_to)
            query = query.filter(Issue.assignee_user_id == user.user_id)
    if parent_id is not None:
        query = query.filter(Issue.parent_issue_id == parent_id)
    if q:
        like = f"%{q.strip()}%"
        query = query.filter((Issue.summary.ilike(like)) | (Issue.issue_key.ilike(like)))

    items = [wt.serialize_work_item(issue, context) for issue in query.all()]

    if iteration_id is not None:
        nodes = db.query(Iteration).filter(Iteration.project_id == project.project_id).all()
        wanted = wt.descendants(nodes, "iteration_id", iteration_id) if under else {iteration_id}
        items = [item for item in items if item["iteration_id"] in wanted]
    if area_id is not None:
        nodes = db.query(AreaPath).filter(AreaPath.project_id == project.project_id).all()
        wanted = wt.descendants(nodes, "area_id", area_id) if under else {area_id}
        items = [item for item in items if item["area_id"] in wanted]

    items.sort(key=lambda item: (item["stack_rank"], item["id"]))
    return items


@router.post("/projects/{project_key}/items", status_code=status.HTTP_201_CREATED)
def create_work_item(
    project_key: str,
    payload: WorkItemCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    project = _project(db, project_key, current_user)
    require_project_permission(db, current_user, project.project_id, "issue.create")
    context = wt.load_context(db, project, with_counts=False)

    issue_type = _lookup(db, IssueType, wt.TYPE_TO_STORAGE[payload.type])
    data = payload.model_dump(exclude_unset=True, exclude={"type", "position", "state", "reason"})

    issue = Issue(
        issue_key=_next_key(db, project),
        project_id=project.project_id,
        issue_type_id=issue_type.issue_type_id,
        summary=payload.title.strip(),
        reporter_user_id=current_user.user_id,
        time_spent=Decimal("0"),
    )
    issue.issue_type = issue_type
    if "priority" not in data and payload.type != "Task":
        data["priority"] = 2
    _apply_fields(db, issue, project, payload.type, data)

    # Children inherit classification from their parent unless told otherwise.
    if issue.parent is not None:
        if "area_id" not in data:
            issue.area_id = issue.parent.area_id
        if "iteration_id" not in data:
            issue.iteration_id = issue.parent.iteration_id
    if issue.area_id is None:
        issue.area_id = context.root_area_id
    if issue.iteration_id is None:
        issue.iteration_id = context.root_iteration_id

    _apply_state(db, issue, payload.type, payload.state or "New", payload.reason)

    ranks = db.query(Issue.stack_rank).filter(Issue.project_id == project.project_id, Issue.stack_rank.isnot(None))
    if payload.position == "top":
        lowest = min((row[0] for row in ranks.all()), default=1.0)
        issue.stack_rank = lowest - 1.0
    else:
        highest = max((row[0] for row in ranks.all()), default=0.0)
        issue.stack_rank = highest + 1.0

    db.add(issue)
    db.commit()
    db.refresh(issue)
    if issue.assignee_user_id:
        _queue_assignment(issue)
    issue = _item_query(db).filter(Issue.issue_id == issue.issue_id).first()
    result = _serialize_one(db, issue, project)
    _emit(db, project, "workitem.created", result)
    return result


@router.get("/items/{item_id}")
def get_work_item(item_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    issue, project = _load_item(db, item_id, current_user)
    return _serialize_one(db, issue, project)


@router.patch("/items/{item_id}")
def update_work_item(
    item_id: int,
    payload: WorkItemUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    issue, project = _load_item(db, item_id, current_user)
    require_issue_permission(db, current_user, issue, "issue.update")
    if payload.rev is not None and payload.rev != issue.rev:
        raise HTTPException(
            status_code=409,
            detail=f"{wt.ado_type(issue)} {issue.issue_id} was changed by someone else since you opened it "
            f"(revision {payload.rev} → {issue.rev}). Refresh to see their changes, then make yours again.",
        )
    context = wt.load_context(db, project, with_counts=False)
    before = wt.snapshot(issue, context)
    old_assignee = issue.assignee_user_id

    data = payload.model_dump(exclude_unset=True)
    data.pop("rev", None)
    work_item_type = data.pop("type", None) or wt.ado_type(issue)
    if work_item_type != wt.ado_type(issue):
        issue_type = _lookup(db, IssueType, wt.TYPE_TO_STORAGE[work_item_type])
        error = wt.validate_parent(work_item_type, issue.parent)
        if error and "parent_id" not in data:
            raise HTTPException(status_code=400, detail=f"{error}. Change or remove the parent first.")
        issue.issue_type_id = issue_type.issue_type_id
        issue.issue_type = issue_type
        if wt.ado_state(issue) not in wt.STATES_BY_TYPE[work_item_type] and "state" not in data:
            data["state"] = "New"

    state = data.pop("state", None)
    reason = data.pop("reason", None)
    _apply_fields(db, issue, project, work_item_type, data)
    if state:
        _apply_state(db, issue, work_item_type, state, reason)
    elif reason:
        issue.reason = reason

    db.flush()
    db.refresh(issue)
    _write_history(db, issue, current_user, before, wt.snapshot(issue, context))
    db.commit()
    if issue.assignee_user_id and issue.assignee_user_id != old_assignee:
        _queue_assignment(issue)
    issue = _item_query(db).filter(Issue.issue_id == item_id).first()
    result = _serialize_one(db, issue, project)
    _emit(db, project, "workitem.updated", result)
    return result


@router.delete("/items/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_work_item(item_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    issue, project = _load_item(db, item_id, current_user)
    require_project_permission(db, current_user, project.project_id, "issue.delete")
    snapshot = _serialize_one(db, issue, project)
    wt.soft_delete(issue, current_user.user_id)
    db.commit()
    _emit(db, project, "workitem.deleted", snapshot)
    return None


def _deleted_item(db: Session, item_id: int, user: User) -> tuple[Issue, Project]:
    issue = (
        _item_query(db)
        .execution_options(include_deleted=True)
        .filter(Issue.issue_id == item_id, Issue.deleted_at.isnot(None))
        .first()
    )
    if issue is None:
        raise HTTPException(status_code=404, detail="Work item is not in the recycle bin")
    project = db.query(Project).filter(Project.project_id == issue.project_id).first()
    require_project_permission(db, user, project.project_id, "issue.delete")
    return issue, project


@router.get("/projects/{project_key}/recycle-bin")
def recycle_bin(project_key: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    context = wt.load_context(db, project, with_counts=False)
    rows = (
        _item_query(db)
        .execution_options(include_deleted=True)
        .filter(Issue.project_id == project.project_id, Issue.deleted_at.isnot(None))
        .order_by(Issue.deleted_at.desc())
        .all()
    )
    deleters = {u.user_id: u for u in db.query(User).filter(User.user_id.in_({r.deleted_by for r in rows if r.deleted_by} or {-1})).all()}
    return [
        {**wt.serialize_work_item(row, context), "deleted_at": row.deleted_at, "deleted_by": wt._person(deleters.get(row.deleted_by))}
        for row in rows
    ]


@router.post("/items/{item_id}/restore")
def restore_work_item(item_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    issue, project = _deleted_item(db, item_id, current_user)
    issue.deleted_at = None
    issue.deleted_by = None
    db.commit()
    issue = _item_query(db).filter(Issue.issue_id == item_id).first()
    result = _serialize_one(db, issue, project)
    _emit(db, project, "workitem.restored", result)
    return result


@router.delete("/items/{item_id}/permanent", status_code=status.HTTP_204_NO_CONTENT)
def destroy_work_item(item_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Permanently delete an item that is already in the recycle bin. Cannot be undone."""
    issue, project = _deleted_item(db, item_id, current_user)
    wt.detach_issue_for_delete(db, issue)
    db.delete(issue)
    db.commit()
    return None


RANK_SPACING = 1024.0


def _renumber_backlog(db: Session, project_id: int) -> None:
    """Rewrite every stack rank in the project as evenly spaced values, keeping order."""
    rows = (
        db.query(Issue)
        .execution_options(include_deleted=True)
        .filter(Issue.project_id == project_id)
        .order_by(Issue.stack_rank, Issue.issue_id)
        .all()
    )
    for index, row in enumerate(rows, start=1):
        row.stack_rank = index * RANK_SPACING
    db.flush()


class ReorderRequest(BaseModel):
    previous_id: Optional[int] = None  # item that should end up directly above
    next_id: Optional[int] = None  # item that should end up directly below
    change_parent: bool = False
    parent_id: Optional[int] = None
    iteration_id: Optional[int] = None


@router.post("/items/{item_id}/reorder")
def reorder_work_item(
    item_id: int,
    payload: ReorderRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Move an item in the backlog, optionally re-parenting it or moving it to a sprint."""
    issue, project = _load_item(db, item_id, current_user)
    require_issue_permission(db, current_user, issue, "issue.update")
    context = wt.load_context(db, project, with_counts=False)
    before = wt.snapshot(issue, context)

    def rank_of(other_id: Optional[int]) -> Optional[float]:
        if other_id is None:
            return None
        other = db.query(Issue).filter(Issue.issue_id == other_id, Issue.project_id == project.project_id).first()
        if other is None:
            raise HTTPException(status_code=400, detail=f"Work item {other_id} is not in this project")
        return other.stack_rank if other.stack_rank is not None else float(other.issue_id)

    above = rank_of(payload.previous_id)
    below = rank_of(payload.next_id)
    if above is not None and below is not None and abs(below - above) < 1e-6:
        # Repeated moves into the same gap halve it each time; once it is too
        # small to split, spread the whole backlog back out and look again.
        _renumber_backlog(db, project.project_id)
        above = rank_of(payload.previous_id)
        below = rank_of(payload.next_id)
    if above is not None and below is not None:
        issue.stack_rank = (above + below) / 2 if above != below else above + 0.0001
    elif above is not None:
        issue.stack_rank = above + 1.0
    elif below is not None:
        issue.stack_rank = below - 1.0

    data: dict[str, Any] = {}
    if payload.change_parent:
        data["parent_id"] = payload.parent_id
    if payload.iteration_id is not None:
        data["iteration_id"] = payload.iteration_id
    if data:
        _apply_fields(db, issue, project, wt.ado_type(issue), data)

    db.flush()
    db.refresh(issue)
    _write_history(db, issue, current_user, before, wt.snapshot(issue, context))
    db.commit()
    issue = _item_query(db).filter(Issue.issue_id == item_id).first()
    return _serialize_one(db, issue, project)


@router.get("/items/{item_id}/history")
def work_item_history(item_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    issue, _ = _load_item(db, item_id, current_user)
    rows = (
        db.query(IssueHistory)
        .options(joinedload(IssueHistory.changed_by))
        .filter(IssueHistory.issue_id == item_id)
        .order_by(IssueHistory.changed_at.desc(), IssueHistory.history_id.desc())
        .all()
    )
    # One revision per author per second, the way ADO groups a single save.
    revisions: list[dict[str, Any]] = []
    for row in rows:
        stamp = row.changed_at.replace(microsecond=0) if row.changed_at else None
        if not revisions or revisions[-1]["_stamp"] != stamp or revisions[-1]["user"]["user_id"] != row.user_id:
            revisions.append({"_stamp": stamp, "changed_at": row.changed_at, "user": wt._person(row.changed_by), "changes": []})
        revisions[-1]["changes"].append(
            {
                "field": row.field_name,
                "label": wt.FIELD_LABELS.get(row.field_name, row.field_name.replace("_", " ").title()),
                "old_value": wt.display_history_value(row.field_name, row.old_value),
                "new_value": wt.display_history_value(row.field_name, row.new_value),
            }
        )
    for revision in revisions:
        revision.pop("_stamp", None)
    revisions.append(
        {
            "changed_at": issue.created_at,
            "user": wt._person(issue.reporter),
            "changes": [{"field": "created", "label": "Created", "old_value": None, "new_value": issue.issue_key}],
        }
    )
    return revisions


@router.get("/items/{item_id}/links")
def work_item_links(item_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    issue, project = _load_item(db, item_id, current_user)
    context = wt.load_context(db, project)
    parent = issue.parent
    children = _item_query(db).filter(Issue.parent_issue_id == item_id).order_by(Issue.stack_rank).all()
    links = (
        db.query(IssueLink)
        .filter(
            ((IssueLink.issue_id_from == item_id) | (IssueLink.issue_id_to == item_id)),
            IssueLink.link_type != "parent-child",
        )
        .all()
    )
    related = []
    for link in links:
        outgoing = link.issue_id_from == item_id
        other_id = link.issue_id_to if outgoing else link.issue_id_from
        other = _item_query(db).filter(Issue.issue_id == other_id).first()
        if other is None:
            continue
        other_project = other.project if other.project_id != project.project_id else project
        other_context = context if other.project_id == project.project_id else wt.load_context(db, other_project, False)
        label = {
            "blocks": "Successor" if outgoing else "Predecessor",
            "duplicates": "Duplicate" if outgoing else "Duplicate Of",
            "tests": "Tests" if outgoing else "Tested By",
        }.get(link.link_type, "Related")
        related.append({"link_id": link.link_id, "link_type": label, "item": wt.serialize_work_item(other, other_context)})
    return {
        "parent": wt.serialize_work_item(parent, context) if parent else None,
        "children": [wt.serialize_work_item(child, context) for child in children],
        "related": related,
    }


class LinkCreate(BaseModel):
    target: str = Field(..., description="Work item id or key")
    link_type: Literal["related", "blocks", "blocked_by", "duplicates", "duplicate_of", "tests", "tested_by", "parent", "child"] = "related"


@router.post("/items/{item_id}/links", status_code=status.HTTP_201_CREATED)
def add_work_item_link(
    item_id: int,
    payload: LinkCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    issue, project = _load_item(db, item_id, current_user)
    require_issue_permission(db, current_user, issue, "issue.update")
    target_text = payload.target.strip()
    query = _item_query(db)
    target = (
        query.filter(Issue.issue_id == int(target_text)).first()
        if target_text.isdigit()
        else query.filter(Issue.issue_key == target_text.upper()).first()
    )
    if target is None:
        raise HTTPException(status_code=404, detail=f"Work item '{target_text}' not found")
    if target.issue_id == issue.issue_id:
        raise HTTPException(status_code=400, detail="A work item cannot link to itself")
    require_project_access_or_owner(db, current_user, target)

    if payload.link_type in ("parent", "child"):
        if target.project_id != issue.project_id:
            raise HTTPException(status_code=400, detail="Parent and child must be in the same project")
        if payload.link_type == "parent":
            return update_work_item(item_id, WorkItemUpdate(parent_id=target.issue_id), db, current_user)
        update_work_item(target.issue_id, WorkItemUpdate(parent_id=issue.issue_id), db, current_user)
        return work_item_links(item_id, db, current_user)

    stored, source, destination = {
        "related": ("relates to", issue, target),
        "blocks": ("blocks", issue, target),
        "blocked_by": ("blocks", target, issue),
        "duplicates": ("duplicates", issue, target),
        "duplicate_of": ("duplicates", target, issue),
        "tests": ("tests", issue, target),
        "tested_by": ("tests", target, issue),
    }[payload.link_type]
    exists = (
        db.query(IssueLink)
        .filter(
            IssueLink.issue_id_from == source.issue_id,
            IssueLink.issue_id_to == destination.issue_id,
            IssueLink.link_type == stored,
        )
        .first()
    )
    if exists is None:
        db.add(IssueLink(issue_id_from=source.issue_id, issue_id_to=destination.issue_id, link_type=stored))
        db.commit()
    return work_item_links(item_id, db, current_user)


@router.delete("/items/{item_id}/links/{link_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_work_item_link(
    item_id: int,
    link_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    issue, _ = _load_item(db, item_id, current_user)
    require_issue_permission(db, current_user, issue, "issue.update")
    link = (
        db.query(IssueLink)
        .filter(
            IssueLink.link_id == link_id,
            (IssueLink.issue_id_from == item_id) | (IssueLink.issue_id_to == item_id),
        )
        .first()
    )
    if link is None:
        raise HTTPException(status_code=404, detail="Link not found")
    db.delete(link)
    db.commit()
    return None


# ---------------------------------------------------------------------------
# Areas and iterations
# ---------------------------------------------------------------------------


class NodeCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    parent_id: Optional[int] = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None


class NodeUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    parent_id: Optional[int] = None
    start_date: Optional[date] = None
    end_date: Optional[date] = None


def _node_names_are_valid(name: str) -> str:
    cleaned = name.strip()
    if not cleaned or any(char in cleaned for char in "\\/:*?\"<>|#%"):
        raise HTTPException(status_code=400, detail="Names cannot be empty or contain \\ / : * ? \" < > | # %")
    return cleaned


@router.get("/projects/{project_key}/areas")
def list_areas(project_key: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    wt.ensure_classification(db, project)
    areas = db.query(AreaPath).filter(AreaPath.project_id == project.project_id).order_by(AreaPath.sort_order, AreaPath.name).all()
    paths = wt._paths(areas, "area_id")
    return [wt.serialize_area(area, paths) for area in areas]


@router.post("/projects/{project_key}/areas", status_code=status.HTTP_201_CREATED)
def create_area(project_key: str, payload: NodeCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    require_project_permission(db, current_user, project.project_id, "project.admin")
    root, _ = wt.ensure_classification(db, project)
    parent = _check_node(db, AreaPath, payload.parent_id or root.area_id, project, "Parent area")
    db.add(AreaPath(project_id=project.project_id, parent_id=parent.area_id, name=_node_names_are_valid(payload.name)))
    db.commit()
    return list_areas(project_key, db, current_user)


def _guard_reparent(db: Session, model, id_attr: str, node, new_parent_id: int, project: Project, label: str) -> None:
    parent = _check_node(db, model, new_parent_id, project, label)
    nodes = db.query(model).filter(model.project_id == project.project_id).all()
    if parent is not None and getattr(parent, id_attr) in wt.descendants(nodes, id_attr, getattr(node, id_attr)):
        raise HTTPException(status_code=400, detail=f"{label} cannot be moved under itself")


@router.patch("/areas/{area_id}")
def update_area(area_id: int, payload: NodeUpdate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    area = db.query(AreaPath).filter(AreaPath.area_id == area_id).first()
    if area is None:
        raise HTTPException(status_code=404, detail="Area not found")
    project = db.query(Project).filter(Project.project_id == area.project_id).first()
    require_project_permission(db, current_user, project.project_id, "project.admin")
    if area.parent_id is None and (payload.name or payload.parent_id):
        raise HTTPException(status_code=400, detail="The root area follows the project name. Rename the project instead.")
    if payload.name is not None:
        area.name = _node_names_are_valid(payload.name)
    if payload.parent_id is not None:
        _guard_reparent(db, AreaPath, "area_id", area, payload.parent_id, project, "Area")
        area.parent_id = payload.parent_id
    db.commit()
    return list_areas(project.project_key, db, current_user)


@router.delete("/areas/{area_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_area(area_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    area = db.query(AreaPath).filter(AreaPath.area_id == area_id).first()
    if area is None:
        raise HTTPException(status_code=404, detail="Area not found")
    project = db.query(Project).filter(Project.project_id == area.project_id).first()
    require_project_permission(db, current_user, project.project_id, "project.admin")
    if area.parent_id is None:
        raise HTTPException(status_code=400, detail="The root area cannot be deleted")
    nodes = db.query(AreaPath).filter(AreaPath.project_id == project.project_id).all()
    removed = wt.descendants(nodes, "area_id", area_id)
    # Work in the removed subtree moves up to the deleted node's parent, as ADO asks you to choose.
    db.query(Issue).filter(Issue.area_id.in_(removed)).update({Issue.area_id: area.parent_id}, synchronize_session=False)
    for node_id in _children_first(nodes, "area_id", area_id):
        db.query(AreaPath).filter(AreaPath.area_id == node_id).delete(synchronize_session=False)
    db.commit()
    return None


def _children_first(nodes, id_attr: str, root_id: int) -> list[int]:
    children: dict[Optional[int], list[int]] = defaultdict(list)
    for node in nodes:
        children[node.parent_id].append(getattr(node, id_attr))
    order: list[int] = []

    def visit(node_id: int) -> None:
        for child in children.get(node_id, []):
            visit(child)
        order.append(node_id)

    visit(root_id)
    return order


@router.get("/projects/{project_key}/iterations")
def list_iterations(project_key: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    wt.ensure_classification(db, project)
    iterations = db.query(Iteration).filter(Iteration.project_id == project.project_id).all()
    paths = wt._paths(iterations, "iteration_id")
    current = wt.current_iteration(iterations)
    rows = [
        {**wt.serialize_iteration(iteration, paths), "is_current": current is not None and iteration.iteration_id == current.iteration_id}
        for iteration in iterations
    ]
    rows.sort(key=lambda row: (row["parent_id"] is not None, row["start_date"] or date.max, row["sort_order"], row["name"]))
    return rows


def _validate_dates(start: Optional[date], end: Optional[date]) -> None:
    if (start is None) != (end is None):
        raise HTTPException(status_code=400, detail="Set both a start and an end date, or neither")
    if start and end and end < start:
        raise HTTPException(status_code=400, detail="The end date must be on or after the start date")


@router.post("/projects/{project_key}/iterations", status_code=status.HTTP_201_CREATED)
def create_iteration(project_key: str, payload: NodeCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    require_project_permission(db, current_user, project.project_id, "sprint.manage")
    _, root = wt.ensure_classification(db, project)
    _validate_dates(payload.start_date, payload.end_date)
    parent = _check_node(db, Iteration, payload.parent_id or root.iteration_id, project, "Parent iteration")
    siblings = db.query(Iteration).filter(Iteration.parent_id == parent.iteration_id).count()
    db.add(
        Iteration(
            project_id=project.project_id,
            parent_id=parent.iteration_id,
            name=_node_names_are_valid(payload.name),
            start_date=payload.start_date,
            end_date=payload.end_date,
            sort_order=siblings,
        )
    )
    db.commit()
    return list_iterations(project_key, db, current_user)


@router.patch("/iterations/{iteration_id}")
def update_iteration(iteration_id: int, payload: NodeUpdate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    iteration = db.query(Iteration).filter(Iteration.iteration_id == iteration_id).first()
    if iteration is None:
        raise HTTPException(status_code=404, detail="Iteration not found")
    project = db.query(Project).filter(Project.project_id == iteration.project_id).first()
    require_project_permission(db, current_user, project.project_id, "sprint.manage")
    data = payload.model_dump(exclude_unset=True)
    if iteration.parent_id is None and ("name" in data or "parent_id" in data):
        raise HTTPException(status_code=400, detail="The root iteration follows the project name. Rename the project instead.")
    if "name" in data and data["name"] is not None:
        iteration.name = _node_names_are_valid(data["name"])
    if data.get("parent_id") is not None:
        _guard_reparent(db, Iteration, "iteration_id", iteration, data["parent_id"], project, "Iteration")
        iteration.parent_id = data["parent_id"]
    if "start_date" in data or "end_date" in data:
        start = data.get("start_date", iteration.start_date)
        end = data.get("end_date", iteration.end_date)
        _validate_dates(start, end)
        iteration.start_date, iteration.end_date = start, end
    db.commit()
    return list_iterations(project.project_key, db, current_user)


@router.delete("/iterations/{iteration_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_iteration(iteration_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    iteration = db.query(Iteration).filter(Iteration.iteration_id == iteration_id).first()
    if iteration is None:
        raise HTTPException(status_code=404, detail="Iteration not found")
    project = db.query(Project).filter(Project.project_id == iteration.project_id).first()
    require_project_permission(db, current_user, project.project_id, "sprint.manage")
    if iteration.parent_id is None:
        raise HTTPException(status_code=400, detail="The root iteration cannot be deleted")
    nodes = db.query(Iteration).filter(Iteration.project_id == project.project_id).all()
    removed = wt.descendants(nodes, "iteration_id", iteration_id)
    # Unfinished work in a deleted sprint goes back to the parent (usually the backlog).
    db.query(Issue).filter(Issue.iteration_id.in_(removed)).update(
        {Issue.iteration_id: iteration.parent_id}, synchronize_session=False
    )
    db.query(IterationCapacity).filter(IterationCapacity.iteration_id.in_(removed)).delete(synchronize_session=False)
    for node_id in _children_first(nodes, "iteration_id", iteration_id):
        db.query(Iteration).filter(Iteration.iteration_id == node_id).delete(synchronize_session=False)
    db.commit()
    return None


# ---------------------------------------------------------------------------
# Capacity
# ---------------------------------------------------------------------------


class CapacityRow(BaseModel):
    user_id: int
    activity: Optional[str] = None
    capacity_per_day: float = Field(0, ge=0, le=24)
    days_off: int = Field(0, ge=0, le=365)


class CapacityUpdate(BaseModel):
    members: list[CapacityRow]


def _iteration_with_project(db: Session, iteration_id: int, user: User) -> tuple[Iteration, Project]:
    iteration = db.query(Iteration).filter(Iteration.iteration_id == iteration_id).first()
    if iteration is None:
        raise HTTPException(status_code=404, detail="Iteration not found")
    project = db.query(Project).filter(Project.project_id == iteration.project_id).first()
    require_project_access(db, user, project.project_id)
    return iteration, project


@router.get("/iterations/{iteration_id}/capacity")
def get_capacity(iteration_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    iteration, project = _iteration_with_project(db, iteration_id, current_user)
    context = wt.load_context(db, project, with_counts=False)
    rows = {
        row.user_id: row
        for row in db.query(IterationCapacity).filter(IterationCapacity.iteration_id == iteration_id).all()
    }
    tasks = [
        issue
        for issue in _item_query(db).filter(Issue.project_id == project.project_id, Issue.iteration_id == iteration_id).all()
        if wt.ado_type(issue) == "Task" and wt.ado_state(issue) not in ("Closed", "Removed")
    ]
    assigned: dict[Optional[int], float] = defaultdict(float)
    by_activity_assigned: dict[str, float] = defaultdict(float)
    for task in tasks:
        assigned[task.assignee_user_id] += float(task.remaining_estimate or 0)
        by_activity_assigned[task.activity or "Unassigned"] += float(task.remaining_estimate or 0)

    member_ids = {row.user_id for row in db.query(ProjectRole).filter(ProjectRole.project_id == project.project_id).all()}
    if project.lead_user_id:
        member_ids.add(project.lead_user_id)
    member_ids |= set(rows)
    member_ids |= {uid for uid in assigned if uid}
    users = {user.user_id: user for user in db.query(User).filter(User.user_id.in_(member_ids)).all()} if member_ids else {}

    total_days = wt.working_days(iteration.start_date, iteration.end_date)
    days_left = wt.working_days_left(iteration.start_date, iteration.end_date)
    members = []
    by_activity_capacity: dict[str, float] = defaultdict(float)
    for user_id in sorted(users, key=lambda uid: users[uid].display_name.lower()):
        row = rows.get(user_id)
        per_day = float(row.capacity_per_day) if row else 0.0
        days_off = row.days_off if row else 0
        available_days = max(days_left - days_off, 0) if days_left else 0
        capacity = round(per_day * available_days, 2)
        by_activity_capacity[(row.activity if row and row.activity else "Unassigned")] += capacity
        members.append(
            {
                "user": wt._person(users[user_id]),
                "activity": row.activity if row else None,
                "capacity_per_day": per_day,
                "days_off": days_off,
                "capacity": capacity,
                "assigned_work": round(assigned.get(user_id, 0.0), 2),
            }
        )
    activities = sorted(set(by_activity_capacity) | set(by_activity_assigned))
    return {
        "iteration": wt.serialize_iteration(iteration, context.iteration_paths),
        "working_days": total_days,
        "working_days_left": days_left,
        "members": members,
        "unassigned_work": round(assigned.get(None, 0.0), 2),
        "total_capacity": round(sum(member["capacity"] for member in members), 2),
        "total_work": round(sum(assigned.values()), 2),
        "by_activity": [
            {
                "activity": activity,
                "capacity": round(by_activity_capacity.get(activity, 0.0), 2),
                "assigned_work": round(by_activity_assigned.get(activity, 0.0), 2),
            }
            for activity in activities
        ],
    }


@router.put("/iterations/{iteration_id}/capacity")
def set_capacity(
    iteration_id: int,
    payload: CapacityUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    iteration, project = _iteration_with_project(db, iteration_id, current_user)
    require_project_permission(db, current_user, project.project_id, "sprint.manage")
    existing = {
        row.user_id: row
        for row in db.query(IterationCapacity).filter(IterationCapacity.iteration_id == iteration_id).all()
    }
    for member in payload.members:
        if member.activity and member.activity not in wt.ACTIVITIES:
            raise HTTPException(status_code=400, detail=f"Unknown activity '{member.activity}'")
        row = existing.get(member.user_id)
        if row is None:
            row = IterationCapacity(iteration_id=iteration_id, user_id=member.user_id)
            db.add(row)
        row.activity = member.activity
        row.capacity_per_day = Decimal(str(member.capacity_per_day))
        row.days_off = member.days_off
    db.commit()
    return get_capacity(iteration_id, db, current_user)


# ---------------------------------------------------------------------------
# Queries
# ---------------------------------------------------------------------------


class QueryDefinition(BaseModel):
    clauses: list[dict[str, Any]] = []
    columns: list[str] = []
    sort: Optional[dict[str, Any]] = None


class SavedQueryCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    folder: Literal["my", "shared"] = "my"
    definition: QueryDefinition


class SavedQueryUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    folder: Optional[Literal["my", "shared"]] = None
    definition: Optional[QueryDefinition] = None


def _serialize_query(query: WorkItemQuery) -> dict[str, Any]:
    try:
        definition = json.loads(query.definition)
    except (TypeError, ValueError):
        definition = {"clauses": []}
    return {
        "id": query.query_id,
        "name": query.name,
        "folder": query.folder,
        "definition": definition,
        "owner": wt._person(query.owner),
        "changed_at": query.updated_at,
    }


@router.get("/projects/{project_key}/queries")
def list_queries(project_key: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    queries = (
        db.query(WorkItemQuery)
        .filter(
            WorkItemQuery.project_id == project.project_id,
            (WorkItemQuery.owner_user_id == current_user.user_id) | (WorkItemQuery.folder == "shared"),
        )
        .order_by(WorkItemQuery.name)
        .all()
    )
    return [_serialize_query(query) for query in queries]


@router.post("/projects/{project_key}/queries", status_code=status.HTTP_201_CREATED)
def create_query(project_key: str, payload: SavedQueryCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    if payload.folder == "shared":
        _require_shared_query_rights(db, current_user, project.project_id)
    query = WorkItemQuery(
        project_id=project.project_id,
        owner_user_id=current_user.user_id,
        name=payload.name.strip(),
        folder=payload.folder,
        definition=payload.definition.model_dump_json(),
    )
    db.add(query)
    db.commit()
    db.refresh(query)
    return _serialize_query(query)


def _require_shared_query_rights(db: Session, user: User, project_id: int) -> None:
    """Shared queries are the team's: contributors may add to them, viewers may not.
    Anyone who can see the project may still keep queries under My queries."""
    require_project_permission(db, user, project_id, "issue.create")


def _owned_query(db: Session, query_id: int, user: User) -> WorkItemQuery:
    query = db.query(WorkItemQuery).filter(WorkItemQuery.query_id == query_id).first()
    if query is None:
        raise HTTPException(status_code=404, detail="Query not found")
    if query.owner_user_id != user.user_id:
        require_project_permission(db, user, query.project_id, "project.admin")
    return query


@router.patch("/queries/{query_id}")
def update_query(query_id: int, payload: SavedQueryUpdate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    query = _owned_query(db, query_id, current_user)
    if payload.name is not None:
        query.name = payload.name.strip()
    if payload.folder is not None:
        if payload.folder == "shared":
            _require_shared_query_rights(db, current_user, query.project_id)
        query.folder = payload.folder
    if payload.definition is not None:
        query.definition = payload.definition.model_dump_json()
    db.commit()
    db.refresh(query)
    return _serialize_query(query)


@router.delete("/queries/{query_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_query(query_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    query = _owned_query(db, query_id, current_user)
    db.delete(query)
    db.commit()
    return None


@router.post("/projects/{project_key}/queries/run")
def run_query(project_key: str, definition: QueryDefinition, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    context = wt.load_context(db, project)
    items = [wt.serialize_work_item(issue, context) for issue in _item_query(db).filter(Issue.project_id == project.project_id).all()]
    iterations = db.query(Iteration).filter(Iteration.project_id == project.project_id).all()
    current = wt.current_iteration(iterations)
    macros = wt.QueryMacros(
        me=current_user.username,
        today=date.today(),
        current_iteration_path=context.iteration_paths.get(current.iteration_id) if current else None,
    )
    return wt.run_query(items, definition.model_dump(), macros)


# ---------------------------------------------------------------------------
# Wiki
# ---------------------------------------------------------------------------


class WikiCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=300)
    content: Optional[str] = ""
    parent_id: Optional[int] = None


class WikiUpdate(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=300)
    content: Optional[str] = None
    parent_id: Optional[int] = None
    move_to_root: bool = False


def _serialize_page(page: WikiPage, with_content: bool) -> dict[str, Any]:
    row = {
        "id": page.page_id,
        "parent_id": page.parent_id,
        "title": page.title,
        "sort_order": page.sort_order,
        "created_by": wt._person(page.author),
        "updated_by": wt._person(page.editor),
        "created_at": page.created_at,
        "updated_at": page.updated_at,
    }
    if with_content:
        row["content"] = page.content or ""
    return row


def _page(db: Session, page_id: int, user: User) -> WikiPage:
    page = db.query(WikiPage).filter(WikiPage.page_id == page_id).first()
    if page is None:
        raise HTTPException(status_code=404, detail="Wiki page not found")
    require_project_access(db, user, page.project_id)
    return page


@router.get("/projects/{project_key}/wiki")
def list_wiki_pages(project_key: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    pages = (
        db.query(WikiPage)
        .options(joinedload(WikiPage.author), joinedload(WikiPage.editor))
        .filter(WikiPage.project_id == project.project_id)
        .order_by(WikiPage.sort_order, WikiPage.title)
        .all()
    )
    return [_serialize_page(page, with_content=False) for page in pages]


@router.post("/projects/{project_key}/wiki", status_code=status.HTTP_201_CREATED)
def create_wiki_page(project_key: str, payload: WikiCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    require_project_permission(db, current_user, project.project_id, "issue.create")
    if payload.parent_id is not None:
        parent = _page(db, payload.parent_id, current_user)
        if parent.project_id != project.project_id:
            raise HTTPException(status_code=400, detail="Parent page belongs to another project")
    siblings = (
        db.query(WikiPage)
        .filter(WikiPage.project_id == project.project_id, WikiPage.parent_id == payload.parent_id)
        .count()
    )
    page = WikiPage(
        project_id=project.project_id,
        parent_id=payload.parent_id,
        title=payload.title.strip(),
        content=payload.content or "",
        sort_order=siblings,
        created_by=current_user.user_id,
        updated_by=current_user.user_id,
    )
    db.add(page)
    db.commit()
    db.refresh(page)
    return _serialize_page(page, with_content=True)


@router.get("/wiki/{page_id}")
def get_wiki_page(page_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return _serialize_page(_page(db, page_id, current_user), with_content=True)


@router.patch("/wiki/{page_id}")
def update_wiki_page(page_id: int, payload: WikiUpdate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    page = _page(db, page_id, current_user)
    require_project_permission(db, current_user, page.project_id, "issue.create")
    if payload.title is not None:
        page.title = payload.title.strip()
    if payload.content is not None:
        page.content = payload.content
    if payload.move_to_root:
        page.parent_id = None
    elif payload.parent_id is not None:
        pages = db.query(WikiPage).filter(WikiPage.project_id == page.project_id).all()
        if payload.parent_id in wt.descendants(pages, "page_id", page.page_id):
            raise HTTPException(status_code=400, detail="A page cannot be moved under itself")
        parent = _page(db, payload.parent_id, current_user)
        if parent.project_id != page.project_id:
            raise HTTPException(status_code=400, detail="Parent page belongs to another project")
        page.parent_id = payload.parent_id
    page.updated_by = current_user.user_id
    page.updated_at = datetime.utcnow()
    db.commit()
    db.refresh(page)
    return _serialize_page(page, with_content=True)


@router.delete("/wiki/{page_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_wiki_page(page_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    page = _page(db, page_id, current_user)
    require_project_permission(db, current_user, page.project_id, "issue.create")
    pages = db.query(WikiPage).filter(WikiPage.project_id == page.project_id).all()
    for node_id in _children_first(pages, "page_id", page_id):
        db.query(WikiPage).filter(WikiPage.page_id == node_id).delete(synchronize_session=False)
    db.commit()
    return None


# ---------------------------------------------------------------------------
# Members
# ---------------------------------------------------------------------------


class MemberAdd(BaseModel):
    username: str
    role: Literal["admin", "member", "viewer"] = "member"


class MemberUpdate(BaseModel):
    role: Literal["admin", "member", "viewer"]


@router.get("/projects/{project_key}/members")
def list_members(project_key: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    roles = (
        db.query(ProjectRole)
        .options(joinedload(ProjectRole.user))
        .filter(ProjectRole.project_id == project.project_id)
        .all()
    )
    members = {
        role.user_id: {"user": wt._person(role.user), "role": role.role_type, "is_lead": role.user_id == project.lead_user_id}
        for role in roles
        if role.user is not None
    }
    if project.lead is not None and project.lead_user_id not in members:
        members[project.lead_user_id] = {"user": wt._person(project.lead), "role": "admin", "is_lead": True}
    return sorted(members.values(), key=lambda member: member["user"]["display_name"].lower())


def _grant(db: Session, project: Project, user: User, role_type: str) -> None:
    role = assign_project_role(db, user_id=user.user_id, project_id=project.project_id, role_type=role_type)
    role.permissions = []
    db.commit()
    for permission_key in ROLE_PERMISSIONS[role_type]:
        add_role_permission(db, role.role_id, permission_key)


@router.post("/projects/{project_key}/members", status_code=status.HTTP_201_CREATED)
def add_member(project_key: str, payload: MemberAdd, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    require_project_permission(db, current_user, project.project_id, "project.admin")
    user = _user_by_name(db, payload.username.strip())
    _grant(db, project, user, payload.role)
    return list_members(project_key, db, current_user)


@router.patch("/projects/{project_key}/members/{user_id}")
def update_member(project_key: str, user_id: int, payload: MemberUpdate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    require_project_permission(db, current_user, project.project_id, "project.admin")
    if user_id == project.lead_user_id and payload.role != "admin":
        raise HTTPException(status_code=400, detail="The project lead is always an administrator")
    user = db.query(User).filter(User.user_id == user_id).first()
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    _grant(db, project, user, payload.role)
    return list_members(project_key, db, current_user)


@router.delete("/projects/{project_key}/members/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_member(project_key: str, user_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = _project(db, project_key, current_user)
    require_project_permission(db, current_user, project.project_id, "project.admin")
    if user_id == project.lead_user_id:
        raise HTTPException(status_code=400, detail="The project lead cannot be removed")
    role = db.query(ProjectRole).filter(ProjectRole.project_id == project.project_id, ProjectRole.user_id == user_id).first()
    if role is not None:
        db.delete(role)
        db.commit()
    return None
