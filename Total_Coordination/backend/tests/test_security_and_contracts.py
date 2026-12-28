"""보안 제약 및 공용 계약(avatar_schema.json) 엄격 검증 테스트."""

from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import re
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator, FormatChecker
from pydantic import ValidationError

from app.config import Settings
from app.logging_config import JsonLogFormatter
from app.main import create_app
from app.schemas.avatar import AvatarJobResponse, AvatarProfile, BodyMeasurementsCm
from app.schemas.outfit import SavedOutfitCreateRequest
from app.services.job_queue import JobQueue
from app.services.smplx_pipeline import reconstruct_avatar
from app.services.supabase_client import SupabaseClient, validate_signed_url_ttl


def test_settings_rejects_signed_url_ttl_over_900() -> None:
    with pytest.raises(ValidationError):
        Settings(SIGNED_URL_EXPIRES_IN=901)

    with pytest.raises(ValidationError):
        Settings(SIGNED_URL_EXPIRES_IN=0)

    valid = Settings(SIGNED_URL_EXPIRES_IN=900)
    assert valid.signed_url_expires_in == 900


def test_supabase_client_enforces_signed_url_ttl_and_blocks_traversal() -> None:
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
        SIGNED_URL_EXPIRES_IN=600,
    )
    supabase = SupabaseClient(settings)

    assert validate_signed_url_ttl(900) == 900
    with pytest.raises(ValueError, match="900"):
        validate_signed_url_ttl(901)
    with pytest.raises(ValueError, match="900"):
        validate_signed_url_ttl(-1)

    async def _run() -> None:
        try:
            with pytest.raises(ValueError, match="900"):
                await supabase.create_signed_url("user-1/photo.png", expires_in=901)

            with pytest.raises(ValueError):
                await supabase.create_signed_url("../secret.png", expires_in=300)

            stored = await supabase.upload_private_image("user-1/photo.png", b"image-bytes")
            assert stored == "user-1/photo.png"

            signed = await supabase.create_signed_url(stored, expires_in=300)
            assert signed["expiresIn"] == 300
            assert signed["path"] == stored
            assert "expiresIn=300" in signed["signedUrl"]
        finally:
            await supabase.close()

    asyncio.run(_run())


@pytest.mark.parametrize(
    "bad_measurements",
    [
        {"height": 129.9, "chest": 88.0, "waist": 68.0, "hip": 94.0, "shoulderWidth": 40.0},
        {"height": 220.1, "chest": 88.0, "waist": 68.0, "hip": 94.0, "shoulderWidth": 40.0},
        {"height": 168.0, "chest": 59.9, "waist": 68.0, "hip": 94.0, "shoulderWidth": 40.0},
        {"height": 168.0, "chest": 150.1, "waist": 68.0, "hip": 94.0, "shoulderWidth": 40.0},
        {"height": 168.0, "chest": 88.0, "waist": 44.9, "hip": 94.0, "shoulderWidth": 40.0},
        {"height": 168.0, "chest": 88.0, "waist": 140.1, "hip": 94.0, "shoulderWidth": 40.0},
        {"height": 168.0, "chest": 88.0, "waist": 68.0, "hip": 64.9, "shoulderWidth": 40.0},
        {"height": 168.0, "chest": 88.0, "waist": 68.0, "hip": 160.1, "shoulderWidth": 40.0},
        {"height": 168.0, "chest": 88.0, "waist": 68.0, "hip": 94.0, "shoulderWidth": 29.9},
        {"height": 168.0, "chest": 88.0, "waist": 68.0, "hip": 94.0, "shoulderWidth": 65.1},
    ],
)
def test_reconstruct_api_blocks_out_of_range_measurements(
    client: TestClient,
    bad_measurements: dict[str, float],
) -> None:
    response = client.post(
        "/api/v1/avatars/reconstruct",
        json={"measurementsCm": bad_measurements},
    )
    assert response.status_code == 422


def test_reconstruct_api_blocks_bad_hex_and_path_traversal(client: TestClient) -> None:
    valid_measurements = {
        "height": 168.0,
        "chest": 88.0,
        "waist": 68.0,
        "hip": 94.0,
        "shoulderWidth": 40.0,
    }
    bad_hex = client.post(
        "/api/v1/avatars/reconstruct",
        json={"measurementsCm": valid_measurements, "skinToneHex": "not-hex"},
    )
    assert bad_hex.status_code == 422

    bad_path = client.post(
        "/api/v1/avatars/reconstruct",
        json={
            "measurementsCm": valid_measurements,
            "sourceImagePath": "../../etc/passwd",
        },
    )
    assert bad_path.status_code == 422


