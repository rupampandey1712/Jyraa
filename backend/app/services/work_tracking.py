"""Azure DevOps style work tracking on top of the issue tables.

The database keeps its original vocabulary (status "To Do", type "Story", priority
"Highest") because analytics, JQL and the agents read those names. This module is
the single place that translates between that storage and the Agile process the
UI presents: Epic > Feature > User Story / Bug > Task, with the states New,
Active, Resolved, Closed and Removed, and priorities 1-4.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Iterable, Optional

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models import (
    AreaPath,
    Issue,
    IssueComment,
    IssueLink,
    Iteration,
    Notification,
    Project,
    RoadmapItem,
)

# ---------------------------------------------------------------------------
# Process definition
# ---------------------------------------------------------------------------

# ADO name -> stored issue type name
TYPE_TO_STORAGE = {
    "Epic": "Epic",
    "Feature": "Feature",
    "User Story": "Story",
    "Bug": "Bug",
    "Task": "Task",
}
STORAGE_TO_TYPE = {stored: ado for ado, stored in TYPE_TO_STORAGE.items()}
STORAGE_TO_TYPE["Subtask"] = "Task"

WORK_ITEM_TYPES = list(TYPE_TO_STORAGE)

# ADO state -> stored status name
STATE_TO_STORAGE = {
    "New": "To Do",
    "Active": "In Progress",
    "Resolved": "In Review",
    "Closed": "Done",
    "Removed": "Cancelled",
}
STORAGE_TO_STATE = {stored: ado for ado, stored in STATE_TO_STORAGE.items()}

STATE_CATEGORY = {
    "New": "Proposed",
    "Active": "InProgress",
    "Resolved": "Resolved",
    "Closed": "Completed",
    "Removed": "Removed",
}

STATES_BY_TYPE = {
    "Epic": ["New", "Active", "Resolved", "Closed", "Removed"],
    "Feature": ["New", "Active", "Resolved", "Closed", "Removed"],
    "User Story": ["New", "Active", "Resolved", "Closed", "Removed"],
    "Bug": ["New", "Active", "Resolved", "Closed"],
    "Task": ["New", "Active", "Closed", "Removed"],
}

DEFAULT_REASON = {
    "New": "New",
    "Active": "Implementation started",
    "Resolved": "Code complete",
    "Closed": "Acceptance tests pass",
    "Removed": "Removed from the backlog",
}
BUG_REASON = {
    "New": "New defect reported",
    "Active": "Approved",
    "Resolved": "Fixed",
    "Closed": "Verified",
}

PRIORITY_TO_STORAGE = {1: "Highest", 2: "High", 3: "Medium", 4: "Low"}
STORAGE_TO_PRIORITY = {"Highest": 1, "High": 2, "Medium": 3, "Low": 4, "Lowest": 4}

ACTIVITIES = ["Deployment", "Design", "Development", "Documentation", "Requirements", "Testing"]
VALUE_AREAS = ["Business", "Architectural"]
RISKS = ["1 - High", "2 - Medium", "3 - Low"]
SEVERITIES = ["1 - Critical", "2 - High", "3 - Medium", "4 - Low"]

# Which types may sit directly above a type in the hierarchy.
ALLOWED_PARENTS = {
    "Epic": set(),
    "Feature": {"Epic"},
    "User Story": {"Feature", "Epic"},
    "Bug": {"Feature", "Epic"},
    "Task": {"User Story", "Bug"},
}

# Backlog levels, top to bottom. Bugs are managed with requirements.
BACKLOG_LEVELS = {
    "epics": ["Epic"],
    "features": ["Feature"],
    "stories": ["User Story", "Bug"],
}

LINK_TYPES = {
    "related": "Related",
    "blocks": "Successor",  # this item blocks the target: target is its successor
    "duplicates": "Duplicate",
    "tests": "Tests",
}


def process_definition() -> dict[str, Any]:
    return {
        "types": [
            {
                "name": name,
                "states": STATES_BY_TYPE[name],
                "allowed_parents": sorted(ALLOWED_PARENTS[name]),
            }
            for name in WORK_ITEM_TYPES
        ],
        "state_categories": STATE_CATEGORY,
        "priorities": [1, 2, 3, 4],
        "activities": ACTIVITIES,
        "value_areas": VALUE_AREAS,
        "risks": RISKS,
        "severities": SEVERITIES,
        "backlog_levels": BACKLOG_LEVELS,
    }


def ado_type(issue: Issue) -> str:
    name = issue.issue_type.name if issue.issue_type else ""
    return STORAGE_TO_TYPE.get(name, name)


def ado_state(issue: Issue) -> str:
    name = issue.status.name if issue.status else ""
    return STORAGE_TO_STATE.get(name, name)


def default_reason(work_item_type: str, state: str) -> str:
    if work_item_type == "Bug" and state in BUG_REASON:
        return BUG_REASON[state]
    return DEFAULT_REASON.get(state, state)


def validate_parent(child_type: str, parent: Optional[Issue], child: Optional[Issue] = None) -> Optional[str]:
    """Return an error message when ``parent`` cannot hold ``child_type``."""
    if parent is None:
        return None
    parent_type = ado_type(parent)
    if parent_type not in ALLOWED_PARENTS.get(child_type, set()):
        allowed = sorted(ALLOWED_PARENTS.get(child_type, set()))
        if not allowed:
            return f"A {child_type} sits at the top of the hierarchy and cannot have a parent"
        return f"A {child_type} can only be a child of: {', '.join(allowed)} (not {parent_type})"
    if child is not None:
        # Refuse cycles: the parent must not be the child or one of its descendants.
        node: Optional[Issue] = parent
        seen: set[int] = set()
        while node is not None and node.issue_id not in seen:
            if node.issue_id == child.issue_id:
                return "A work item cannot be placed under itself or one of its children"
            seen.add(node.issue_id)
            node = node.parent
    return None


# ---------------------------------------------------------------------------
# Areas and iterations
# ---------------------------------------------------------------------------


def _monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def ensure_classification(db: Session, project: Project) -> tuple[AreaPath, Iteration]:
    """Create the project's root area and iteration on first use.

    A new iteration tree gets three two-week sprints starting this week, the same
    starting point Azure DevOps gives a new project, so the Sprints hub works
    immediately. They can be renamed, redated or deleted in Project settings.
    """
    root_area = (
        db.query(AreaPath)
        .filter(AreaPath.project_id == project.project_id, AreaPath.parent_id.is_(None))
        .first()
    )
    if root_area is None:
        root_area = AreaPath(project_id=project.project_id, name=project.name, parent_id=None)
        db.add(root_area)

    root_iteration = (
        db.query(Iteration)
        .filter(Iteration.project_id == project.project_id, Iteration.parent_id.is_(None))
        .first()
    )
    created_iteration_root = False
    if root_iteration is None:
        root_iteration = Iteration(project_id=project.project_id, name=project.name, parent_id=None)
        db.add(root_iteration)
        created_iteration_root = True

    db.flush()
    if created_iteration_root:
        start = _monday(date.today())
        for index in range(3):
            sprint_start = start + timedelta(days=14 * index)
            db.add(
                Iteration(
                    project_id=project.project_id,
                    parent_id=root_iteration.iteration_id,
                    name=f"Sprint {index + 1}",
                    start_date=sprint_start,
                    end_date=sprint_start + timedelta(days=11),  # Monday to Friday of week two
                    sort_order=index,
                )
            )
    db.commit()
    db.refresh(root_area)
    db.refresh(root_iteration)
    return root_area, root_iteration


def _paths(nodes: Iterable[Any], id_attr: str) -> dict[int, str]:
    by_id = {getattr(node, id_attr): node for node in nodes}
    cache: dict[int, str] = {}

    def resolve(node_id: int, depth: int = 0) -> str:
        if node_id in cache:
            return cache[node_id]
        node = by_id[node_id]
        if node.parent_id is None or node.parent_id not in by_id or depth > 32:
            path = node.name
        else:
            path = f"{resolve(node.parent_id, depth + 1)}\\{node.name}"
        cache[node_id] = path
        return path

    for node_id in by_id:
        resolve(node_id)
    return cache


def descendants(nodes: Iterable[Any], id_attr: str, root_id: int) -> set[int]:
    children: dict[Optional[int], list[int]] = defaultdict(list)
    for node in nodes:
        children[node.parent_id].append(getattr(node, id_attr))
    result = {root_id}
    stack = [root_id]
    while stack:
        current = stack.pop()
        for child in children.get(current, []):
            if child not in result:
                result.add(child)
                stack.append(child)
    return result


def iteration_timeframe(iteration: Iteration, today: Optional[date] = None) -> Optional[str]:
    if iteration.start_date is None or iteration.end_date is None:
        return None
    today = today or date.today()
    if today < iteration.start_date:
        return "future"
    if today > iteration.end_date:
        return "past"
    return "current"


def working_days(start: Optional[date], end: Optional[date]) -> int:
    if start is None or end is None or end < start:
        return 0
    days = 0
    current = start
    while current <= end:
        if current.weekday() < 5:
            days += 1
        current += timedelta(days=1)
    return days


def working_days_left(start: Optional[date], end: Optional[date], today: Optional[date] = None) -> int:
    today = today or date.today()
    if start is None or end is None:
        return 0
    return working_days(max(start, today), end)


def serialize_iteration(iteration: Iteration, paths: dict[int, str]) -> dict[str, Any]:
    return {
        "id": iteration.iteration_id,
        "parent_id": iteration.parent_id,
        "name": iteration.name,
        "path": paths.get(iteration.iteration_id, iteration.name),
        "start_date": iteration.start_date,
        "end_date": iteration.end_date,
        "timeframe": iteration_timeframe(iteration),
        "sort_order": iteration.sort_order,
    }


def serialize_area(area: AreaPath, paths: dict[int, str]) -> dict[str, Any]:
    return {
        "id": area.area_id,
        "parent_id": area.parent_id,
        "name": area.name,
        "path": paths.get(area.area_id, area.name),
        "sort_order": area.sort_order,
    }


def current_iteration(iterations: Iterable[Iteration]) -> Optional[Iteration]:
    today = date.today()
    dated = [it for it in iterations if it.start_date and it.end_date]
    for iteration in sorted(dated, key=lambda it: it.start_date):
        if iteration.start_date <= today <= iteration.end_date:
            return iteration
    upcoming = [it for it in dated if it.start_date > today]
    if upcoming:
        return min(upcoming, key=lambda it: it.start_date)
    return max(dated, key=lambda it: it.end_date) if dated else None


# ---------------------------------------------------------------------------
# Serialization
# ---------------------------------------------------------------------------


@dataclass
class ProjectContext:
    project: Project
    area_paths: dict[int, str] = field(default_factory=dict)
    iteration_paths: dict[int, str] = field(default_factory=dict)
    root_area_id: Optional[int] = None
    root_iteration_id: Optional[int] = None
    child_counts: dict[int, int] = field(default_factory=dict)
    comment_counts: dict[int, int] = field(default_factory=dict)


def load_context(db: Session, project: Project, with_counts: bool = True) -> ProjectContext:
    root_area, root_iteration = ensure_classification(db, project)
    areas = db.query(AreaPath).filter(AreaPath.project_id == project.project_id).all()
    iterations = db.query(Iteration).filter(Iteration.project_id == project.project_id).all()
    context = ProjectContext(
        project=project,
        area_paths=_paths(areas, "area_id"),
        iteration_paths=_paths(iterations, "iteration_id"),
        root_area_id=root_area.area_id,
        root_iteration_id=root_iteration.iteration_id,
    )
    if with_counts:
        context.child_counts = dict(
            db.query(Issue.parent_issue_id, func.count(Issue.issue_id))
            .filter(Issue.project_id == project.project_id, Issue.parent_issue_id.isnot(None))
            .group_by(Issue.parent_issue_id)
            .all()
        )
        context.comment_counts = dict(
            db.query(IssueComment.issue_id, func.count(IssueComment.comment_id))
            .join(Issue, Issue.issue_id == IssueComment.issue_id)
            .filter(Issue.project_id == project.project_id)
            .group_by(IssueComment.issue_id)
            .all()
        )
    return context


def _number(value: Any) -> Optional[float]:
    return float(value) if value is not None else None


def _person(user: Any) -> Optional[dict[str, Any]]:
    if user is None:
        return None
    return {"user_id": user.user_id, "username": user.username, "display_name": user.display_name}


def serialize_work_item(issue: Issue, context: ProjectContext) -> dict[str, Any]:
    area_id = issue.area_id or context.root_area_id
    iteration_id = issue.iteration_id or context.root_iteration_id
    return {
        "id": issue.issue_id,
        "rev": issue.rev,
        "key": issue.issue_key,
        "project_key": context.project.project_key,
        "type": ado_type(issue),
        "title": issue.summary,
        "description": issue.description,
        "state": ado_state(issue),
        "reason": issue.reason or default_reason(ado_type(issue), ado_state(issue)),
        "assigned_to": _person(issue.assignee),
        "created_by": _person(issue.reporter),
        "priority": STORAGE_TO_PRIORITY.get(issue.priority.name) if issue.priority else None,
        "story_points": _number(issue.story_points),
        "original_estimate": _number(issue.original_estimate),
        "remaining_work": _number(issue.remaining_estimate),
        "completed_work": _number(issue.time_spent) or 0.0,
        "activity": issue.activity,
        "value_area": issue.value_area,
        "risk": issue.risk,
        "severity": issue.severity,
        "acceptance_criteria": issue.acceptance_criteria,
        "repro_steps": issue.repro_steps,
        "tags": sorted(label.name for label in issue.labels),
        "area_id": area_id,
        "area_path": context.area_paths.get(area_id, context.project.name),
        "iteration_id": iteration_id,
        "iteration_path": context.iteration_paths.get(iteration_id, context.project.name),
        # A parent sitting in the recycle bin is hidden, so report no parent.
        "parent_id": issue.parent_issue_id if issue.parent is not None else None,
        "child_count": context.child_counts.get(issue.issue_id, 0),
        "comment_count": context.comment_counts.get(issue.issue_id, 0),
        "stack_rank": issue.stack_rank if issue.stack_rank is not None else float(issue.issue_id),
        "start_date": issue.start_date,
        "target_date": issue.target_date,
        "due_date": issue.due_date,
        "created_at": issue.created_at,
        "changed_at": issue.updated_at,
        "closed_at": issue.closed_at,
    }


# ---------------------------------------------------------------------------
# History
# ---------------------------------------------------------------------------

TRACKED_FIELDS = (
    "status", "assignee", "priority", "issue_type", "title", "description", "iteration", "area",
    "story_points", "original_estimate", "remaining_work", "completed_work", "parent", "activity",
    "tags", "acceptance_criteria", "repro_steps", "value_area", "risk", "severity",
)


def snapshot(issue: Issue, context: ProjectContext) -> dict[str, Optional[str]]:
    """Field values in their stored form. 'status' keeps the stored status name
    because analytics reads those rows to build cycle time and burndown."""

    def text(value: Any) -> Optional[str]:
        if value is None or value == "":
            return None
        if isinstance(value, float):
            return f"{value:g}"
        return str(value)

    return {
        "status": issue.status.name if issue.status else None,
        "assignee": issue.assignee.username if issue.assignee else None,
        "priority": issue.priority.name if issue.priority else None,
        "issue_type": issue.issue_type.name if issue.issue_type else None,
        "title": issue.summary,
        "description": text(issue.description),
        "iteration": context.iteration_paths.get(issue.iteration_id or context.root_iteration_id),
        "area": context.area_paths.get(issue.area_id or context.root_area_id),
        "story_points": text(_number(issue.story_points)),
        "original_estimate": text(_number(issue.original_estimate)),
        "remaining_work": text(_number(issue.remaining_estimate)),
        "completed_work": text(_number(issue.time_spent) or None),
        "parent": issue.parent.issue_key if issue.parent else None,
        "activity": issue.activity,
        "tags": text("; ".join(sorted(label.name for label in issue.labels))),
        "acceptance_criteria": text(issue.acceptance_criteria),
        "repro_steps": text(issue.repro_steps),
        "value_area": issue.value_area,
        "risk": issue.risk,
        "severity": issue.severity,
    }


FIELD_LABELS = {
    "status": "State",
    "assignee": "Assigned To",
    "priority": "Priority",
    "issue_type": "Work Item Type",
    "title": "Title",
    "description": "Description",
    "iteration": "Iteration Path",
    "area": "Area Path",
    "story_points": "Story Points",
    "original_estimate": "Original Estimate",
    "remaining_work": "Remaining Work",
    "completed_work": "Completed Work",
    "parent": "Parent",
    "activity": "Activity",
    "tags": "Tags",
    "acceptance_criteria": "Acceptance Criteria",
    "repro_steps": "Repro Steps",
    "value_area": "Value Area",
    "risk": "Risk",
    "severity": "Severity",
}


def display_history_value(field_name: str, value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    if field_name == "status":
        return STORAGE_TO_STATE.get(value, value)
    if field_name == "issue_type":
        return STORAGE_TO_TYPE.get(value, value)
    if field_name == "priority":
        priority = STORAGE_TO_PRIORITY.get(value)
        return str(priority) if priority else value
    return value


def apply_status_rules(issue: Issue, previous_status_name: Optional[str]) -> None:
    """Keep every write path consistent with the process after a status change.

    Validates the state is allowed for the item's type, and sets Reason and the
    closed date the same way the work item form does. Raises ValueError when the
    state is not valid for the type.
    """
    current_name = issue.status.name if issue.status else None
    if current_name == previous_status_name:
        return
    work_item_type = ado_type(issue)
    state = STORAGE_TO_STATE.get(current_name or "", current_name or "")
    allowed = STATES_BY_TYPE.get(work_item_type)
    if allowed and state not in allowed:
        raise ValueError(f"'{state}' is not a valid state for a {work_item_type}")
    issue.reason = default_reason(work_item_type, state)
    issue.closed_at = datetime.utcnow() if state == "Closed" else None


def soft_delete(issue: Issue, user_id: int) -> None:
    """Move an item to the recycle bin. It disappears from every query."""
    issue.deleted_at = datetime.utcnow()
    issue.deleted_by = user_id


# ---------------------------------------------------------------------------
# Deletion
# ---------------------------------------------------------------------------


def detach_issue_for_delete(db: Session, issue: Issue) -> None:
    """Clear the references that would otherwise block deleting an issue."""
    db.query(Issue).filter(Issue.parent_issue_id == issue.issue_id).update(
        {Issue.parent_issue_id: None}, synchronize_session=False
    )
    db.query(IssueLink).filter(
        (IssueLink.issue_id_from == issue.issue_id) | (IssueLink.issue_id_to == issue.issue_id)
    ).delete(synchronize_session=False)
    db.query(Notification).filter(Notification.related_issue_id == issue.issue_id).update(
        {Notification.related_issue_id: None}, synchronize_session=False
    )
    db.query(RoadmapItem).filter(RoadmapItem.issue_id == issue.issue_id).update(
        {RoadmapItem.issue_id: None}, synchronize_session=False
    )
    db.flush()
    db.expire(issue, ["children", "outgoing_links", "incoming_links"])


# ---------------------------------------------------------------------------
# Queries
# ---------------------------------------------------------------------------

QUERY_FIELDS = {
    "id": "number",
    "type": "string",
    "title": "string",
    "state": "string",
    "assigned_to": "person",
    "created_by": "person",
    "tags": "tags",
    "area_path": "path",
    "iteration_path": "path",
    "priority": "number",
    "story_points": "number",
    "remaining_work": "number",
    "activity": "string",
    "description": "string",
    "created_at": "date",
    "changed_at": "date",
    "closed_at": "date",
    "parent_id": "number",
}

OPERATORS = {"=", "<>", ">", "<", ">=", "<=", "contains", "not contains", "under", "not under", "in", "is empty", "is not empty"}


@dataclass
class QueryMacros:
    me: str
    today: date
    current_iteration_path: Optional[str]


def _resolve_macro(value: Any, macros: QueryMacros) -> Any:
    if not isinstance(value, str):
        return value
    token = value.strip()
    lowered = token.lower()
    if lowered == "@me":
        return macros.me
    if lowered == "@currentiteration":
        return macros.current_iteration_path or ""
    if lowered.startswith("@today"):
        rest = lowered[len("@today"):].replace(" ", "")
        offset = 0
        if rest:
            try:
                offset = int(rest)
            except ValueError:
                offset = 0
        return (macros.today + timedelta(days=offset)).isoformat()
    return token


def _field_value(item: dict[str, Any], name: str) -> Any:
    value = item.get(name)
    if QUERY_FIELDS.get(name) == "person":
        return value["username"] if value else None
    return value


def _as_date(value: Any) -> Optional[date]:
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return datetime.fromisoformat(str(value)[:10]).date()
    except ValueError:
        return None


def _match_person(actual: Optional[str], expected: str, item_person: Optional[dict]) -> bool:
    expected_lower = expected.lower()
    if actual and actual.lower() == expected_lower:
        return True
    return bool(item_person and item_person.get("display_name", "").lower() == expected_lower)


def evaluate_clause(item: dict[str, Any], clause: dict[str, Any], macros: QueryMacros) -> bool:
    name = clause.get("field", "")
    operator = (clause.get("operator") or "=").lower()
    kind = QUERY_FIELDS.get(name)
    if kind is None or operator not in OPERATORS:
        return True
    raw = _field_value(item, name)
    expected = _resolve_macro(clause.get("value", ""), macros)

    if operator == "is empty":
        return raw in (None, "", [])
    if operator == "is not empty":
        return raw not in (None, "", [])

    if kind == "tags":
        tags = [tag.lower() for tag in (raw or [])]
        wanted = str(expected).lower()
        if operator in ("contains", "="):
            return wanted in tags
        if operator in ("not contains", "<>"):
            return wanted not in tags
        return True

    if kind == "path":
        actual = (raw or "").lower()
        wanted = str(expected).lower().rstrip("\\")
        is_under = actual == wanted or actual.startswith(wanted + "\\")
        if operator == "under":
            return is_under
        if operator == "not under":
            return not is_under
        if operator == "=":
            return actual == wanted
        if operator == "<>":
            return actual != wanted
        if operator == "contains":
            return wanted in actual
        if operator == "not contains":
            return wanted not in actual
        return True

    if kind == "person":
        person = item.get(name)
        if operator == "in":
            return any(_match_person(raw, part.strip(), person) for part in str(expected).split(","))
        matched = _match_person(raw, str(expected), person)
        if operator == "=":
            return matched
        if operator == "<>":
            return not matched
        if operator == "contains":
            haystack = f"{raw or ''} {person.get('display_name', '') if person else ''}".lower()
            return str(expected).lower() in haystack
        if operator == "not contains":
            haystack = f"{raw or ''} {person.get('display_name', '') if person else ''}".lower()
            return str(expected).lower() not in haystack
        return True

    if kind in ("number", "date"):
        if kind == "number":
            try:
                wanted_value: Any = float(expected)
            except (TypeError, ValueError):
                return operator in ("<>",)
            actual_value: Any = float(raw) if raw is not None else None
        else:
            wanted_value = _as_date(expected)
            actual_value = _as_date(raw)
            if wanted_value is None:
                return True
        if operator == "in" and kind == "number":
            options = {float(part) for part in str(clause.get("value", "")).split(",") if part.strip()}
            return actual_value in options
        if actual_value is None:
            return operator == "<>"
        return {
            "=": actual_value == wanted_value,
            "<>": actual_value != wanted_value,
            ">": actual_value > wanted_value,
            "<": actual_value < wanted_value,
            ">=": actual_value >= wanted_value,
            "<=": actual_value <= wanted_value,
        }.get(operator, True)

    actual_text = "" if raw is None else str(raw)
    if operator == "in":
        return actual_text.lower() in {part.strip().lower() for part in str(expected).split(",")}
    if operator == "=":
        return actual_text.lower() == str(expected).lower()
    if operator == "<>":
        return actual_text.lower() != str(expected).lower()
    if operator == "contains":
        return str(expected).lower() in actual_text.lower()
    if operator == "not contains":
        return str(expected).lower() not in actual_text.lower()
    return True


def run_query(items: list[dict[str, Any]], definition: dict[str, Any], macros: QueryMacros) -> list[dict[str, Any]]:
    """Evaluate a flat clause list left to right with AND/OR, ADO style.

    AND binds tighter than OR, so ``A and B or C`` reads as ``(A and B) or C``,
    which is how the ADO editor groups ungrouped clauses.
    """
    clauses = [clause for clause in definition.get("clauses", []) if clause.get("field")]

    def matches(item: dict[str, Any]) -> bool:
        if not clauses:
            return True
        groups: list[list[dict[str, Any]]] = [[]]
        for index, clause in enumerate(clauses):
            if index > 0 and (clause.get("and_or") or "and").lower() == "or":
                groups.append([])
            groups[-1].append(clause)
        return any(all(evaluate_clause(item, clause, macros) for clause in group) for group in groups)

    result = [item for item in items if matches(item)]
    sort = definition.get("sort") or {"field": "id", "direction": "desc"}
    sort_field = sort.get("field", "id")
    reverse = (sort.get("direction") or "asc").lower() == "desc"

    def sort_key(item: dict[str, Any]) -> tuple:
        value = _field_value(item, sort_field)
        if isinstance(value, list):
            value = ", ".join(value)
        if value is None:
            return (1, "")
        if isinstance(value, (int, float)):
            return (0, value)
        return (0, str(value).lower())

    result.sort(key=sort_key, reverse=reverse)
    return result
