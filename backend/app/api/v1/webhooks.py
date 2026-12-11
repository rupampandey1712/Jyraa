import json
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.v1.access_control import require_project_access, require_project_permission
from app.api.v1.dependencies import get_current_user
from app.database import get_db
from app.models import Project, User, Webhook
from app.services.webhook_service import EVENTS, UnsafeWebhookTarget, deliver, validate_target_url

router = APIRouter(prefix="/webhooks", tags=["webhooks"])


class WebhookCreate(BaseModel):
    project_id: int
    name: str = Field(..., min_length=1, max_length=200)
    url: str = Field(..., max_length=1000)
    events: List[str] = ["*"]
    secret: Optional[str] = Field(None, max_length=255)


class WebhookUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    url: Optional[str] = Field(None, max_length=1000)
    events: Optional[List[str]] = None
    secret: Optional[str] = Field(None, max_length=255)
    is_active: Optional[bool] = None


def _serialize(webhook: Webhook) -> dict:
    # The signing secret is write-only: report whether one is set, never its value.
    return {
        "webhook_id": webhook.webhook_id,
        "project_id": webhook.project_id,
        "name": webhook.name,
        "url": webhook.url,
        "events": json.loads(webhook.events or "[]"),
        "is_active": webhook.is_active,
        "has_secret": bool(webhook.secret),
    }


def _check_events(events: List[str]) -> List[str]:
    unknown = [event for event in events if event != "*" and event not in EVENTS]
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown events: {', '.join(unknown)}. Use * or any of {', '.join(EVENTS)}")
    return events or ["*"]


def _check_url(url: str) -> str:
    try:
        return validate_target_url(url)
    except UnsafeWebhookTarget as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _owned(db: Session, webhook_id: int, user: User) -> Webhook:
    webhook = db.query(Webhook).filter(Webhook.webhook_id == webhook_id).first()
    if not webhook:
        raise HTTPException(status_code=404, detail="Webhook not found")
    require_project_permission(db, user, webhook.project_id, "webhook.manage")
    return webhook


@router.get("/events", response_model=List[str])
def list_events(current_user: User = Depends(get_current_user)):
    return EVENTS


@router.post("/", response_model=dict, status_code=status.HTTP_201_CREATED)
def create_webhook(payload: WebhookCreate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    project = db.query(Project).filter(Project.project_id == payload.project_id).first()
    if not project:
        raise HTTPException(status_code=404, detail="Project not found")
    require_project_permission(db, current_user, project.project_id, "webhook.manage")
    webhook = Webhook(
        project_id=project.project_id,
        name=payload.name.strip(),
        url=_check_url(payload.url),
        events=json.dumps(_check_events(payload.events)),
        secret=payload.secret or None,
        created_by=current_user.user_id,
    )
    db.add(webhook)
    db.commit()
    db.refresh(webhook)
    return _serialize(webhook)


@router.get("/", response_model=List[dict])
def get_webhooks(project_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    require_project_access(db, current_user, project_id)
    return [_serialize(w) for w in db.query(Webhook).filter(Webhook.project_id == project_id).all()]


@router.put("/{webhook_id}", response_model=dict)
def update_webhook(webhook_id: int, payload: WebhookUpdate, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    webhook = _owned(db, webhook_id, current_user)
    data = payload.model_dump(exclude_unset=True)
    if "name" in data and data["name"]:
        webhook.name = data["name"].strip()
    if "url" in data and data["url"]:
        webhook.url = _check_url(data["url"])
    if "events" in data and data["events"] is not None:
        webhook.events = json.dumps(_check_events(data["events"]))
    if "secret" in data:
        webhook.secret = data["secret"] or None
    if "is_active" in data and data["is_active"] is not None:
        webhook.is_active = data["is_active"]
    db.commit()
    db.refresh(webhook)
    return _serialize(webhook)


@router.delete("/{webhook_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_webhook(webhook_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    webhook = _owned(db, webhook_id, current_user)
    db.delete(webhook)
    db.commit()
    return None


@router.post("/{webhook_id}/test", response_model=dict)
async def test_webhook(webhook_id: int, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    webhook = _owned(db, webhook_id, current_user)
    body = {"event": "webhook.test", "source": "ZYRAA", "webhook_id": webhook.webhook_id, "project_id": webhook.project_id}
    try:
        # deliver() is blocking (DNS check + HTTP); keep it off the event loop.
        result = await run_in_threadpool(deliver, webhook, body)
        return {"ok": True, **result}
    except UnsafeWebhookTarget as exc:
        return {"ok": False, "error": str(exc)}
    except Exception as exc:  # noqa: BLE001 - report the receiver's failure to the caller
        # Only the outcome is returned, never the receiver's response body.
        return {"ok": False, "error": str(exc)[:300]}