def test_avatar_profile_schema_contract_and_extra_field_rejection(
    avatar_schema: dict[str, Any],
) -> None:
    measurements = BodyMeasurementsCm(
        height=172.0,
        chest=92.0,
        waist=72.0,
        hip=98.0,
        shoulderWidth=42.0,
    )
    profile = reconstruct_avatar(measurements, configured_mode="mock")
    dumped = profile.model_dump(mode="json", by_alias=True)

    validator = Draft202012Validator(avatar_schema, format_checker=FormatChecker())
    validator.validate(dumped)

    # smplxBetas 범위 이탈 거부
    bad_betas = dict(dumped)
    bad_betas["smplxBetas"] = [3.5] + [0.0] * 9
    with pytest.raises(ValidationError):
        AvatarProfile.model_validate(bad_betas)

    # morphWeights 범위 이탈 거부
    bad_morph = dict(dumped)
    bad_morph["morphWeights"] = {
        "morph_chest_scale": 1.2,
        "morph_waist_scale": 0.5,
        "morph_hip_scale": 0.5,
        "morph_shoulder_width": 0.5,
        "morph_height_scale": 0.5,
    }
    with pytest.raises(ValidationError):
        AvatarProfile.model_validate(bad_morph)

    # 미정의 추가 필드 거부 (additionalProperties: false)
    with_extra = dict(dumped)
    with_extra["unexpected"] = True
    with pytest.raises(ValidationError):
        AvatarProfile.model_validate(with_extra)


def test_job_queue_always_passes_measurements_json_on_all_transitions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
        SIGNED_URL_EXPIRES_IN=900,
    )
    supabase = SupabaseClient(settings)
    queue = JobQueue(settings, supabase)
    measurements = BodyMeasurementsCm(
        height=170.0,
        chest=90.0,
        waist=70.0,
        hip=96.0,
        shoulderWidth=41.0,
    )
    expected_measurements = measurements.model_dump(mode="json", by_alias=True)
    owner_id = uuid4()
    initial_path = f"{owner_id}/input.png"

    recorded: list[tuple[str, dict[str, Any] | None, str | None]] = []
    original_upsert = supabase.upsert_avatar_job

    async def _spy_upsert(
        job: AvatarJobResponse,
        *,
        user_id: UUID | None = None,
        source_image_path: str | None = None,
        measurements_json: dict[str, Any] | None = None,
    ) -> AvatarJobResponse:
        recorded.append((job.status, measurements_json, source_image_path))
        return await original_upsert(
            job,
            user_id=user_id,
            source_image_path=source_image_path,
            measurements_json=measurements_json,
        )

    monkeypatch.setattr(supabase, "upsert_avatar_job", _spy_upsert)

    async def _run() -> None:
        try:
            job = await queue.create_job(
                measurements,
                user_id=owner_id,
                source_image_path=initial_path,
            )
            completed = await queue.process_job(
                job.job_id,
                measurements,
                source_image_path=initial_path,
                user_id=owner_id,
            )
            assert completed.status == "completed"

            assert [item[0] for item in recorded] == ["queued", "processing", "completed"]
            for _status, m_json, s_path in recorded:
                assert m_json == expected_measurements
                assert s_path == initial_path

            recorded.clear()

            def _boom(*args: Any, **kwargs: Any) -> AvatarProfile:
                raise RuntimeError("simulated inference error")

            monkeypatch.setattr("app.services.job_queue.reconstruct_avatar", _boom)

            failed_job = await queue.create_job(
                measurements,
                user_id=owner_id,
                source_image_path=initial_path,
            )
            failed = await queue.process_job(
                failed_job.job_id,
                measurements,
                source_image_path=initial_path,
                user_id=owner_id,
            )
            assert failed.status == "failed"

            assert [item[0] for item in recorded] == ["queued", "processing", "failed"]
            for _status, m_json, s_path in recorded:
                assert m_json == expected_measurements
                assert s_path == initial_path
        finally:
            await supabase.close()

    asyncio.run(_run())


def test_settings_validates_max_concurrent_inferences_range() -> None:
    with pytest.raises(ValidationError):
        Settings(MAX_CONCURRENT_INFERENCES=0)

    with pytest.raises(ValidationError):
        Settings(MAX_CONCURRENT_INFERENCES=9)

    assert Settings(MAX_CONCURRENT_INFERENCES=1).max_concurrent_inferences == 1
    assert Settings(MAX_CONCURRENT_INFERENCES=8).max_concurrent_inferences == 8


