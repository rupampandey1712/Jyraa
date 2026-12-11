"""Single sign-on (OpenID Connect) and multi-factor authentication, through the
real routes. The identity provider is faked at the HTTP layer with a real RSA
key, so token signatures, issuer, audience and nonce are genuinely verified.

Runs under pytest, or standalone with ``python tests/test_sso_mfa.py``.
"""

from __future__ import annotations

import os
import sys
import time
import warnings
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import parse_qs, urlparse

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))
TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

os.environ.setdefault("DATABASE_SERVER", "sqlite://")

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from jose import jwk, jwt
from sqlalchemy.exc import SAWarning

from app import mfa, sso
from app.config import settings
from app.models import User
from test_security import PASSWORD, build

warnings.filterwarnings("ignore", category=SAWarning)

ISSUER = "https://idp.example.com/tenant/v2.0"
CLIENT_ID = "zyraa-client"


@contextmanager
def configured(**overrides):
    """Temporarily change settings (they are process-wide)."""
    saved = {key: getattr(settings, key) for key in overrides}
    for key, value in overrides.items():
        setattr(settings, key, value)
    sso._cache.clear()
    try:
        yield
    finally:
        for key, value in saved.items():
            setattr(settings, key, value)
        sso._cache.clear()


def login(client: TestClient, username: str, password: str = PASSWORD):
    return client.post("/api/v1/auth/login", data={"username": username, "password": password})


def enrol(app, username: str) -> tuple[TestClient, str, list[str]]:
    """Turn MFA on for a user; return their signed-in client, secret and recovery codes."""
    client = TestClient(app)
    assert login(client, username).status_code == 200
    headers = {"X-Requested-With": "XMLHttpRequest"}
    secret = client.post("/api/v1/auth/mfa/setup", headers=headers).json()["secret"]
    enabled = client.post("/api/v1/auth/mfa/enable", json={"code": mfa.totp(secret)}, headers=headers)
    assert enabled.status_code == 200, enabled.text
    return client, secret, enabled.json()["recovery_codes"]


def wait_for_next_step() -> None:
    """A TOTP code is single use, so a second code must come from the next 30s step."""
    time.sleep(mfa.STEP_SECONDS - (time.time() % mfa.STEP_SECONDS) + 0.1)


# --- TOTP ------------------------------------------------------------------

def test_totp_matches_rfc_6238_vectors():
    # RFC 6238 appendix B, SHA-1, secret "12345678901234567890", last 6 digits.
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    assert mfa.totp(secret, at=59) == "287082"
    assert mfa.totp(secret, at=1111111109) == "081804"
    assert mfa.totp(secret, at=2000000000) == "279037"


def test_a_used_code_cannot_be_replayed():
    secret = mfa.new_secret()
    now = time.time()
    step = mfa.verify_totp(secret, mfa.totp(secret, at=now), None, at=now)
    assert step is not None
    assert mfa.verify_totp(secret, mfa.totp(secret, at=now), step, at=now) is None
    assert mfa.verify_totp(secret, "12345", None) is None  # wrong length


def test_secrets_are_encrypted_and_recovery_codes_work_once():
    secret = mfa.new_secret()
    stored = mfa.encrypt_secret(secret)
    assert secret not in stored and mfa.decrypt_secret(stored) == secret

    codes, hashes = mfa.new_recovery_codes()
    assert len(codes) == 10 and codes[0] not in hashes
    left = mfa.consume_recovery_code(hashes, codes[3].upper())  # case and dashes do not matter
    assert left is not None and mfa.recovery_codes_left(left) == 9
    assert mfa.consume_recovery_code(left, codes[3]) is None


# --- MFA sign-in -------------------------------------------------------------

def test_password_alone_does_not_open_a_session_once_mfa_is_on():
    app, _ = build()
    enrol(app, "lead")
    client = TestClient(app)
    response = login(client, "lead")
    body = response.json()
    assert response.status_code == 200
    assert body["mfa_required"] is True and "access_token" not in body
    assert "zyraa_session" not in response.headers.get("set-cookie", "")
    # The challenge is not a session, even presented as a bearer token.
    assert client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {body['mfa_token']}"}).status_code == 401


def test_second_step_accepts_a_code_and_rejects_a_wrong_one():
    app, Session = build()
    _, secret, _ = enrol(app, "lead")
    wait_for_next_step()
    client = TestClient(app)
    challenge = login(client, "lead").json()["mfa_token"]

    wrong = client.post("/api/v1/auth/mfa/verify", json={"mfa_token": challenge, "code": "000000"})
    assert wrong.status_code == 400
    right = client.post("/api/v1/auth/mfa/verify", json={"mfa_token": challenge, "code": mfa.totp(secret)})
    assert right.status_code == 200 and right.json()["access_token"]
    assert client.get("/api/v1/users/me").json()["mfa_enabled"] is True


