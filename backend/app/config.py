from pathlib import Path
from typing import List, Optional

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


BACKEND_DIR = Path(__file__).resolve().parents[1]

# Values copied from .env.example or docker-compose. A token signed with one of
# these can be forged by anyone who has read this repository.
KNOWN_PLACEHOLDER_SECRETS = {
    "change-this-to-a-very-secure-random-key-at-least-32-characters-long",
    "change-this-secret-in-production",
    "your-secret-key-change-in-production",
}


class Settings(BaseSettings):
    """Application settings"""

    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", env_file_encoding="utf-8", extra="ignore")

    # Database
    database_server: str

    # JWT
    secret_key: str
    algorithm: str = "HS256"
    access_token_expire_minutes: int = 60 * 24 * 7

    # "development" or "production". Production refuses unsafe configuration.
    environment: str = "development"

    # CORS: the frontend URL, or several separated by commas.
    frontend_url: str = "http://localhost:3000"

    # Session cookie
    session_cookie_name: str = "zyraa_session"

    # Who may join and create projects. Self-registration is off: an administrator
    # adds people (the very first account on an empty database may still sign up,
    # and becomes the administrator). PROJECT_CREATION is "admins" or "everyone".
    self_registration_enabled: bool = False
    project_creation: str = "admins"

    # Reverse proxies allowed to report the client address in X-Forwarded-For,
    # as IPs or CIDR ranges separated by commas. Empty: the header is ignored and
    # the connection's own address is used, so a client cannot pick its own IP.
    trusted_proxies: str = ""

    # Abuse protection
    rate_limit_per_minute: int = 600
    login_max_failures: int = 5
    login_lockout_minutes: int = 15

    # Attachments
    upload_dir: str = str(BACKEND_DIR / "uploads" / "attachments")
    max_upload_mb: int = 25

    # Background work (emails, notifications, webhooks)
    background_worker_enabled: bool = True
    background_worker_interval_seconds: int = 10

    # Schema upgrades. Turn off when several instances start together and run
    # `python -m app.migrate` once from the deploy pipeline instead.
    run_migrations_on_startup: bool = True

    # Webhooks may target private addresses only when explicitly allowed (on-prem).
    allow_private_webhook_targets: bool = False

    # NVIDIA NIM / OpenAI-compatible inference endpoint
    nim_base_url: Optional[str] = None
    nim_api_key: Optional[str] = None
    nvidia_api_key: Optional[str] = None
    nim_model: Optional[str] = None
    nim_embedding_model: Optional[str] = None

    # SMTP / Gmail automation
    smtp_host: Optional[str] = None
    smtp_port: Optional[int] = None
    smtp_username: Optional[str] = None
    smtp_password: Optional[str] = None
    smtp_sender_email: Optional[str] = None
    smtp_use_tls: bool = False

    # Model Context Protocol (MCP). The MCP endpoint is disabled unless set.
    mcp_api_token: Optional[str] = None

    # Public address of this API. The SSO redirect URI is built from it, so it
    # must match what is registered with the identity provider.
    api_public_url: str = "http://localhost:8000"

    # Single sign-on through OpenID Connect (Microsoft Entra ID, Okta, Keycloak,
    # Google...). Enabled once OIDC_ISSUER and OIDC_CLIENT_ID are set.
    oidc_issuer: Optional[str] = None
    oidc_client_id: Optional[str] = None
    oidc_client_secret: Optional[str] = None
    oidc_display_name: str = "Microsoft"
    oidc_scopes: str = "openid profile email"
    # Email domains the organization owns, comma separated. When set, only these
    # domains may sign in with SSO, and an SSO sign-in may link to an existing
    # account with the same email (the organization vouches for the address).
    oidc_allowed_domains: str = ""
    # Create an account on first SSO sign-in. Off: an administrator creates it first.
    oidc_auto_provision: bool = True
    # Off: only SSO signs people in (organization administrators keep password
    # sign-in so a broken identity provider cannot lock everyone out).
    password_login_enabled: bool = True

    # Multi-factor authentication for password accounts (SSO accounts get MFA
    # from the identity provider). Required: every password account must enrol.
    mfa_required: bool = False
    mfa_issuer: str = "ZYRAA"
    # Key that encrypts authenticator secrets at rest. Defaults to one derived
    # from SECRET_KEY; set it separately if SECRET_KEY may be rotated, since
    # rotating the key that encrypted them disables everyone's authenticator.
    mfa_encryption_key: Optional[str] = None

    @property
    def is_production(self) -> bool:
        return self.environment.lower() in {"prod", "production"}

    @property
    def sso_enabled(self) -> bool:
        return bool(self.oidc_issuer and self.oidc_client_id)

    @property
    def oidc_allowed_domain_list(self) -> List[str]:
        return [domain.strip().lower().lstrip("@") for domain in self.oidc_allowed_domains.split(",") if domain.strip()]

    @property
    def frontend_base_url(self) -> str:
        """Where the browser is sent after an SSO sign-in: the first FRONTEND_URL."""
        return self.cors_origins[0] if self.cors_origins else "http://localhost:3000"

    @property
    def cors_origins(self) -> List[str]:
        origins: list[str] = []
        for raw in self.frontend_url.split(","):
            origin = raw.strip().rstrip("/")
            if not origin:
                continue
            origins.append(origin)
            # localhost and 127.0.0.1 are the same machine; browsers treat them as different origins.
            if "://localhost" in origin:
                origins.append(origin.replace("://localhost", "://127.0.0.1"))
            elif "://127.0.0.1" in origin:
                origins.append(origin.replace("://127.0.0.1", "://localhost"))
        return list(dict.fromkeys(origins))

    @property
    def anyone_can_create_projects(self) -> bool:
        return self.project_creation.strip().lower() == "everyone"

    @property
    def trusted_proxy_list(self) -> list[str]:
        return [item.strip() for item in self.trusted_proxies.split(",") if item.strip()]

    @property
    def secret_key_is_weak(self) -> bool:
        return self.secret_key in KNOWN_PLACEHOLDER_SECRETS or len(self.secret_key) < 32

    @model_validator(mode="after")
    def _refuse_unsafe_production_config(self) -> "Settings":
        if self.is_production and self.secret_key_is_weak:
            raise ValueError(
                "SECRET_KEY is a published placeholder or shorter than 32 characters. "
                "Generate one with: python -c \"import secrets; print(secrets.token_urlsafe(48))\""
            )
        return self


settings = Settings()