def test_malformed_bearer_header_returns_401(client: TestClient) -> None:
    res_basic = client.get("/api/v1/outfits", headers={"Authorization": "Basic abc123"})
    assert res_basic.status_code == 401

    res_empty_bearer = client.get("/api/v1/outfits", headers={"Authorization": "Bearer   "})
    assert res_empty_bearer.status_code == 401


def test_supabase_configured_rejects_unsigned_jwt_bypass() -> None:
    sub_uuid = str(uuid4())
    header = base64.urlsafe_b64encode(b'{"alg":"none"}').rstrip(b"=").decode("ascii")
    payload = (
        base64.urlsafe_b64encode(json.dumps({"sub": sub_uuid}).encode("utf-8"))
        .rstrip(b"=")
        .decode("ascii")
    )
    unsigned_jwt = f"{header}.{payload}.unsigned"

    def _auth_reject_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/auth/v1/user"):
            return httpx.Response(401, json={"message": "Invalid JWT"})
        return httpx.Response(404)

    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL="https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    app = create_app(settings)
    with TestClient(app) as supabase_client:
        app.state.supabase_client = SupabaseClient(
            settings,
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(_auth_reject_handler)),
        )
        res = supabase_client.get(
            "/api/v1/outfits",
            headers={"Authorization": f"Bearer {unsigned_jwt}"},
        )
        assert res.status_code == 401


def test_supabase_configured_requires_auth_for_protected_endpoints() -> None:
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL="https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )
    app = create_app(settings)
    valid_measurements = {
        "height": 170.0,
        "chest": 90.0,
        "waist": 70.0,
        "hip": 96.0,
        "shoulderWidth": 41.0,
    }
    outfit_state = {
        "outfitName": "인증 필요 테스트",
        "parts": {
            "hair": None,
            "top": None,
            "bottom": None,
            "shoes": None,
            "accessories": [],
        },
        "makeup": {
            "foundation": {"colorHex": "#E8C3A9", "opacity": 0.35},
            "lip": {"colorHex": "#C85A66", "opacity": 0.75, "gloss": 0.4},
            "blush": {"colorHex": "#E08B8B", "opacity": 0.4},
            "eyeshadow": {"colorHex": "#8C6258", "opacity": 0.55},
        },
    }

    with TestClient(app) as supabase_client:
        assert supabase_client.get("/api/v1/outfits").status_code == 401
        assert (
            supabase_client.post(
                "/api/v1/outfits",
                json={"name": "인증 필요 테스트", "stateJson": outfit_state},
            ).status_code
            == 401
        )
        assert supabase_client.delete(f"/api/v1/outfits/{uuid4()}").status_code == 401
        assert (
            supabase_client.post(
                "/api/v1/avatars/reconstruct",
                json={"measurementsCm": valid_measurements},
            ).status_code
            == 401
        )
        assert supabase_client.get(f"/api/v1/avatars/jobs/{uuid4()}").status_code == 401


def test_reconstruct_blocks_cross_user_source_image_path_with_403(
    client: TestClient,
) -> None:
    auth_uid = uuid4()
    other_uid = uuid4()
    header = base64.urlsafe_b64encode(b'{"alg":"none"}').rstrip(b"=").decode("ascii")
    payload = (
        base64.urlsafe_b64encode(json.dumps({"sub": str(auth_uid)}).encode("utf-8"))
        .rstrip(b"=")
        .decode("ascii")
    )
    token = f"{header}.{payload}.sig"

    res = client.post(
        "/api/v1/avatars/reconstruct",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "measurementsCm": {
                "height": 170.0,
                "chest": 90.0,
                "waist": 70.0,
                "hip": 96.0,
                "shoulderWidth": 41.0,
            },
            "sourceImagePath": f"{other_uid}/img.png",
        },
    )
    assert res.status_code == 403


