"""3D 토탈 코디네이션 MVP FastAPI 엔트리포인트."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import Settings, get_settings
from app.logging_config import configure_logging
from app.middleware import OperationalHardeningMiddleware, SlidingWindowRateLimiter
from app.routers import avatars, catalog, outfits
from app.services.job_queue import JobQueue
from app.services.smplx_pipeline import detect_inference_mode
from app.services.supabase_client import SupabaseClient


def create_app(settings: Settings | None = None) -> FastAPI:
    """FastAPI 애플리케이션 팩토리 (테스트에서 설정 주입 가능)."""
    resolved_settings = settings or get_settings()
    configure_logging(resolved_settings)
    supabase = SupabaseClient(resolved_settings)
    job_queue = JobQueue(resolved_settings, supabase)
    rate_limiter = SlidingWindowRateLimiter()

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        application.state.settings = resolved_settings
        application.state.supabase_client = supabase
        application.state.job_queue = job_queue
        application.state.rate_limiter = rate_limiter
        try:
            yield
        finally:
            await supabase.close()

    application = FastAPI(
        title="3D Total Coordination MVP API",
        version="0.1.0",
        description="SMPL-X 기반 3D 아바타 복원 및 코디네이션 백엔드 API",
        lifespan=lifespan,
    )

    # TestClient를 lifespan 없이 호출하는 경우를 대비한 초기 상태
    application.state.settings = resolved_settings
    application.state.supabase_client = supabase
    application.state.job_queue = job_queue
    application.state.rate_limiter = rate_limiter

    # Starlette는 나중에 등록된 미들웨어가 바깥쪽(outermost)이므로
    # 429 응답에도 CORS 헤더가 부착되도록 등록 순서를 유지한다.
    application.add_middleware(
        OperationalHardeningMiddleware,
        settings=resolved_settings,
        rate_limiter=rate_limiter,
    )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            "X-Request-ID",
            "Retry-After",
            "X-RateLimit-Limit",
            "X-RateLimit-Remaining",
        ],
    )

    @application.get("/health", tags=["health"])
    async def health_check() -> dict[str, str]:
        mode = detect_inference_mode(
            configured_mode=resolved_settings.inference_mode,
            model_dir=resolved_settings.smplx_model_dir,
        )
        storage_mode = "supabase" if resolved_settings.supabase_configured else "memory"
        return {
            "status": "ok",
            "inferenceMode": mode,
            "storageMode": storage_mode,
        }

    application.include_router(avatars.router, prefix="/api/v1")
    application.include_router(catalog.router, prefix="/api/v1")
    application.include_router(outfits.router, prefix="/api/v1")

    return application


app = create_app()
