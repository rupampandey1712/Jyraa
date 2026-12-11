import os
import uuid
from typing import Optional
from fastapi import UploadFile
from sqlalchemy.orm import Session
from app.models import IssueAttachment, Issue


from app.config import settings

UPLOAD_DIR = settings.upload_dir

# Files a browser or OS would execute. Downloads are already forced to
# "attachment" with nosniff, so this is a second line of defence.
BLOCKED_EXTENSIONS = {
    ".exe", ".dll", ".msi", ".bat", ".cmd", ".com", ".scr", ".ps1", ".vbs", ".js", ".jse",
    ".wsf", ".hta", ".html", ".htm", ".xhtml", ".svg", ".sh", ".jar", ".apk", ".lnk", ".reg",
}
CHUNK = 1024 * 1024


class UploadRejected(ValueError):
    pass


def ensure_upload_dir():
    os.makedirs(UPLOAD_DIR, exist_ok=True)


def clean_filename(name: str) -> str:
    """Keep the name people see, without paths or control characters."""
    base = os.path.basename((name or "").replace("\\", "/")).strip()
    base = "".join(ch for ch in base if ch.isprintable() and ch not in '<>:"/\\|?*')
    return (base or "attachment")[:200]


def save_upload_file(upload_file: UploadFile, user_id: int) -> dict:
    ensure_upload_dir()
    filename = clean_filename(upload_file.filename or "")
    extension = os.path.splitext(filename)[1].lower()
    if extension in BLOCKED_EXTENSIONS:
        raise UploadRejected(f"{extension} files can't be attached. Zip the file first if you need to share it.")

    limit = settings.max_upload_mb * 1024 * 1024
    file_path = os.path.join(UPLOAD_DIR, f"{uuid.uuid4()}{extension}")
    size = 0
    try:
        # Stream to disk in chunks so a large upload never sits in memory whole.
        with open(file_path, "wb") as out:
            while True:
                chunk = upload_file.file.read(CHUNK)
                if not chunk:
                    break
                size += len(chunk)
                if size > limit:
                    raise UploadRejected(f"Attachments are limited to {settings.max_upload_mb} MB")
                out.write(chunk)
    except Exception:
        if os.path.exists(file_path):
            os.remove(file_path)
        raise

    return {
        "filename": filename,
        "file_path": file_path,
        "file_size": size,
        "mime_type": (upload_file.content_type or "application/octet-stream")[:100],
    }


def create_attachment(
    db: Session,
    issue_id: int,
    user_id: int,
    upload_file: UploadFile
) -> IssueAttachment:
    file_info = save_upload_file(upload_file, user_id)

    attachment = IssueAttachment(
        issue_id=issue_id,
        user_id=user_id,
        filename=file_info["filename"],
        file_path=file_info["file_path"],
        file_size=file_info["file_size"],
        mime_type=file_info["mime_type"]
    )

    db.add(attachment)
    db.commit()
    db.refresh(attachment)
    return attachment


def get_attachment(db: Session, attachment_id: int) -> Optional[IssueAttachment]:
    return db.query(IssueAttachment).filter(IssueAttachment.attachment_id == attachment_id).first()


def get_issue_attachments(db: Session, issue_id: int) -> list:
    return db.query(IssueAttachment).filter(IssueAttachment.issue_id == issue_id).all()


def delete_attachment(db: Session, attachment_id: int) -> bool:
    attachment = get_attachment(db, attachment_id)
    if not attachment:
        return False

    try:
        if os.path.exists(attachment.file_path):
            os.remove(attachment.file_path)
    except Exception:
        pass

    db.delete(attachment)
    db.commit()
    return True