def test_rls_passthrough_forwards_user_jwt_and_anon_key() -> None:
    user_id = uuid4()
    user_jwt = "user-rls-jwt-token"
    recorded_db_calls: list[tuple[str, str, str | None, str | None]] = []

    def _handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        auth_header = request.headers.get("authorization")
        api_key = request.headers.get("apikey")
        if path.endswith("/auth/v1/user"):
            return httpx.Response(200, json={"id": str(user_id)})
        if "/rest/v1/" in path:
            recorded_db_calls.append((request.method, path, auth_header, api_key))
            if path.endswith("/rest/v1/saved_outfits"):
                if request.method == "GET":
                    return httpx.Response(200, json=[])
                if request.method == "POST":
                    return httpx.Response(201, json=[])
                if request.method == "DELETE":
                    return httpx.Response(200, json=[{"id": str(uuid4())}])
            if path.endswith("/rest/v1/avatar_jobs"):
                if request.method == "POST":
                    return httpx.Response(201, content=b"")
                if request.method == "GET":
                    return httpx.Response(
                        200,
                        json=[
                            {
                                "id": request.url.params.get("id", "eq.").removeprefix("eq."),
                                "user_id": str(user_id),
                                "status": "completed",
                                "progress": 100,
                                "inference_mode": "mock",
                                "result_json": None,
                                "error_message": None,
                            }
                        ],
                    )
        return httpx.Response(404)

    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL="https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
        SUPABASE_ANON_KEY="test-anon-key",
        SUPABASE_RLS_PASSTHROUGH=True,
    )
    app = create_app(settings)
    with TestClient(app) as tc:
        supabase = SupabaseClient(
            settings,
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(_handler)),
        )
        app.state.supabase_client = supabase
        app.state.job_queue = JobQueue(settings, supabase)

        headers = {"Authorization": f"Bearer {user_jwt}"}
        assert tc.get("/api/v1/outfits", headers=headers).status_code == 200
        outfit_state = {
            "outfitName": "RLS 패스스루 코디",
            "parts": {
                "hair": None,
                "top": None,
                "bottom": None,
                "shoes": None,
                "accessories": [],
            },
            "makeup": {
                "foundation": {"colorHex": "#E8C3A9", "opacity": 0.35},
                "lip": {"colorHex": "#C85A66", "opacity": 0.75, "gloss": 0.4},
                "blush": {"colorHex": "#E08B8B", "opacity": 0.4},
                "eyeshadow": {"colorHex": "#8C6258", "opacity": 0.55},
            },
        }
        create_res = tc.post(
            "/api/v1/outfits",
            headers=headers,
            json={"name": "RLS 패스스루 코디", "stateJson": outfit_state},
        )
        assert create_res.status_code == 201
        outfit_id = create_res.json()["id"]
        assert tc.delete(f"/api/v1/outfits/{outfit_id}", headers=headers).status_code == 204

        reconstruct_res = tc.post(
            "/api/v1/avatars/reconstruct",
            headers=headers,
            json={
                "measurementsCm": {
                    "height": 170.0,
                    "chest": 90.0,
                    "waist": 70.0,
                    "hip": 96.0,
                    "shoulderWidth": 41.0,
                }
            },
        )
        assert reconstruct_res.status_code == 202
        supabase.reset_memory_store()
        remote_job_id = uuid4()
        assert tc.get(f"/api/v1/avatars/jobs/{remote_job_id}", headers=headers).status_code == 200

    assert len(recorded_db_calls) >= 5
    for _method, _path, auth_header, api_key in recorded_db_calls:
        assert auth_header == f"Bearer {user_jwt}"
        assert api_key == "test-anon-key"


def test_production_mode_blocks_unauthenticated_user_id_fallback() -> None:
    settings = Settings(
        APP_ENV="production",
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
    )
    assert settings.is_production is True
    assert settings.allow_unauthenticated_user_id_fallback is False

    app = create_app(settings)
    spoofed_uid = uuid4()
    outfit_state = {
        "outfitName": "프로덕션 비인증 테스트",
        "parts": {
            "hair": None,
            "top": None,
            "bottom": None,
            "shoes": None,
            "accessories": [],
        },
        "makeup": {
            "foundation": {"colorHex": "#E8C3A9", "opacity": 0.35},
            "lip": {"colorHex": "#C85A66", "opacity": 0.75, "gloss": 0.4},
            "blush": {"colorHex": "#E08B8B", "opacity": 0.4},
            "eyeshadow": {"colorHex": "#8C6258", "opacity": 0.55},
        },
    }

    with TestClient(app) as tc:
        outfit_res = tc.post(
            "/api/v1/outfits",
            json={
                "userId": str(spoofed_uid),
                "name": "프로덕션 비인증 테스트",
                "stateJson": outfit_state,
            },
        )
        assert outfit_res.status_code == 201
        assert outfit_res.json()["userId"] is None

        list_res = tc.get(f"/api/v1/outfits?userId={spoofed_uid}")
        assert list_res.status_code == 200
        assert [item["id"] for item in list_res.json()] == [outfit_res.json()["id"]]

        reconstruct_res = tc.post(
            "/api/v1/avatars/reconstruct",
            json={
                "userId": str(spoofed_uid),
                "measurementsCm": {
                    "height": 170.0,
                    "chest": 90.0,
                    "waist": 70.0,
                    "hip": 96.0,
                    "shoulderWidth": 41.0,
                },
            },
        )
        assert reconstruct_res.status_code == 202
        job_id = UUID(reconstruct_res.json()["jobId"])
        assert app.state.supabase_client._memory_job_owners[job_id] is None


