"""Application assembly: wiring, middleware, static dashboard, background expiry."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager, suppress
from typing import Any

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import __version__
from .api import agents, console, insight
from .audit import AuditLog
from .config import Settings
from .db import Database
from .detect.injection import InjectionDetector, LinearModel
from .engine import Gateway, GatewayError
from .events import Hub
from .forwarder import Forwarder
from .opa import OpaClient
from .policy import PolicyError
from .secrets import load_or_create_key

log = logging.getLogger("agentguard")

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    # Next.js inlines its bootstrap data, so inline scripts are allowed. Nothing
    # user-controlled is rendered as HTML; React escapes it.
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    ),
}


def build_gateway(settings: Settings) -> Gateway:
    settings.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    db = Database(settings.db_path)
    audit = AuditLog(db, load_or_create_key(settings.audit_key_path), settings.anchor_path)
    model = None
    try:
        model = LinearModel.load(settings.model_path)
    except FileNotFoundError:
        log.warning("no injection classifier at %s; using phrase rules only", settings.model_path)
    forwarder = (
        Forwarder(settings.sentinelx_url, settings.sentinelx_token) if settings.sentinelx_url else None
    )
    opa = OpaClient(settings.opa_url) if settings.opa_url else None
    gw = Gateway(settings, db, audit, InjectionDetector(model), Hub(), forwarder, opa)
    with db.tx() as conn:
        entries = [gw.record(conn, "system.started", "system", version=__version__)]
        if audit.alert:
            log.error("AUDIT LOG INTEGRITY FAILURE: %s", audit.alert)
            entries.append(gw.record(conn, "audit.integrity_failed", "system", error=audit.alert))
    gw.committed(*entries)
    return gw


class BodyLimit:
    """Refuse oversized bodies while they stream in, whatever Content-Length says."""

    def __init__(self, app: Any, limit: int) -> None:
        self.app, self.limit = app, limit

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        seen = 0

        async def limited() -> Any:
            nonlocal seen
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > self.limit:
                    raise GatewayError(413, "too_large", f"request body is larger than {self.limit} bytes")
            return message

        await self.app(scope, limited, send)


async def _sweep(gw: Gateway) -> None:
    while True:
        await asyncio.sleep(1)
        try:
            await run_in_threadpool(gw.expire_due)
        except Exception:
            log.exception("expiry sweep failed")


def create_app(gw: Gateway) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        task = asyncio.create_task(_sweep(gw))
        yield
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task
        gw.hub.close()
        if gw.forwarder:
            await run_in_threadpool(gw.forwarder.close)
        if gw.opa:
            gw.opa.close()
        gw.db.close()

    app = FastAPI(title="AgentGuard", version=__version__, lifespan=lifespan, redoc_url=None, docs_url=None)
    app.state.gateway = gw
    app.state.throttle = console.Throttle()
    app.add_middleware(BodyLimit, limit=gw.settings.max_body)

    @app.middleware("http")
    async def headers(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        response = await call_next(request)
        for name, value in SECURITY_HEADERS.items():
            response.headers.setdefault(name, value)
        if request.url.path.startswith(("/api", "/v1")):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    app.add_middleware(TrustedHostMiddleware, allowed_hosts=gw.settings.allowed_hosts)

    def error(status: int, code: str, message: str) -> JSONResponse:
        return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)

    @app.exception_handler(GatewayError)
    async def on_gateway_error(_: Request, exc: GatewayError) -> JSONResponse:
        return error(exc.status, exc.code, exc.message)

    @app.exception_handler(PolicyError)
    async def on_policy_error(_: Request, exc: PolicyError) -> JSONResponse:
        return error(422, "invalid_policy", str(exc))

    @app.exception_handler(RequestValidationError)
    async def on_validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        first = exc.errors()[0]
        where = ".".join(str(p) for p in first["loc"] if p != "body")
        return error(422, "invalid", f"{where}: {first['msg']}" if where else first["msg"])

    @app.get("/healthz")
    def healthz() -> JSONResponse:
        try:
            gw.active_policy()
            gw.db.one("SELECT 1 AS x")
        except Exception:
            return JSONResponse({"status": "unavailable"}, status_code=503)
        return JSONResponse({
            "status": "degraded" if gw.audit.alert else "ok",
            "version": __version__,
            "injection_classifier": gw.detector.model is not None,
        })  # fmt: skip

    app.include_router(agents.router)
    app.include_router(console.router)
    app.include_router(insight.router)

    web = gw.settings.web_dir.resolve()

    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    def static(path: str) -> Response:
        if path.startswith(("api/", "v1/")):
            return error(404, "not_found", "no such endpoint")
        for candidate in (path or "index.html", f"{path}.html", f"{path}/index.html"):
            file = (web / candidate).resolve()
            if file.is_file() and file.is_relative_to(web):
                cache = "public, max-age=31536000, immutable" if "_next/static" in path else "no-cache"
                return FileResponse(file, headers={"Cache-Control": cache})
        missing = web / "404.html"
        if missing.is_file():
            return FileResponse(missing, status_code=404)
        return error(404, "not_found", "the dashboard is not built; see README (npm run build in web/)")

    return app
