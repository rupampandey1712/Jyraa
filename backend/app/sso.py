"""Single sign-on through OpenID Connect (authorization code flow with PKCE).

Works with any standard provider. For Microsoft Entra ID (what Azure DevOps
uses) set OIDC_ISSUER to https://login.microsoftonline.com/<tenant-id>/v2.0;
the multi-tenant "common" endpoint is not supported because its issuer varies.

The browser never handles tokens: the provider redirects to this API with a
one-time code, the API exchanges it server-side, verifies the ID token's
signature, issuer, audience and nonce, then sets the usual session cookie.
"""

from __future__ import annotations

import base64
import hashlib
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import urlencode

import httpx
from jose import JWTError, jwt
from sqlalchemy.orm import Session

from app.auth import get_password_hash
from app.config import settings
from app.models import User

STATE_COOKIE = "zyraa_sso"
STATE_COOKIE_PATH = "/api/v1/auth/sso"
STATE_LIFETIME = timedelta(minutes=10)
METADATA_TTL_SECONDS = 3600
SIGNING_ALGORITHMS = {"RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"}


class SSOError(Exception):
    """A sign-in that cannot complete. The message is safe to show the user."""


# ---------------------------------------------------------------------------
# Provider metadata (discovery document and signing keys), cached
# ---------------------------------------------------------------------------

_cache: dict[str, tuple[float, Any]] = {}
_cache_lock = threading.Lock()


def _http_get_json(url: str) -> Any:
    try:
        response = httpx.get(url, timeout=10.0)
        response.raise_for_status()
        return response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise SSOError("The identity provider could not be reached. Try again shortly.") from exc


def _cached(key: str, loader, force: bool = False) -> Any:
    now = time.monotonic()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and not force and now - hit[0] < METADATA_TTL_SECONDS:
            return hit[1]
    value = loader()
    with _cache_lock:
        _cache[key] = (now, value)
    return value


def _issuer() -> str:
    return (settings.oidc_issuer or "").rstrip("/")


def discovery() -> dict[str, Any]:
    def load() -> dict[str, Any]:
        document = _http_get_json(f"{_issuer()}/.well-known/openid-configuration")
        if str(document.get("issuer", "")).rstrip("/") != _issuer():
            raise SSOError("The identity provider's issuer does not match OIDC_ISSUER.")
        return document

    return _cached("discovery", load)


def _signing_key(kid: Optional[str]) -> dict[str, Any]:
    """The provider key with this id, refetching once in case keys were rotated."""
    for force in (False, True):
        keys = _cached("jwks", lambda: _http_get_json(discovery()["jwks_uri"]), force=force).get("keys", [])
        for key in keys:
            if kid is None or key.get("kid") == kid:
                return key
    raise SSOError("The sign-in token was signed with an unknown key.")


# ---------------------------------------------------------------------------
# Flow
# ---------------------------------------------------------------------------

def redirect_uri() -> str:
    return f"{settings.api_public_url.rstrip('/')}/api/v1/auth/sso/callback"


def safe_next(path: Optional[str]) -> str:
    """Only same-site paths: never let a sign-in redirect somewhere else."""
    if path and path.startswith("/") and not path.startswith("//") and "\\" not in path:
        return path
    return "/"


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def begin(next_path: Optional[str]) -> tuple[str, str]:
    """Return the provider URL to send the browser to, and the signed state cookie."""
    if not settings.sso_enabled:
        raise SSOError("Single sign-on is not configured.")
    state = secrets.token_urlsafe(24)
    nonce = secrets.token_urlsafe(24)
    verifier = secrets.token_urlsafe(48)
    cookie = jwt.encode(
        {
            "purpose": "sso",
            "state": state,
            "nonce": nonce,
            "verifier": verifier,
            "next": safe_next(next_path),
            "exp": datetime.now(timezone.utc) + STATE_LIFETIME,
        },
        settings.secret_key,
        algorithm=settings.algorithm,
    )
    params = {
        "response_type": "code",
        "client_id": settings.oidc_client_id,
        "redirect_uri": redirect_uri(),
        "scope": settings.oidc_scopes,
        "state": state,
        "nonce": nonce,
        "code_challenge": _b64url(hashlib.sha256(verifier.encode("ascii")).digest()),
        "code_challenge_method": "S256",
    }
    return f"{discovery()['authorization_endpoint']}?{urlencode(params)}", cookie