def test_download_private_image_streams_and_enforces_size_limit_early() -> None:
    user_id = uuid4()
    object_path = f"{user_id}/large.png"
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL="https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )

    class _ExplodingStream(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            raise AssertionError("Content-Length 초과 시 본문 스트림을 읽으면 안 됩니다.")
            yield b""  # pragma: no cover

    class _ChunkedStream(httpx.AsyncByteStream):
        def __init__(self, total_chunks: int, chunk_size: int) -> None:
            self.total_chunks = total_chunks
            self.chunk_size = chunk_size
            self.yielded_chunks = 0

        async def __aiter__(self) -> AsyncIterator[bytes]:
            for _ in range(self.total_chunks):
                self.yielded_chunks += 1
                yield b"x" * self.chunk_size

    async def _run() -> None:
        def _header_limit_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                headers={"Content-Length": "2048"},
                stream=_ExplodingStream(),
            )

        async with httpx.AsyncClient(
            transport=httpx.MockTransport(_header_limit_handler)
        ) as http_client:
            supabase = SupabaseClient(settings, http_client=http_client)
            with pytest.raises(ValueError, match="최대 허용 크기"):
                await supabase.download_private_image(
                    object_path,
                    user_id=user_id,
                    max_bytes=1024,
                )

        chunk_stream = _ChunkedStream(total_chunks=10, chunk_size=400)

        def _chunk_limit_handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, stream=chunk_stream)

        async with httpx.AsyncClient(
            transport=httpx.MockTransport(_chunk_limit_handler)
        ) as http_client:
            supabase = SupabaseClient(settings, http_client=http_client)
            with pytest.raises(ValueError, match="최대 허용 크기"):
                await supabase.download_private_image(
                    object_path,
                    user_id=user_id,
                    max_bytes=1024,
                )
            # 3번째 청크(1200B > 1024B)에서 즉시 중단되어 전체 10개 청크를 소비하지 않는다.
            assert chunk_stream.yielded_chunks == 3

    asyncio.run(_run())


def test_delete_outfit_returns_false_when_remote_returns_empty_despite_memory_cache() -> None:
    user_id = uuid4()
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL="https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )

    def _handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path.endswith("/rest/v1/saved_outfits"):
            return httpx.Response(201, json=[])
        if request.method == "DELETE" and request.url.path.endswith("/rest/v1/saved_outfits"):
            return httpx.Response(200, json=[])
        return httpx.Response(404)

    async def _run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(_handler)) as http_client:
            supabase = SupabaseClient(settings, http_client=http_client)
            payload = SavedOutfitCreateRequest.model_validate(
                {
                    "userId": str(user_id),
                    "name": "원격 삭제 빈 응답 테스트",
                    "stateJson": {
                        "outfitName": "원격 삭제 빈 응답 테스트",
                        "parts": {
                            "hair": None,
                            "top": None,
                            "bottom": None,
                            "shoes": None,
                            "accessories": [],
                        },
                        "makeup": {
                            "foundation": {"colorHex": "#E8C3A9", "opacity": 0.35},
                            "lip": {"colorHex": "#C85A66", "opacity": 0.75, "gloss": 0.4},
                            "blush": {"colorHex": "#E08B8B", "opacity": 0.4},
                            "eyeshadow": {"colorHex": "#8C6258", "opacity": 0.55},
                        },
                    },
                }
            )
            record = await supabase.create_outfit(payload)
            assert record.id in supabase._memory_outfits
            deleted = await supabase.delete_outfit(record.id, user_id=user_id)
            assert deleted is False

    asyncio.run(_run())


