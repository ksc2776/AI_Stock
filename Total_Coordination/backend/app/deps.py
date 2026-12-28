"""FastAPI 의존성 주입 헬퍼."""

from __future__ import annotations

from fastapi import Request

from app.config import Settings
from app.services.job_queue import JobQueue
from app.services.supabase_client import SupabaseClient


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_supabase_client(request: Request) -> SupabaseClient:
    return request.app.state.supabase_client


def get_job_queue(request: Request) -> JobQueue:
    return request.app.state.job_queue