def test_recovery_code_signs_in_once():
    app, _ = build()
    _, _, codes = enrol(app, "lead")
    client = TestClient(app)
    challenge = login(client, "lead").json()["mfa_token"]
    assert client.post("/api/v1/auth/mfa/verify", json={"mfa_token": challenge, "code": codes[0]}).status_code == 200
    challenge = login(client, "lead").json()["mfa_token"]
    assert client.post("/api/v1/auth/mfa/verify", json={"mfa_token": challenge, "code": codes[0]}).status_code == 400


def test_guessing_codes_locks_the_second_step():
    app, _ = build()
    enrol(app, "lead")
    client = TestClient(app)
    challenge = login(client, "lead").json()["mfa_token"]
    for _ in range(5):
        client.post("/api/v1/auth/mfa/verify", json={"mfa_token": challenge, "code": "000000"})
    locked = client.post("/api/v1/auth/mfa/verify", json={"mfa_token": challenge, "code": "000000"})
    assert locked.status_code == 429


def test_turning_mfa_on_ends_other_sessions():
    app, _ = build()
    other = TestClient(app)
    token = login(other, "lead").json()["access_token"]
    enrolled_client, _, _ = enrol(app, "lead")
    assert other.get("/api/v1/users/me", headers={"Authorization": f"Bearer {token}"}).status_code == 401
    assert enrolled_client.get("/api/v1/users/me").status_code == 200  # this browser got a fresh session


def test_turning_mfa_off_needs_a_code():
    app, _ = build()
    client, secret, _ = enrol(app, "lead")
    headers = {"X-Requested-With": "XMLHttpRequest"}
    assert client.post("/api/v1/auth/mfa/disable", json={"code": "000000"}, headers=headers).status_code == 400
    wait_for_next_step()
    assert client.post("/api/v1/auth/mfa/disable", json={"code": mfa.totp(secret)}, headers=headers).status_code == 204
    assert login(TestClient(app), "lead").json().get("access_token")


def test_required_mfa_blocks_the_app_until_enrolled():
    app, _ = build()
    with configured(mfa_required=True):
        client = TestClient(app)
        assert login(client, "lead").status_code == 200
        blocked = client.get("/api/v1/work/projects")
        assert blocked.status_code == 403 and blocked.json()["detail"] == "mfa_enrollment_required"
        assert client.get("/api/v1/users/me").status_code == 200
        assert client.get("/api/v1/auth/mfa").json()["required"] is True
        client, _, _ = enrol(app, "lead")
        assert client.get("/api/v1/work/projects").status_code == 200


# --- SSO ---------------------------------------------------------------------

class FakeIdentityProvider:
    """Answers discovery, JWKS and token requests the way a real provider does."""

    def __init__(self):
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        self.private_pem = key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
        public_pem = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        self.public_jwk = {**jwk.construct(public_pem, "RS256").to_dict(), "kid": "key-1", "use": "sig"}
        self.claims: dict = {}
        self.nonce_override = None
        self.signing_pem = self.private_pem
        self.token_requests: list[dict] = []

    def get(self, url, timeout=None):
        if url.endswith("/.well-known/openid-configuration"):
            return Response({
                "issuer": ISSUER,
                "authorization_endpoint": "https://idp.example.com/authorize",
                "token_endpoint": "https://idp.example.com/token",
                "jwks_uri": "https://idp.example.com/keys",
            })
        if url.endswith("/keys"):
            return Response({"keys": [self.public_jwk]})
        raise AssertionError(f"unexpected GET {url}")

    def post(self, url, data=None, timeout=None):
        self.token_requests.append(data)
        claims = {
            "iss": ISSUER,
            "aud": CLIENT_ID,
            "sub": "user-123",
            "exp": int(time.time()) + 300,
            "iat": int(time.time()),
            "nonce": self.nonce_override or self.nonce,
            **self.claims,
        }
        token = jwt.encode(claims, self.signing_pem.decode(), algorithm="RS256", headers={"kid": "key-1"})
        return Response({"id_token": token, "token_type": "Bearer"})


class Response:
    def __init__(self, payload, status_code=200):
        self._payload = payload
        self.status_code = status_code

    def json(self):
        return self._payload

    def raise_for_status(self):
        return None


@contextmanager
def identity_provider(**settings_overrides):
    idp = FakeIdentityProvider()
    original_get, original_post = sso.httpx.get, sso.httpx.post
    sso.httpx.get, sso.httpx.post = idp.get, idp.post
    try:
        with configured(oidc_issuer=ISSUER, oidc_client_id=CLIENT_ID, oidc_client_secret="s3cret",
                        frontend_url="http://localhost:3000", **settings_overrides):
            yield idp
    finally:
        sso.httpx.get, sso.httpx.post = original_get, original_post