def test_rate_limit_returns_429_with_cors_and_excludes_health() -> None:
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
        RATE_LIMIT_ENABLED=True,
        RATE_LIMIT_WINDOW_SECONDS=60,
        RATE_LIMIT_RECONSTRUCT_MAX_REQUESTS=2,
        RATE_LIMIT_API_MAX_REQUESTS=50,
        CORS_ORIGINS="http://localhost:5173",
    )
    app = create_app(settings)
    body = {
        "measurementsCm": {
            "height": 170.0,
            "chest": 90.0,
            "waist": 70.0,
            "hip": 96.0,
            "shoulderWidth": 41.0,
        }
    }
    origin_headers = {"Origin": "http://localhost:5173"}

    with TestClient(app) as tc:
        res1 = tc.post("/api/v1/avatars/reconstruct", json=body, headers=origin_headers)
        assert res1.status_code == 202
        assert res1.headers["X-RateLimit-Limit"] == "2"
        assert res1.headers["X-RateLimit-Remaining"] == "1"

        res2 = tc.post("/api/v1/avatars/reconstruct", json=body, headers=origin_headers)
        assert res2.status_code == 202
        assert res2.headers["X-RateLimit-Limit"] == "2"
        assert res2.headers["X-RateLimit-Remaining"] == "0"

        res3 = tc.post("/api/v1/avatars/reconstruct", json=body, headers=origin_headers)
        assert res3.status_code == 429
        assert int(res3.headers["Retry-After"]) >= 1
        assert res3.headers["X-RateLimit-Limit"] == "2"
        assert res3.headers["X-RateLimit-Remaining"] == "0"
        assert res3.headers["Access-Control-Allow-Origin"] == "http://localhost:5173"
        assert "요청이 너무 많습니다" in res3.json()["detail"]

        for _ in range(5):
            health_res = tc.get("/health", headers=origin_headers)
            assert health_res.status_code == 200
            assert "X-RateLimit-Limit" not in health_res.headers


def test_security_headers_request_id_and_json_logs_redact_secrets() -> None:
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
        LOG_FORMAT="json",
        LOG_LEVEL="INFO",
    )
    app = create_app(settings)
    secret_token = "super-secret-jwt-value-do-not-leak"

    app_logger = logging.getLogger("app")
    assert len(app_logger.handlers) == 1
    stream_handler = app_logger.handlers[0]
    assert isinstance(stream_handler, logging.StreamHandler)
    assert isinstance(stream_handler.formatter, JsonLogFormatter)

    log_buffer = io.StringIO()
    original_stream = stream_handler.setStream(log_buffer)
    try:
        with TestClient(app) as tc:
            res_custom = tc.get(
                "/api/v1/outfits?secretParam=do-not-log-query",
                headers={
                    "X-Request-ID": "custom-req-123",
                    "Authorization": f"Bearer {secret_token}",
                },
            )
            assert res_custom.status_code == 200
            assert res_custom.headers["X-Request-ID"] == "custom-req-123"
            assert res_custom.headers["X-Content-Type-Options"] == "nosniff"
            assert res_custom.headers["X-Frame-Options"] == "DENY"
            assert res_custom.headers["Referrer-Policy"] == "no-referrer"
            assert res_custom.headers["Cache-Control"] == "no-store"

            res_invalid_id = tc.get(
                "/health",
                headers={"X-Request-ID": "invalid id !@#"},
            )
            assert res_invalid_id.status_code == 200
            generated_id = res_invalid_id.headers["X-Request-ID"]
            assert generated_id != "invalid id !@#"
            assert len(generated_id) == 32
            assert res_invalid_id.headers["X-Content-Type-Options"] == "nosniff"
    finally:
        stream_handler.setStream(original_stream)

    raw_output = log_buffer.getvalue().strip()
    lines = [line for line in raw_output.splitlines() if line.strip()]
    assert len(lines) >= 2
    parsed_first = json.loads(lines[0])
    assert parsed_first["requestId"] == "custom-req-123"
    assert parsed_first["method"] == "GET"
    assert parsed_first["path"] == "/api/v1/outfits"
    assert parsed_first["statusCode"] == 200
    assert "durationMs" in parsed_first
    assert "clientIp" in parsed_first

    assert secret_token not in raw_output
    assert "do-not-log-query" not in raw_output


