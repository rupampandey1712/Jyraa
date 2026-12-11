import logging
import time
import uuid

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm.exc import StaleDataError
from starlette.middleware.base import BaseHTTPMiddleware

from app.api.v1 import api_router
from app.config import settings
from app.database import Base, create_database_if_not_exists, engine, seed_reference_data
from app.mcp_server import create_mcp_asgi_app, mcp_server
from app.security import client_ip, request_limiter

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("zyraa")

_mcp_session_manager_context = None

app = FastAPI(
    title="ZYRAA API",
    description="A project management and issue tracking system",
    version="1.0.0",
)


class RequestContextMiddleware(BaseHTTPMiddleware):
    """Request IDs, one log line per request, and readable errors.

    An exception that escapes a route would otherwise reach Starlette's outer
    error handler, which answers *outside* CORS. The browser then cannot read the
    response and axios reports a bare "Network Error". Turning it into JSON here,
    inside CORS, keeps the real status and message visible to the frontend.
    """

    async def dispatch(self, request: Request, call_next):
        request_id = request.headers.get("x-request-id") or uuid.uuid4().hex[:12]
        request.state.request_id = request_id
        started = time.perf_counter()
        try:
            response = await call_next(request)
        except StaleDataError:
            response = JSONResponse(
                {"detail": "This item was changed by someone else while you were editing. Refresh and try again."},
                status_code=409,
            )
        except Exception:
            logger.exception("Unhandled error on %s %s [request %s]", request.method, request.url.path, request_id)
            response = JSONResponse(
                {"detail": f"Internal server error. Reference: {request_id}", "request_id": request_id},
                status_code=500,
            )
        elapsed_ms = (time.perf_counter() - started) * 1000
        response.headers["X-Request-ID"] = request_id
        if request.url.path not in {"/health", "/health/live"}:
            logger.info("%s %s -> %s %.0fms [%s]", request.method, request.url.path, response.status_code, elapsed_ms, request_id)
        return response


class RateLimitMiddleware(BaseHTTPMiddleware):
    """Per-client request budget, counted in memory (no database round trip)."""

    EXEMPT = {"/", "/health", "/health/live", "/docs", "/openapi.json"}

    async def dispatch(self, request: Request, call_next):
        if request.method == "OPTIONS" or request.url.path in self.EXEMPT:
            return await call_next(request)
        allowed, retry_after = request_limiter.hit(client_ip(request.headers, request.client))
        if not allowed:
            return JSONResponse(
                {"detail": "Too many requests. Please slow down and try again shortly."},
                status_code=429,
                headers={"Retry-After": str(retry_after)},
            )
        return await call_next(request)


class BrowserSafetyMiddleware(BaseHTTPMiddleware):
    """Two browser-facing guards on every request.

    * Cross-site writes are refused. A browser always sends Origin on a
      cross-site POST/PUT/PATCH/DELETE; anything not from the frontend or the
      API itself is another site trying to act with the user's cookie (CSRF),
      including signing them in to an attacker's account (login CSRF), which
      the X-Requested-With check cannot cover because sign-in has no session
      yet. Scripts and API tools send no Origin and are unaffected.
    * Security headers: no MIME sniffing, no framing (clickjacking), no
      Referer leaking URLs, and a deny-all content policy on API responses,
      which are JSON and never need to run anything.
    """

    WRITES = {"POST", "PUT", "PATCH", "DELETE"}
    DOCS = ("/docs", "/redoc", "/openapi.json")

    def __init__(self, app, allowed_origins: list[str]) -> None:
        super().__init__(app)
        self.allowed = {origin.rstrip("/").lower() for origin in allowed_origins}

    async def dispatch(self, request: Request, call_next):
        origin = request.headers.get("origin")
        if request.method in self.WRITES and origin and origin.rstrip("/").lower() not in self.allowed:
            logger.warning("Refused cross-site %s %s from %s", request.method, request.url.path, origin)
            return JSONResponse({"detail": "Cross-site request refused"}, status_code=403)
        response = await call_next(request)
        headers = response.headers
        headers.setdefault("X-Content-Type-Options", "nosniff")
        headers.setdefault("X-Frame-Options", "DENY")
        headers.setdefault("Referrer-Policy", "no-referrer")
        if not request.url.path.startswith(self.DOCS):
            headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
        if request.url.path.startswith("/api/"):
            headers.setdefault("Cache-Control", "no-store")
        return response


def _api_origin() -> str:
    from urllib.parse import urlsplit

    parts = urlsplit(settings.api_public_url)
    return f"{parts.scheme}://{parts.netloc}"


# Starlette wraps each added middleware around the previous ones, so the last
# one added runs first. Order, outermost first: CORS -> GZip -> rate limit ->
# browser safety -> request context -> routes. CORS must be outermost so every response,
# including 429s and 500s, carries the headers the browser needs to read it.
app.add_middleware(RequestContextMiddleware)
app.add_middleware(BrowserSafetyMiddleware, allowed_origins=[*settings.cors_origins, _api_origin()])
app.add_middleware(RateLimitMiddleware)
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Mcp-Session-Id", "X-Request-ID", "Retry-After"],
)

app.include_router(api_router)
app.mount("/mcp", create_mcp_asgi_app())


@app.on_event("startup")
def on_startup():
    if settings.secret_key_is_weak:
        logger.warning(
            "SECRET_KEY is a published placeholder or too short: anyone could forge sign-in tokens. "
            "Set a random value of at least 32 characters (startup is refused when ENVIRONMENT=production)."
        )
    if settings.run_migrations_on_startup:
        from app.migrations import run_migrations

        create_database_if_not_exists()
        import app.models  # noqa: F401

        Base.metadata.create_all(bind=engine)
        run_migrations(engine)
        seed_reference_data()
    if settings.background_worker_enabled:
        from app.services.task_processor import start_background_worker

        start_background_worker(settings.background_worker_interval_seconds)


@app.on_event("startup")
async def start_mcp_session_manager():
    global _mcp_session_manager_context
    _mcp_session_manager_context = mcp_server.session_manager.run()
    await _mcp_session_manager_context.__aenter__()


@app.on_event("shutdown")
async def stop_mcp_session_manager():
    global _mcp_session_manager_context
    from app.services.task_processor import stop_background_worker

    stop_background_worker()
    if _mcp_session_manager_context is not None:
        await _mcp_session_manager_context.__aexit__(None, None, None)
        _mcp_session_manager_context = None


@app.get("/")
def read_root():
    return {
        "name": "ZYRAA API",
        "version": "1.0.0",
        "status": "running",
        "documentation": "/docs",
        "openapi": "/openapi.json",
    }


@app.get("/health/live")
def liveness():
    """The process is up. Use for restart decisions."""
    return {"status": "alive"}


@app.get("/health")
def health_check():
    """Ready to serve: the database answers. Use for load-balancer routing."""
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception as exc:  # noqa: BLE001 - report, do not crash the probe
        logger.warning("Health check failed: %s", exc)
        return JSONResponse({"status": "unhealthy", "database": "unreachable"}, status_code=503)
    return {"status": "healthy", "database": "ok"}


if __name__ == "__main__":
    import uvicorn

    # Client addresses come from TRUSTED_PROXIES, not uvicorn's own X-Forwarded-For handling.
    uvicorn.run(app, host="0.0.0.0", port=8000, proxy_headers=False)
