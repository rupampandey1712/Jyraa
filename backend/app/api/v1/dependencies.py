from typing import Optional

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session

from app.auth import decode_token
from app.config import settings
from app.crud import crud_user
from app.database import get_db
from app.models import RevokedToken, User

# auto_error=False: the browser authenticates with the session cookie instead.
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
CSRF_HEADER = "x-requested-with"


def get_current_user(
    request: Request,
    bearer: Optional[str] = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
) -> User:
    """Resolve the signed-in user from a Bearer token or the session cookie.

    API clients (scripts, MCP, Swagger) send a Bearer token. The web app uses an
    httpOnly cookie, which page scripts cannot read, so an XSS bug cannot lift a
    session. Cookie-authenticated writes must also carry X-Requested-With: a
    custom header forces a CORS preflight, so another site cannot forge them.
    """
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )

    token = bearer
    from_cookie = False
    if not token:
        token = request.cookies.get(settings.session_cookie_name)
        from_cookie = bool(token)
    if not token:
        raise credentials_exception

    if from_cookie and request.method not in SAFE_METHODS and not request.headers.get(CSRF_HEADER):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Missing X-Requested-With header")

    payload = decode_token(token)
    # Tokens with a purpose (a second-factor challenge, SSO state) are steps of
    # a sign-in, not sessions: a password alone must not open the app.
    if payload is None or payload.get("purpose"):
        raise credentials_exception

    username: Optional[str] = payload.get("sub")
    if username is None:
        raise credentials_exception

    user = crud_user.get_by_username(db, username=username)
    if user is None or not user.is_active:
        raise credentials_exception

    # Tokens carry the user's token_version; signing out everywhere bumps it.
    if int(payload.get("ver", 0)) != int(user.token_version or 0):
        raise credentials_exception

    # Signing out of one browser revokes that one token.
    jti = payload.get("jti")
    if jti and db.get(RevokedToken, jti) is not None:
        raise credentials_exception

    if _must_enrol_mfa(user) and not _enrolment_path(request.url.path):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=MFA_ENROLMENT_REQUIRED)

    return user


MFA_ENROLMENT_REQUIRED = "mfa_enrollment_required"
# What an account that still has to set up MFA may reach: its profile, and the
# auth routes (enrolment itself, sign out).
_ENROLMENT_PATHS = ("/api/v1/auth/", "/api/v1/users/me")


def _must_enrol_mfa(user: User) -> bool:
    return settings.mfa_required and user.auth_provider != "oidc" and not user.mfa_enabled


def _enrolment_path(path: str) -> bool:
    return any(path == prefix.rstrip("/") or path.startswith(prefix) for prefix in _ENROLMENT_PATHS)


def get_current_active_user(current_user: User = Depends(get_current_user)) -> User:
    """Kept for existing imports; inactive users are already rejected above."""
    return current_user


def require_admin(current_user: User = Depends(get_current_user)) -> User:
    from app.services.permission_service import has_admin_permissions

    if not has_admin_permissions(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Organization administrator required")
    return current_user
