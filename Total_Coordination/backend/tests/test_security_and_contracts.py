"""보안 제약 및 공용 계약(avatar_schema.json) 엄격 검증 테스트."""

from __future__ import annotations

import asyncio
import base64
import json
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator, FormatChecker
from pydantic import ValidationError

from app.config import Settings
from app.main import create_app
from app.schemas.avatar import AvatarJobResponse, AvatarProfile, BodyMeasurementsCm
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