def test_rate_limit_blocks_random_bearer_token_bypass() -> None:
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
        RATE_LIMIT_ENABLED=True,
        RATE_LIMIT_WINDOW_SECONDS=60,
        RATE_LIMIT_RECONSTRUCT_MAX_REQUESTS=2,
        RATE_LIMIT_API_MAX_REQUESTS=50,
    )
    app = create_app(settings)
    body = {
        "measurementsCm": {
            "height": 170.0,
            "chest": 90.0,
            "waist": 70.0,
            "hip": 96.0,
            "shoulderWidth": 41.0,
        }
    }

    with TestClient(app) as tc:
        for i in range(2):
            res = tc.post(
                "/api/v1/avatars/reconstruct",
                json=body,
                headers={"Authorization": f"Bearer fake-token-{i}"},
            )
            assert res.status_code == 202

        blocked = tc.post(
            "/api/v1/avatars/reconstruct",
            json=body,
            headers={"Authorization": "Bearer fake-token-2"},
        )
        assert blocked.status_code == 429


def test_production_mode_rejects_unverified_jwt_with_401() -> None:
    settings = Settings(
        APP_ENV="production",
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
    )
    app = create_app(settings)
    header = base64.urlsafe_b64encode(b'{"alg":"none"}').rstrip(b"=").decode("ascii")
    payload = (
        base64.urlsafe_b64encode(json.dumps({"sub": str(uuid4())}).encode("utf-8"))
        .rstrip(b"=")
        .decode("ascii")
    )
    unsigned_jwt = f"{header}.{payload}.sig"
    auth_headers = {"Authorization": f"Bearer {unsigned_jwt}"}

    with TestClient(app) as tc:
        outfits_res = tc.get("/api/v1/outfits", headers=auth_headers)
        assert outfits_res.status_code == 401

        reconstruct_res = tc.post(
            "/api/v1/avatars/reconstruct",
            headers=auth_headers,
            json={
                "measurementsCm": {
                    "height": 170.0,
                    "chest": 90.0,
                    "waist": 70.0,
                    "hip": 96.0,
                    "shoulderWidth": 41.0,
                }
            },
        )
        assert reconstruct_res.status_code == 401


def test_cors_exposes_rate_limit_and_request_id_headers() -> None:
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
        CORS_ORIGINS="http://localhost:5173",
    )
    app = create_app(settings)

    with TestClient(app) as tc:
        res = tc.get("/api/v1/outfits", headers={"Origin": "http://localhost:5173"})
        assert res.status_code == 200
        exposed_raw = res.headers.get("access-control-expose-headers", "")
        exposed = {item.strip().lower() for item in exposed_raw.split(",") if item.strip()}
        assert {
            "x-request-id",
            "retry-after",
            "x-ratelimit-limit",
            "x-ratelimit-remaining",
        }.issubset(exposed)


def test_rate_limit_ignores_spoofed_x_forwarded_for_when_untrusted() -> None:
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
        RATE_LIMIT_ENABLED=True,
        RATE_LIMIT_WINDOW_SECONDS=60,
        RATE_LIMIT_RECONSTRUCT_MAX_REQUESTS=2,
        TRUST_PROXY_HEADERS=False,
    )
    app = create_app(settings)
    body = {
        "measurementsCm": {
            "height": 170.0,
            "chest": 90.0,
            "waist": 70.0,
            "hip": 96.0,
            "shoulderWidth": 41.0,
        }
    }

    with TestClient(app) as tc:
        for i in range(2):
            res = tc.post(
                "/api/v1/avatars/reconstruct",
                json=body,
                headers={"X-Forwarded-For": f"203.0.113.{i + 1}"},
            )
            assert res.status_code == 202

        blocked = tc.post(
            "/api/v1/avatars/reconstruct",
            json=body,
            headers={"X-Forwarded-For": "203.0.113.99"},
        )
        assert blocked.status_code == 429


def test_unsafe_request_id_is_rejected_and_replaced_with_hex_uuid() -> None:
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
    )
    app = create_app(settings)

    with TestClient(app) as tc:
        for bad_id in ("bad;id with space", "../evil/123", "has$symbol"):
            res = tc.get("/health", headers={"X-Request-ID": bad_id})
            assert res.status_code == 200
            returned_id = res.headers["X-Request-ID"]
            assert returned_id != bad_id
            assert re.fullmatch(r"[0-9a-f]{32}", returned_id) is not None