def sso_sign_in(app, idp, next_path="/projects/SEC/boards"):
    client = TestClient(app, follow_redirects=False)
    start = client.get("/api/v1/auth/sso/login", params={"next": next_path})
    assert start.status_code == 302, start.text
    params = parse_qs(urlparse(start.headers["location"]).query)
    assert params["code_challenge_method"] == ["S256"] and params["client_id"] == [CLIENT_ID]
    idp.nonce = params["nonce"][0]
    back = client.get("/api/v1/auth/sso/callback", params={"code": "one-time-code", "state": params["state"][0]})
    return client, back


def test_sso_creates_an_account_and_signs_in():
    app, Session = build()
    with identity_provider() as idp:
        idp.claims = {"email": "new.person@contoso.com", "name": "New Person"}
        client, back = sso_sign_in(app, idp)
        assert back.status_code == 302
        assert back.headers["location"] == "http://localhost:3000/projects/SEC/boards"
        me = client.get("/api/v1/users/me").json()
        assert me["email"] == "new.person@contoso.com" and me["auth_provider"] == "oidc"
        # The PKCE verifier and client secret went to the token endpoint, server side.
        assert idp.token_requests[0]["code_verifier"] and idp.token_requests[0]["client_secret"] == "s3cret"

        # Signing in again finds the same account by its subject.
        _, again = sso_sign_in(app, idp)
        assert again.status_code == 302
    db = Session()
    assert db.query(User).filter(User.email == "new.person@contoso.com").count() == 1


def test_sso_rejects_a_token_with_the_wrong_nonce_or_signature():
    app, _ = build()
    with identity_provider() as idp:
        idp.claims = {"email": "a@contoso.com"}
        idp.nonce_override = "replayed-nonce"
        _, back = sso_sign_in(app, idp)
        assert "not+issued+for+this+sign-in" in back.headers["location"]
        assert "zyraa_session" not in back.headers.get("set-cookie", "")

        idp.nonce_override = None
        forger = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        idp.signing_pem = forger.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
        _, back = sso_sign_in(app, idp)
        assert "could+not+be+verified" in back.headers["location"]


def test_sso_callback_needs_the_state_this_browser_started():
    app, _ = build()
    with identity_provider() as idp:
        idp.claims = {"email": "a@contoso.com"}
        client = TestClient(app, follow_redirects=False)
        client.get("/api/v1/auth/sso/login")
        back = client.get("/api/v1/auth/sso/callback", params={"code": "c", "state": "guessed"})
        assert "did+not+match+this+browser" in back.headers["location"]


def test_sso_does_not_take_over_an_existing_account_unless_the_domain_is_owned():
    app, Session = build()
    with identity_provider() as idp:
        idp.claims = {"email": "lead@example.com"}
        _, back = sso_sign_in(app, idp)
        assert "already+exists" in back.headers["location"]
    with identity_provider(oidc_allowed_domains="example.com") as idp:
        idp.claims = {"email": "lead@example.com"}
        client, back = sso_sign_in(app, idp)
        assert back.status_code == 302 and "sso_error" not in back.headers["location"]
        assert client.get("/api/v1/users/me").json()["username"] == "lead"


def test_sso_refuses_domains_outside_the_allowed_list():
    app, _ = build()
    with identity_provider(oidc_allowed_domains="contoso.com") as idp:
        idp.claims = {"email": "someone@elsewhere.org"}
        _, back = sso_sign_in(app, idp)
        assert "email+domain+cannot+sign+in" in back.headers["location"]


def test_sso_never_redirects_off_site():
    assert sso.safe_next("//evil.example/steal") == "/"
    assert sso.safe_next("https://evil.example") == "/"
    assert sso.safe_next("/\\evil.example") == "/"
    assert sso.safe_next("/projects/SEC") == "/projects/SEC"


def test_password_login_can_be_turned_off_except_for_admins():
    app, _ = build()
    with configured(password_login_enabled=False):
        assert login(TestClient(app), "lead").status_code == 403
        assert login(TestClient(app), "boss").status_code == 200  # break-glass administrator
        config = TestClient(app).get("/api/v1/auth/sso/config").json()
        assert config["password_login"] is False


def main() -> int:
    tests = [(name, fn) for name, fn in sorted(globals().items()) if name.startswith("test_") and callable(fn)]
    failures = []
    for name, fn in tests:
        try:
            fn()
        except Exception as exc:  # noqa: BLE001 - this is the standalone reporter
            failures.append((name, exc))
            print(f"FAIL  {name}: {type(exc).__name__}: {exc}")
        else:
            print(f"ok    {name}")
    print(f"\n{len(tests) - len(failures)}/{len(tests)} passed")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
