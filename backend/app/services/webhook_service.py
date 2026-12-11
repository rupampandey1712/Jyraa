"""Outgoing webhooks: target validation, event fan-out, and signed delivery."""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import logging
import socket
from datetime import datetime
from typing import Any, Optional
from urllib.parse import urlparse

from sqlalchemy.orm import Session

from app.config import settings
from app.models import BackgroundTask, Webhook

logger = logging.getLogger(__name__)

EVENTS = ["workitem.created", "workitem.updated", "workitem.deleted", "workitem.restored"]


class UnsafeWebhookTarget(ValueError):
    pass


def _is_private(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    return (
        ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast
        or ip.is_reserved or ip.is_unspecified
    )


def validate_target_url(url: str, *, resolve: bool = True) -> str:
    """Reject URLs that would make the server call into its own network.

    Without this, anyone who can create a webhook can make the API server request
    internal services (cloud metadata endpoints, admin panels, the database host)
    and, through the test button, read part of the reply. The host is resolved and
    every address checked, and it is checked again at delivery time so a DNS
    record changed after creation cannot slip through.
    """
    parsed = urlparse((url or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise UnsafeWebhookTarget("Webhook URLs must be absolute http:// or https:// addresses")
    if parsed.username or parsed.password:
        raise UnsafeWebhookTarget("Put credentials in the webhook secret, not in the URL")
    if settings.allow_private_webhook_targets or not resolve:
        return url.strip()
    host = parsed.hostname
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise UnsafeWebhookTarget(f"Cannot resolve host '{host}'") from exc
    for info in infos:
        if _is_private(info[4][0]):
            raise UnsafeWebhookTarget(
                "Webhook URLs cannot point at private, loopback or link-local addresses "
                "(set ALLOW_PRIVATE_WEBHOOK_TARGETS=true for on-premises targets)"
            )
    return url.strip()


def _subscribes(webhook: Webhook, event: str) -> bool:
    try:
        events = json.loads(webhook.events or "[]")
    except ValueError:
        return False
    return "*" in events or event in events


def emit_event(db: Session, project_id: int, event: str, data: dict[str, Any]) -> int:
    """Queue a delivery for every active webhook in the project subscribed to `event`.

    Queued, not sent inline: a slow or dead receiver must never delay the user's
    save. The background worker delivers and retries.
    """
    try:
        hooks = db.query(Webhook).filter(Webhook.project_id == project_id, Webhook.is_active == True).all()  # noqa: E712
        queued = 0
        for hook in hooks:
            if not _subscribes(hook, event):
                continue
            body = {"event": event, "sent_at": datetime.utcnow().isoformat() + "Z", "project_id": project_id, "data": data}
            db.add(
                BackgroundTask(
                    task_type="webhook",
                    priority=0,
                    payload=json.dumps({"webhook_id": hook.webhook_id, "body": body, "attempt": 1}, default=str),
                )
            )
            queued += 1
        if queued:
            db.commit()
        return queued
    except Exception:
        logger.exception("Could not queue webhook event %s for project %s", event, project_id)
        db.rollback()
        return 0


def sign(secret: Optional[str], payload: bytes) -> Optional[str]:
    if not secret:
        return None
    return "sha256=" + hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()


def deliver(webhook: Webhook, body: dict[str, Any], timeout: float = 10.0) -> dict[str, Any]:
    """POST one event. Raises on network failure or a non-2xx reply."""
    import httpx

    validate_target_url(webhook.url)
    payload = json.dumps(body, default=str).encode()
    headers = {"Content-Type": "application/json", "User-Agent": "ZYRAA-Webhooks/1.0", "X-Zyraa-Event": body.get("event", "")}
    signature = sign(webhook.secret, payload)
    if signature:
        headers["X-Zyraa-Signature"] = signature
    # follow_redirects=False: a redirect could otherwise bounce the request to an internal address.
    with httpx.Client(timeout=timeout, follow_redirects=False) as client:
        response = client.post(webhook.url, content=payload, headers=headers)
    if response.status_code >= 300:
        raise RuntimeError(f"Receiver answered HTTP {response.status_code}")
    return {"status_code": response.status_code}