def test_download_handles_non_numeric_content_length_and_storage_rls_passthrough() -> None:
    user_id = uuid4()
    user_jwt = "user-storage-jwt-token"
    object_path = f"{user_id}/photo.png"
    recorded_storage_calls: list[tuple[str, str, str | None, str | None]] = []

    class _OversizedStream(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            yield b"a" * 600
            yield b"b" * 600

    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL="https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
        SUPABASE_ANON_KEY="test-anon-key",
        SUPABASE_RLS_PASSTHROUGH=True,
    )

    def _storage_handler(request: httpx.Request) -> httpx.Response:
        recorded_storage_calls.append(
            (
                request.method,
                request.url.path,
                request.headers.get("authorization"),
                request.headers.get("apikey"),
            )
        )
        if request.method == "POST" and "/storage/v1/object/sign/" in request.url.path:
            return httpx.Response(200, json={"signedURL": "/object/sign/signed-ok"})
        if request.method == "POST" and "/storage/v1/object/" in request.url.path:
            return httpx.Response(200, json={"Key": object_path})
        if request.method == "GET" and "/storage/v1/object/" in request.url.path:
            return httpx.Response(
                200,
                headers={"Content-Length": "invalid"},
                stream=_OversizedStream(),
            )
        return httpx.Response(404)

    async def _run() -> None:
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(_storage_handler)
        ) as http_client:
            supabase = SupabaseClient(settings, http_client=http_client)
            uploaded = await supabase.upload_private_image(
                object_path,
                b"png-bytes",
                content_type="image/png",
                access_token=user_jwt,
            )
            assert uploaded == object_path

            signed = await supabase.create_signed_url(
                object_path,
                expires_in=300,
                access_token=user_jwt,
            )
            assert "signed-ok" in signed["signedUrl"]

            with pytest.raises(ValueError, match="최대 허용 크기"):
                await supabase.download_private_image(
                    object_path,
                    user_id=user_id,
                    max_bytes=1024,
                    access_token=user_jwt,
                )

    asyncio.run(_run())

    assert len(recorded_storage_calls) == 3
    for _method, _path, auth_header, api_key in recorded_storage_calls:
        assert auth_header == f"Bearer {user_jwt}"
        assert api_key == "test-anon-key"


def test_publishable_key_only_enables_rls_passthrough_and_blocks_unauthenticated_routes() -> None:
    user_id = uuid4()
    user_jwt = "publishable-mode-user-jwt"
    recorded: list[tuple[str, str, str | None, str | None]] = []

    settings = Settings(
        APP_ENV="production",
        INFERENCE_MODE="mock",
        SUPABASE_URL="https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY=None,
        SUPABASE_PUBLISHABLE_KEY="sb_publishable_test_key",
        SUPABASE_ANON_KEY=None,
        SUPABASE_RLS_PASSTHROUGH=True,
    )
    assert settings.supabase_configured is True
    assert settings.supabase_client_key == "sb_publishable_test_key"

    def _handler(request: httpx.Request) -> httpx.Response:
        recorded.append(
            (
                request.method,
                request.url.path,
                request.headers.get("apikey"),
                request.headers.get("authorization"),
            )
        )
        if request.url.path == "/auth/v1/user":
            if request.headers.get("authorization") == f"Bearer {user_jwt}":
                return httpx.Response(200, json={"id": str(user_id)})
            return httpx.Response(401, json={"message": "invalid"})
        if request.url.path == "/rest/v1/catalog_items":
            return httpx.Response(200, json=[])
        if request.url.path == "/rest/v1/saved_outfits":
            return httpx.Response(200, json=[])
        return httpx.Response(404)

    async def _run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(_handler)) as http_client:
            app = create_app(settings)
            mock_supabase = SupabaseClient(settings, http_client=http_client)
            from app.deps import get_supabase_client

            app.dependency_overrides[get_supabase_client] = lambda: mock_supabase
            with TestClient(app) as tc:
                health = tc.get("/health")
                assert health.status_code == 200
                assert health.json()["storageMode"] == "supabase"

                catalog = tc.get("/api/v1/catalog")
                assert catalog.status_code == 200

                unauth_outfits = tc.get("/api/v1/outfits")
                assert unauth_outfits.status_code == 401

                auth_outfits = tc.get(
                    "/api/v1/outfits",
                    headers={"Authorization": f"Bearer {user_jwt}"},
                )
                assert auth_outfits.status_code == 200
                assert auth_outfits.json() == []
            app.dependency_overrides.clear()

    asyncio.run(_run())

    assert ("GET", "/rest/v1/catalog_items", "sb_publishable_test_key", None) in recorded
    assert (
        "GET",
        "/rest/v1/saved_outfits",
        "sb_publishable_test_key",
        f"Bearer {user_jwt}",
    ) in recorded

