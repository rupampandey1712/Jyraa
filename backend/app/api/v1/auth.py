import secrets
from datetime import datetime, timedelta
from typing import Optional
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy import func
from sqlalchemy.orm import Session

from app import mfa, schemas, sso
from app.api.v1.dependencies import get_current_user, oauth2_scheme
from app.auth import create_access_token, decode_token, get_password_hash, verify_password
from app.config import settings
from app.crud import crud_user
from app.database import get_db
from app.models import RevokedToken, User
from app.security import client_ip, login_throttle

router = APIRouter(prefix="/auth", tags=["authentication"])

MFA_CHALLENGE_LIFETIME = timedelta(minutes=5)


def _is_https(request: Request) -> bool:
    return request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"


def _set_session_cookie(request: Request, response: Response, token: str) -> None:
    response.set_cookie(
        key=settings.session_cookie_name,
        value=token,
        max_age=settings.access_token_expire_minutes * 60,
        httponly=True,
        secure=_is_https(request),
        samesite="lax",
        path="/",
    )


def _session_token(user: User) -> str:
    # jti identifies this one session, so signing out can revoke it alone.
    return create_access_token(
        data={"sub": user.username, "ver": int(user.token_version or 0), "jti": secrets.token_urlsafe(18)}
    )


# Compared against when the username doesn't exist, so a miss takes as long as a
# wrong password and response time doesn't reveal which usernames are real.
_DUMMY_HASH = get_password_hash(secrets.token_urlsafe(24))


def _revoke(db: Session, token: Optional[str]) -> None:
    """Record a session token as ended. Invalid or already-expired tokens need nothing."""
    payload = decode_token(token) if token else None
    if not payload or payload.get("purpose") or not payload.get("jti") or not payload.get("exp"):
        return
    now = datetime.utcnow()
    expires_at = datetime.utcfromtimestamp(int(payload["exp"]))
    db.query(RevokedToken).filter(RevokedToken.expires_at < now).delete(synchronize_session=False)
    if expires_at > now and db.get(RevokedToken, payload["jti"]) is None:
        db.add(RevokedToken(jti=payload["jti"], expires_at=expires_at))
    db.commit()


def _start_session(request: Request, response: Response, user: User) -> dict:
    token = _session_token(user)
    _set_session_cookie(request, response, token)
    return {"access_token": token, "token_type": "bearer"}


def _too_many(wait: int) -> HTTPException:
    minutes = max(1, round(wait / 60))
    return HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail=f"Too many failed attempts. Try again in about {minutes} minute{'s' if minutes != 1 else ''}.",
        headers={"Retry-After": str(wait)},
    )


@router.post("/login", response_model=schemas.LoginResult, response_model_exclude_none=True)
async def login(request: Request, response: Response, db: Session = Depends(get_db)):
    """Check the password. Returns a session, or a second-factor challenge when MFA is on."""
    content_type = request.headers.get("content-type", "")
    if "application/json" in content_type:
        body = await request.json()
        username, password = body.get("username"), body.get("password")
    else:
        form_data = await request.form()
        username, password = form_data.get("username"), form_data.get("password")

    if not username or not password:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Username and password are required")

    ip = client_ip(request.headers, request.client)
    wait = login_throttle.retry_after(username, ip)
    if wait:
        raise _too_many(wait)

    user = crud_user.get_by_username(db, username=username)
    password_ok = verify_password(password, user.password_hash if user else _DUMMY_HASH)
    if not user or not password_ok:
        login_throttle.record_failure(username, ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect username or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not user.is_active:
        raise HTTPException(status_code=400, detail="Inactive user")
    if not settings.password_login_enabled and not user.is_admin:
        raise HTTPException(status_code=403, detail="Password sign-in is turned off. Use single sign-on.")

    login_throttle.record_success(username, ip)

    if user.mfa_enabled:
        challenge = create_access_token(
            data={"sub": user.username, "ver": int(user.token_version or 0), "purpose": "mfa"},
            expires_delta=MFA_CHALLENGE_LIFETIME,
        )
        return {"mfa_required": True, "mfa_token": challenge}

    return _start_session(request, response, user)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    bearer: Optional[str] = Depends(oauth2_scheme),
):
    """End this session: the token is revoked, not just the cookie removed.

    A copy of the token (from a proxy log, a shared machine, a stolen cookie) stops
    working at once instead of staying valid until it expires.
    """
    for token in {bearer, request.cookies.get(settings.session_cookie_name)}:
        _revoke(db, token)
    response.delete_cookie(settings.session_cookie_name, path="/")
    return None


