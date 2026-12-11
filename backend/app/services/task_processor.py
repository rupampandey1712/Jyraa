import json
import logging
from datetime import datetime
from sqlalchemy.orm import Session
from app.database import SessionLocal
from app.models import BackgroundTask, EmailQueue
from app.services.email_service import send_email

logger = logging.getLogger(__name__)


MAX_WEBHOOK_ATTEMPTS = 3


def _claim(db: Session, task_id: int) -> bool:
    """Atomically move one task from pending to processing.

    The conditional UPDATE succeeds for exactly one caller, so two workers (or two
    server instances) polling at the same moment never run the same task twice.
    """
    claimed = (
        db.query(BackgroundTask)
        .filter(BackgroundTask.task_id == task_id, BackgroundTask.status == "pending")
        .update({BackgroundTask.status: "processing", BackgroundTask.started_at: datetime.utcnow()}, synchronize_session=False)
    )
    db.commit()
    return claimed == 1


def process_pending_tasks(limit: int = 20) -> int:
    """Run up to `limit` pending tasks. Returns how many were attempted."""
    db: Session = SessionLocal()
    attempted = 0
    try:
        candidates = [
            row.task_id
            for row in db.query(BackgroundTask.task_id)
            .filter(BackgroundTask.status == "pending")
            .order_by(BackgroundTask.priority.desc(), BackgroundTask.created_at)
            .limit(limit)
            .all()
        ]
        for task_id in candidates:
            if not _claim(db, task_id):
                continue
            task = db.query(BackgroundTask).filter(BackgroundTask.task_id == task_id).first()
            attempted += 1
            try:
                if task.task_type == "email":
                    result = process_email_task(db, task)
                elif task.task_type == "notification":
                    result = process_notification_task(db, task)
                elif task.task_type == "webhook":
                    result = process_webhook_task(db, task)
                else:
                    raise ValueError(f"Unknown task type: {task.task_type}")
                task.status = "completed"
                task.result = json.dumps(result, default=str)
                task.completed_at = datetime.utcnow()
            except Exception as exc:  # noqa: BLE001 - a task failure must not stop the queue
                db.rollback()
                task = db.query(BackgroundTask).filter(BackgroundTask.task_id == task_id).first()
                payload = json.loads(task.payload or "{}")
                attempt = int(payload.get("attempt", 1))
                if task.task_type == "webhook" and attempt < MAX_WEBHOOK_ATTEMPTS:
                    payload["attempt"] = attempt + 1
                    task.payload = json.dumps(payload, default=str)
                    task.status = "pending"
                    task.error_message = f"Attempt {attempt} failed: {exc}"
                    logger.warning("Task %s attempt %s failed, will retry: %s", task_id, attempt, exc)
                else:
                    task.status = "failed"
                    task.error_message = str(exc)
                    task.completed_at = datetime.utcnow()
                    logger.error("Task %s (%s) failed: %s", task_id, task.task_type, exc)
            db.commit()
    finally:
        db.close()
    return attempted


def process_webhook_task(db: Session, task: BackgroundTask) -> dict:
    from app.models import Webhook
    from app.services.webhook_service import deliver

    payload = json.loads(task.payload or "{}")
    webhook = db.query(Webhook).filter(Webhook.webhook_id == payload.get("webhook_id")).first()
    if webhook is None or not webhook.is_active:
        return {"skipped": "webhook removed or inactive"}
    return deliver(webhook, payload.get("body", {}))


# ---------------------------------------------------------------------------
# Worker thread
# ---------------------------------------------------------------------------

import threading  # noqa: E402

_worker_thread: "threading.Thread | None" = None
_worker_stop = threading.Event()


def _worker_loop(interval: float) -> None:
    logger.info("Background worker started (every %ss)", interval)
    while not _worker_stop.wait(interval):
        try:
            process_pending_tasks()
        except Exception:  # noqa: BLE001 - keep the worker alive through database blips
            logger.exception("Background worker cycle failed")


def start_background_worker(interval: float = 10) -> None:
    """Deliver emails, notifications and webhooks without anyone pressing a button."""
    global _worker_thread
    if _worker_thread is not None and _worker_thread.is_alive():
        return
    _worker_stop.clear()
    _worker_thread = threading.Thread(target=_worker_loop, args=(interval,), name="zyraa-worker", daemon=True)
    _worker_thread.start()


def stop_background_worker() -> None:
    _worker_stop.set()


def process_email_task(db: Session, task: BackgroundTask) -> dict:
    payload = json.loads(task.payload) if task.payload else {}
    email_id = payload.get("email_id")

    if not email_id:
        raise ValueError("No email_id in task payload")

    email = db.query(EmailQueue).filter(EmailQueue.email_id == email_id).first()
    if not email:
        raise ValueError(f"Email {email_id} not found")

    result = send_email(
        subject=email.subject,
        body=email.body_text or "",
        recipients=[email.recipient_email]
    )

    if result.get("sent"):
        email.status = "sent"
        email.sent_at = datetime.utcnow()
    else:
        email.status = "failed"
        email.error_message = result.get("reason", "Unknown error")

    db.commit()
    return result


def process_notification_task(db: Session, task: BackgroundTask) -> dict:
    from app.models import Notification, User

    payload = json.loads(task.payload) if task.payload else {}
    user_id = payload.get("user_id")
    notification_type = payload.get("type")
    title = payload.get("title")
    message = payload.get("message")
    issue_id = payload.get("issue_id")

    notification = Notification(
        user_id=user_id,
        type=notification_type,
        title=title,
        message=message,
        related_issue_id=issue_id
    )
    db.add(notification)
    db.commit()

    return {"notification_id": notification.notification_id}


def enqueue_email(
    recipient_email: str,
    subject: str,
    body_text: str,
    body_html: str = None,
    recipient_name: str = None,
    template_name: str = None,
    template_data: dict = None
) -> int:
    db: Session = SessionLocal()
    try:
        email = EmailQueue(
            recipient_email=recipient_email,
            recipient_name=recipient_name,
            subject=subject,
            body_html=body_html,
            body_text=body_text,
            template_name=template_name,
            template_data=json.dumps(template_data) if template_data else None
        )
        db.add(email)
        db.commit()
        db.refresh(email)

        task = BackgroundTask(
            task_type="email",
            priority=0,
            payload=json.dumps({"email_id": email.email_id})
        )
        db.add(task)
        db.commit()
        db.refresh(task)

        return task.task_id
    finally:
        db.close()


def enqueue_notification(
    user_id: int,
    notification_type: str,
    title: str,
    message: str,
    issue_id: int = None
) -> int:
    db: Session = SessionLocal()
    try:
        task = BackgroundTask(
            task_type="notification",
            priority=1,
            payload=json.dumps({
                "user_id": user_id,
                "type": notification_type,
                "title": title,
                "message": message,
                "issue_id": issue_id
            })
        )
        db.add(task)
        db.commit()
        db.refresh(task)
        return task.task_id
    finally:
        db.close()