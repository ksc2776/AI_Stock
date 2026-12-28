"""pytest 공용 픽스처 및 경로 설정."""

from __future__ import annotations

import json
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402


@pytest.fixture(scope="session")
def avatar_schema() -> dict[str, Any]:
    schema_path = REPO_ROOT / "shared" / "contracts" / "avatar_schema.json"
    with schema_path.open("r", encoding="utf-8") as fp:
        return json.load(fp)


@pytest.fixture()
def test_settings() -> Settings:
    return Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
        SUPABASE_STORAGE_BUCKET="avatar-uploads",
        SIGNED_URL_EXPIRES_IN=900,
        CORS_ORIGINS="http://localhost:5173,http://127.0.0.1:5173",
        SMPLX_MODEL_DIR=None,
    )


@pytest.fixture()
def client(test_settings: Settings) -> Iterator[TestClient]:
    application = create_app(test_settings)
    with TestClient(application) as test_client:
        yield test_client