@router.post("/logout-all", status_code=status.HTTP_204_NO_CONTENT)
def logout_everywhere(response: Response, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Revoke every session and API token this user holds, on every device."""
    current_user.token_version = int(current_user.token_version or 0) + 1
    db.add(current_user)
    db.commit()
    response.delete_cookie(settings.session_cookie_name, path="/")
    return None


def _registration_open(db: Session) -> tuple[bool, bool]:
    """(may sign up, is the first account). The first account on an empty database
    may always sign up, so a new installation has a way to get its administrator."""
    first = db.query(func.count(User.user_id)).scalar() == 0
    return settings.self_registration_enabled or first, first


@router.post("/register", response_model=schemas.UserResponse, status_code=status.HTTP_201_CREATED)
def register(user: schemas.UserCreate, db: Session = Depends(get_db)):
    """Sign up, when self-registration is on. New accounts see nothing until a project adds them."""
    if not settings.password_login_enabled:
        raise HTTPException(status_code=403, detail="Accounts are created through single sign-on.")
    allowed, first = _registration_open(db)
    if not allowed:
        raise HTTPException(status_code=403, detail="Sign-up is turned off. Ask an administrator to add you.")
    if crud_user.get_by_username(db, username=user.username):
        raise HTTPException(status_code=400, detail="Username already registered")
    if crud_user.get_by_email(db, email=user.email):
        raise HTTPException(status_code=400, detail="Email already registered")

    db_user = User(
        username=user.username,
        email=user.email,
        display_name=user.display_name,
        password_hash=get_password_hash(user.password),
        is_admin=first,
    )
    db.add(db_user)
    db.commit()
    db.refresh(db_user)
    return db_user


# ---------------------------------------------------------------------------
# Multi-factor authentication (authenticator app)
# ---------------------------------------------------------------------------

def _check_second_factor(db: Session, user: User, code: str, ip: str) -> None:
    """Accept a current authenticator code or an unused recovery code, or raise.

    Failures count toward a lockout of their own, so codes cannot be guessed.
    """
    key = f"mfa:{user.username}"
    wait = login_throttle.retry_after(key, ip)
    if wait:
        raise _too_many(wait)
    if not user.mfa_secret:
        raise HTTPException(status_code=400, detail="Multi-factor authentication is not set up")
    try:
        secret = mfa.decrypt_secret(user.mfa_secret)
    except mfa.MfaKeyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    step = mfa.verify_totp(secret, code, user.mfa_last_used_step)
    if step is not None:
        user.mfa_last_used_step = step
    else:
        remaining = mfa.consume_recovery_code(user.mfa_recovery_codes, code) if user.mfa_enabled else None
        if remaining is None:
            login_throttle.record_failure(key, ip)
            raise HTTPException(status_code=400, detail="That code is not valid. Check your authenticator app and try again.")
        user.mfa_recovery_codes = remaining
    login_throttle.record_success(key, ip)
    db.add(user)
    db.commit()


@router.post("/mfa/verify", response_model=schemas.LoginResult, response_model_exclude_none=True)
def verify_mfa(payload: schemas.MfaVerify, request: Request, response: Response, db: Session = Depends(get_db)):
    """Second step of sign-in: trade the challenge and a code for a session."""
    claims = decode_token(payload.mfa_token)
    if not claims or claims.get("purpose") != "mfa":
        raise HTTPException(status_code=401, detail="The sign-in expired. Enter your password again.")
    user = crud_user.get_by_username(db, username=claims.get("sub") or "")
    if (
        user is None
        or not user.is_active
        or not user.mfa_enabled
        or int(claims.get("ver", 0)) != int(user.token_version or 0)
    ):
        raise HTTPException(status_code=401, detail="The sign-in expired. Enter your password again.")
    _check_second_factor(db, user, payload.code, client_ip(request.headers, request.client))
    return _start_session(request, response, user)


def _require_password_account(user: User) -> None:
    if user.auth_provider == "oidc":
        raise HTTPException(
            status_code=400,
            detail="Your sign-in is managed by your organization's identity provider; set up MFA there.",
        )


@router.get("/mfa")
def mfa_status(current_user: User = Depends(get_current_user)):
    """Whether this account uses a second factor, and whether it must."""
    managed = current_user.auth_provider == "oidc"
    return {
        "enabled": bool(current_user.mfa_enabled),
        "required": settings.mfa_required and not managed,
        "managed_by_identity_provider": managed,
        "recovery_codes_left": mfa.recovery_codes_left(current_user.mfa_recovery_codes) if current_user.mfa_enabled else 0,
    }


@router.post("/mfa/setup")
def mfa_setup(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Start enrolment: a new secret to add to an authenticator app. Not active until confirmed."""
    _require_password_account(current_user)
    if current_user.mfa_enabled:
        raise HTTPException(status_code=409, detail="Multi-factor authentication is already on. Turn it off first to change authenticator.")
    secret = mfa.new_secret()
    current_user.mfa_secret = mfa.encrypt_secret(secret)
    current_user.mfa_last_used_step = None
    db.add(current_user)
    db.commit()
    return {
        "secret": secret,
        "otpauth_uri": mfa.provisioning_uri(secret, current_user.email or current_user.username),
    }


@router.post("/mfa/enable")
def mfa_enable(
    payload: schemas.MfaCode,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Confirm enrolment with a first code. Returns recovery codes, shown only this once.

    Sessions opened before MFA was on are ended everywhere else; this browser
    gets a fresh session.
    """
    _require_password_account(current_user)
    if current_user.mfa_enabled:
        raise HTTPException(status_code=409, detail="Multi-factor authentication is already on.")
    if not current_user.mfa_secret:
        raise HTTPException(status_code=400, detail="Start setup first.")
    _check_second_factor(db, current_user, payload.code, client_ip(request.headers, request.client))

    codes, stored = mfa.new_recovery_codes()
    current_user.mfa_enabled = True
    current_user.mfa_recovery_codes = stored
    current_user.token_version = int(current_user.token_version or 0) + 1
    db.add(current_user)
    db.commit()
    session = _start_session(request, response, current_user)
    return {"recovery_codes": codes, **session}


@router.post("/mfa/disable", status_code=status.HTTP_204_NO_CONTENT)
def mfa_disable(
    payload: schemas.MfaCode,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Turn MFA off. Needs a current code, so a stolen session alone cannot do it."""
    if not current_user.mfa_enabled:
        raise HTTPException(status_code=400, detail="Multi-factor authentication is not on.")
    if settings.mfa_required and current_user.auth_provider != "oidc":
        raise HTTPException(status_code=403, detail="Your organization requires multi-factor authentication.")
    _check_second_factor(db, current_user, payload.code, client_ip(request.headers, request.client))
    current_user.mfa_enabled = False
    current_user.mfa_secret = None
    current_user.mfa_recovery_codes = None
    current_user.mfa_last_used_step = None
    db.add(current_user)
    db.commit()
    return None


@router.post("/mfa/recovery-codes")
def mfa_new_recovery_codes(
    payload: schemas.MfaCode,
    request: Request,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Replace all recovery codes. The old ones stop working."""
    if not current_user.mfa_enabled:
        raise HTTPException(status_code=400, detail="Multi-factor authentication is not on.")
    _check_second_factor(db, current_user, payload.code, client_ip(request.headers, request.client))
    codes, stored = mfa.new_recovery_codes()
    current_user.mfa_recovery_codes = stored
    db.add(current_user)
    db.commit()
    return {"recovery_codes": codes}


# ---------------------------------------------------------------------------
# Single sign-on (OpenID Connect)
# ---------------------------------------------------------------------------

@router.get("/sso/config")
def sso_config(db: Session = Depends(get_db)):
    """What the sign-in page should offer. Public: it is shown before sign-in."""
    registration_open, _ = _registration_open(db)
    return {
        "enabled": settings.sso_enabled,
        "display_name": settings.oidc_display_name,
        "password_login": settings.password_login_enabled,
        "self_registration": settings.password_login_enabled and registration_open,
        "project_creation": "everyone" if settings.anyone_can_create_projects else "admins",
    }


def _sso_failure(message: str) -> RedirectResponse:
    response = RedirectResponse(f"{settings.frontend_base_url}/login?{urlencode({'sso_error': message})}", status_code=302)
    response.delete_cookie(sso.STATE_COOKIE, path=sso.STATE_COOKIE_PATH)
    return response


@router.get("/sso/login")
def sso_login(request: Request, next: Optional[str] = None):
    """Send the browser to the identity provider."""
    try:
        url, state_cookie = sso.begin(next)
    except sso.SSOError as exc:
        return _sso_failure(str(exc))
    response = RedirectResponse(url, status_code=302)
    response.set_cookie(
        key=sso.STATE_COOKIE,
        value=state_cookie,
        max_age=int(sso.STATE_LIFETIME.total_seconds()),
        httponly=True,
        secure=_is_https(request),
        samesite="lax",
        path=sso.STATE_COOKIE_PATH,
    )
    return response


@router.get("/sso/callback")
def sso_callback(
    request: Request,
    code: Optional[str] = None,
    state: Optional[str] = None,
    error: Optional[str] = None,
    error_description: Optional[str] = None,
    db: Session = Depends(get_db),
):
    """The identity provider sends the browser back here with a one-time code."""
    try:
        if error:
            raise sso.SSOError(f"The identity provider reported: {(error_description or error)[:200]}")
        flow = sso.read_state(request.cookies.get(sso.STATE_COOKIE), state)
        if not code:
            raise sso.SSOError("The identity provider did not return a sign-in code.")
        claims = sso.exchange(code, flow)
        user = sso.resolve_user(db, claims)
        if not user.is_active:
            raise sso.SSOError("This account is disabled.")
    except sso.SSOError as exc:
        return _sso_failure(str(exc))

    response = RedirectResponse(f"{settings.frontend_base_url}{sso.safe_next(flow.get('next'))}", status_code=302)
    _set_session_cookie(request, response, _session_token(user))
    response.delete_cookie(sso.STATE_COOKIE, path=sso.STATE_COOKIE_PATH)
    return response