def read_state(cookie: Optional[str], state: Optional[str]) -> dict[str, Any]:
    if not cookie or not state:
        raise SSOError("The sign-in session expired. Start again.")
    try:
        payload = jwt.decode(cookie, settings.secret_key, algorithms=[settings.algorithm])
    except JWTError as exc:
        raise SSOError("The sign-in session expired. Start again.") from exc
    if payload.get("purpose") != "sso" or not secrets.compare_digest(str(payload.get("state")), state):
        raise SSOError("The sign-in response did not match this browser. Start again.")
    return payload


def exchange(code: str, flow: dict[str, Any]) -> dict[str, Any]:
    """Trade the one-time code for tokens and return the verified ID token claims."""
    data = {
        "grant_type": "authorization_code",
        "code": code,
        "redirect_uri": redirect_uri(),
        "client_id": settings.oidc_client_id,
        "code_verifier": flow["verifier"],
    }
    if settings.oidc_client_secret:
        data["client_secret"] = settings.oidc_client_secret
    try:
        response = httpx.post(discovery()["token_endpoint"], data=data, timeout=10.0)
    except httpx.HTTPError as exc:
        raise SSOError("The identity provider could not be reached. Try again shortly.") from exc
    if response.status_code != 200:
        raise SSOError("The identity provider refused the sign-in. Start again.")
    tokens = response.json()
    id_token = tokens.get("id_token")
    if not id_token:
        raise SSOError("The identity provider did not return an ID token.")

    try:
        header = jwt.get_unverified_header(id_token)
    except JWTError as exc:
        raise SSOError("The sign-in token is malformed.") from exc
    algorithm = header.get("alg")
    if algorithm not in SIGNING_ALGORITHMS:
        raise SSOError("The sign-in token uses an unsupported signature.")
    try:
        claims = jwt.decode(
            id_token,
            _signing_key(header.get("kid")),
            algorithms=[algorithm],
            audience=settings.oidc_client_id,
            issuer=discovery()["issuer"],
            access_token=tokens.get("access_token"),
        )
    except JWTError as exc:
        raise SSOError("The sign-in token could not be verified.") from exc
    if not secrets.compare_digest(str(claims.get("nonce", "")), str(flow["nonce"])):
        raise SSOError("The sign-in token was not issued for this sign-in. Start again.")
    return claims


# ---------------------------------------------------------------------------
# Accounts
# ---------------------------------------------------------------------------

def _email_from(claims: dict[str, Any]) -> str:
    # Entra ID often omits "email" but its preferred_username is the UPN.
    for key in ("email", "preferred_username", "upn"):
        value = str(claims.get(key) or "").strip().lower()
        if "@" in value:
            return value
    return ""


def _unique_username(db: Session, email: str, claims: dict[str, Any]) -> str:
    base = "".join(ch for ch in email.split("@")[0] if ch.isalnum() or ch in "._-")[:80] or "user"
    candidate, suffix = base, 1
    while db.query(User.user_id).filter(User.username == candidate).first():
        suffix += 1
        candidate = f"{base}{suffix}"
    return candidate


def resolve_user(db: Session, claims: dict[str, Any]) -> User:
    """Find, link or create the account for a verified identity."""
    subject = f"{claims['iss']}|{claims['sub']}"
    user = db.query(User).filter(User.external_subject == subject).first()
    if user is not None:
        return user

    email = _email_from(claims)
    if not email:
        raise SSOError("The identity provider did not share an email address for this account.")
    allowed = settings.oidc_allowed_domain_list
    if allowed and email.rsplit("@", 1)[-1] not in allowed:
        raise SSOError("Accounts from this email domain cannot sign in here.")

    existing = db.query(User).filter(User.email == email).first()
    if existing is not None:
        # Linking hands the account to whoever controls the identity, so it is
        # only safe for a domain the organization owns.
        if not allowed:
            raise SSOError(
                "An account with this email already exists. Sign in with your password, "
                "or ask an administrator to enable SSO linking for your domain."
            )
        existing.external_subject = subject
        db.add(existing)
        db.commit()
        db.refresh(existing)
        return existing

    if not settings.oidc_auto_provision:
        raise SSOError("You do not have an account here yet. Ask an administrator to add you.")

    display_name = str(claims.get("name") or "").strip() or email.split("@")[0]
    user = User(
        username=_unique_username(db, email, claims),
        email=email,
        display_name=display_name[:200],
        # SSO accounts have no usable password: this random one is never shown.
        password_hash=get_password_hash(secrets.token_urlsafe(32)),
        is_admin=False,
        auth_provider="oidc",
        external_subject=subject,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user
