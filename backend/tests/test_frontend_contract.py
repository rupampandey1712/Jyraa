"""The frontend and the backend still agree: every API call the web app makes
has a backend route with the same method and path shape.

It reads the frontend's API clients (frontend/src/lib/api.ts and work.ts), so a
renamed, removed or re-methoded route fails here instead of as a 404/405 in the
browser. Run standalone (``python tests/test_frontend_contract.py``) to also see
which backend routes no screen calls.
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))
os.environ.setdefault("DATABASE_SERVER", "sqlite://")

from fastapi.routing import APIRoute

from app.api.v1 import api_router

FRONTEND_LIB = BACKEND_ROOT.parent / "frontend" / "src" / "lib"
CLIENT_FILES = ("api.ts", "work.ts")
API_PREFIX = "/api/v1"

# api.get<Type>('/path') or api.post(`/path/${id}`, ...)
# The type argument may itself contain parentheses, semicolons or nested <>.
CALL = re.compile(r"\bapi\.(get|post|put|patch|delete)\s*(?:<.{0,400}?>)?\(\s*(['`])(.*?)\2", re.S)
CALL_SITE = re.compile(r"\bapi\.(get|post|put|patch|delete)\b")
# Streaming calls always POST.
STREAM = re.compile(r"\bpostStream\(\s*(['`])(.*?)\1", re.S)
# Links the browser navigates to (single sign-on): always GET.
LINK = re.compile(r"\$\{API_BASE_URL\}(/[A-Za-z0-9_/\-]+)")
PLACEHOLDER = re.compile(r"\$\{[^}]*\}")


def _normalize(path: str) -> str:
    path = PLACEHOLDER.sub("{}", path.split("?", 1)[0])
    return path


def frontend_calls() -> list[tuple[str, str, str]]:
    """(METHOD, path, file:line) for every API call in the client modules."""
    calls = []
    for name in CLIENT_FILES:
        source = (FRONTEND_LIB / name).read_text(encoding="utf-8")

        def where(offset: int) -> str:
            return f"{name}:{source.count(chr(10), 0, offset) + 1}"

        for match in CALL.finditer(source):
            calls.append((match.group(1).upper(), _normalize(match.group(3)), where(match.start())))
        for match in STREAM.finditer(source):
            calls.append(("POST", _normalize(match.group(2)), where(match.start())))
        for match in LINK.finditer(source):
            if match.group(1) != "/":
                calls.append(("GET", _normalize(match.group(1)), where(match.start())))
    return calls


def _non_axios_calls() -> int:
    total = 0
    for name in CLIENT_FILES:
        source = (FRONTEND_LIB / name).read_text(encoding="utf-8")
        total += len(STREAM.findall(source)) + len([m for m in LINK.finditer(source) if m.group(1) != "/"])
    return total


def backend_routes() -> list[tuple[set[str], str]]:
    return [
        (set(route.methods or ()), route.path[len(API_PREFIX):])
        for route in api_router.routes
        if isinstance(route, APIRoute) and route.path.startswith(API_PREFIX)
    ]


def _segments(path: str) -> list[str]:
    return [segment for segment in path.strip("/").split("/") if segment]


def _matches(frontend_path: str, backend_path: str) -> bool:
    front, back = _segments(frontend_path), _segments(backend_path)
    if len(front) != len(back):
        return False
    for f, b in zip(front, back):
        if b.startswith("{"):
            continue  # a backend parameter accepts any value
        if f == "{}" or f != b:
            return False
    return True


def resolve(method: str, path: str, routes) -> tuple[bool, bool]:
    """(route exists for this method, path exists under some other method)."""
    shape_found = False
    for methods, backend_path in routes:
        if _matches(path, backend_path):
            shape_found = True
            if method in methods:
                return True, True
    return False, shape_found


def test_frontend_finds_its_api_clients():
    calls = frontend_calls()
    # Guards against the extractor silently matching nothing after a refactor.
    assert len(calls) > 100, f"only {len(calls)} API calls found; has the client code moved?"
    # Every api.<method> call site must be understood; one built from a variable
    # (or a pattern this file cannot parse) would otherwise go unchecked.
    sites = sum(len(CALL_SITE.findall((FRONTEND_LIB / name).read_text(encoding="utf-8"))) for name in CLIENT_FILES)
    parsed = len(calls) - _non_axios_calls()
    assert parsed == sites, f"{sites} api.* call sites but only {parsed} parsed; write those paths as literals"


def test_every_frontend_call_has_a_backend_route():
    routes = backend_routes()
    problems = []
    for method, path, location in frontend_calls():
        ok, shape = resolve(method, path, routes)
        if not ok:
            reason = "wrong method" if shape else "no such route"
            problems.append(f"{location}: {method} {path} ({reason})")
    assert not problems, "Frontend calls the backend does not serve:\n  " + "\n  ".join(problems)


def test_trailing_slash_redirects_are_not_relied_on():
    """FastAPI answers '/x' for a '/x/' route with a 307; browsers re-send cookies
    on it but it doubles round trips and breaks some proxies. Calls should match."""
    routes = backend_routes()
    exact = {(m, p) for methods, p in routes for m in methods}
    slashed = []
    for method, path, location in frontend_calls():
        if "{" in path:
            continue
        if (method, path) not in exact and (method, path.rstrip("/") + "/") in exact:
            slashed.append(f"{location}: {method} {path} -> {path}/")
    assert not slashed, "Calls that only work through a redirect:\n  " + "\n  ".join(slashed)


def unused_backend_routes() -> list[str]:
    calls = frontend_calls()
    unused = []
    for methods, backend_path in backend_routes():
        for method in sorted(methods - {"HEAD", "OPTIONS"}):
            if not any(m == method and _matches(p, backend_path) for m, p, _ in calls):
                unused.append(f"{method:6s} {API_PREFIX}{backend_path}")
    return unused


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
    calls = frontend_calls()
    unused = unused_backend_routes()
    print(f"\n{len(calls)} frontend calls checked against {len(backend_routes())} backend routes.")
    print(f"{len(unused)} backend route/method pairs have no caller in the web app (API-only, MCP, or dead):")
    for line in unused:
        print(f"  {line}")
    print(f"\n{len(tests) - len(failures)}/{len(tests)} passed")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
