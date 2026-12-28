"""아바타 복원 API 엔드포인트 통합 테스트."""

from __future__ import annotations

import asyncio
import base64
import io
import json
import threading
import time
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator, FormatChecker
from PIL import Image

from app.config import Settings
from app.schemas.avatar import AvatarJobResponse, BodyMeasurementsCm
from app.services.job_queue import JobQueue
from app.services.smplx_pipeline import reconstruct_avatar
from app.services.supabase_client import SupabaseClient


def _make_jwt(sub: str) -> str:
    header = base64.urlsafe_b64encode(b'{"alg":"none"}').rstrip(b"=").decode("ascii")
    payload = (
        base64.urlsafe_b64encode(json.dumps({"sub": sub}).encode("utf-8"))
        .rstrip(b"=")
        .decode("ascii")
    )
    return f"{header}.{payload}.sig"


def _sample_png_bytes(color: tuple[int, int, int] = (232, 195, 169)) -> bytes:
    image = Image.new("RGB", (48, 48), color=color)
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def test_health_endpoint(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["inferenceMode"] == "mock"
    assert body["storageMode"] == "memory"


def test_reconstruct_json_and_poll_completed(
    client: TestClient,
    avatar_schema: dict[str, Any],
) -> None:
    payload = {
        "measurementsCm": {
            "height": 170.0,
            "chest": 90.0,
            "waist": 70.0,
            "hip": 96.0,
            "shoulderWidth": 41.0,
        },
        "skinToneHex": "#e1b899",
    }

    post_res = client.post("/api/v1/avatars/reconstruct", json=payload)
    assert post_res.status_code == 202
    accepted = post_res.json()
    assert "jobId" in accepted
    job_id = accepted["jobId"]

    poll_res = client.get(f"/api/v1/avatars/jobs/{job_id}")
    assert poll_res.status_code == 200
    job_body = poll_res.json()
    assert job_body["jobId"] == job_id
    assert job_body["status"] == "completed"
    assert job_body["progress"] == 100
    assert job_body["inferenceMode"] == "mock"
    assert job_body["result"] is not None
    assert job_body["result"]["skinToneHex"] == "#E1B899"

    validator = Draft202012Validator(avatar_schema, format_checker=FormatChecker())
    validator.validate(job_body["result"])


def test_reconstruct_multipart_with_image_and_schema_validation(
    client: TestClient,
    avatar_schema: dict[str, Any],
) -> None:
    measurements = {
        "height": 165.0,
        "chest": 86.0,
        "waist": 66.0,
        "hip": 92.0,
        "shoulderWidth": 39.0,
    }
    png_bytes = _sample_png_bytes((205, 165, 135))

    post_res = client.post(
        "/api/v1/avatars/reconstruct",
        data={"measurementsCm": json.dumps(measurements)},
        files={"file": ("portrait.png", png_bytes, "image/png")},
    )
    assert post_res.status_code == 202
    job_id = post_res.json()["jobId"]

    poll_res = client.get(f"/api/v1/avatars/jobs/{job_id}")
    assert poll_res.status_code == 200
    job_body = poll_res.json()
    assert job_body["status"] == "completed"
    assert job_body["result"]["skinToneHex"] == "#CDA587"

    validator = Draft202012Validator(avatar_schema, format_checker=FormatChecker())
    validator.validate(job_body["result"])


def test_reconstruct_multipart_individual_fields(client: TestClient) -> None:
    post_res = client.post(
        "/api/v1/avatars/reconstruct",
        data={
            "height": "168",
            "chest": "88",
            "waist": "68",
            "hip": "94",
            "shoulderWidth": "40",
        },
    )
    assert post_res.status_code == 202
    job_id = post_res.json()["jobId"]

    poll_res = client.get(f"/api/v1/avatars/jobs/{job_id}")
    assert poll_res.status_code == 200
    result = poll_res.json()["result"]
    assert result["morphWeights"]["morph_height_scale"] == 0.5
    assert result["skinToneHex"] == "#E8C3A9"


def test_reconstruct_rejects_unsupported_file_type(client: TestClient) -> None:
    measurements = {
        "height": 168,
        "chest": 88,
        "waist": 68,
        "hip": 94,
        "shoulderWidth": 40,
    }
    post_res = client.post(
        "/api/v1/avatars/reconstruct",
        data={"measurementsCm": json.dumps(measurements)},
        files={"file": ("bad.txt", b"hello", "text/plain")},
    )
    assert post_res.status_code == 415


def test_get_unknown_job_returns_404(client: TestClient) -> None:
    response = client.get(f"/api/v1/avatars/jobs/{uuid4()}")
    assert response.status_code == 404


def test_get_inference_runtime_endpoint(client: TestClient) -> None:
    response = client.get("/api/v1/avatars/runtime")
    assert response.status_code == 200
    body = response.json()
    expected_keys = {
        "configuredMode",
        "effectiveMode",
        "torchInstalled",
        "cudaAvailable",
        "cudaDeviceName",
        "modelDirConfigured",
        "weightsReady",
        "modelFilesFound",
        "fallbackReason",
    }
    assert set(body.keys()) == expected_keys
    assert body["effectiveMode"] == "mock"
    # 호스트 절대 경로가 응답에 노출되지 않아야 함
    serialized = json.dumps(body, ensure_ascii=False)
    assert "C:\\" not in serialized and "C:/" not in serialized


def test_job_queue_enforces_max_concurrent_inferences(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    settings = Settings(
        INFERENCE_MODE="mock",
        SUPABASE_URL=None,
        SUPABASE_SERVICE_ROLE_KEY=None,
        MAX_CONCURRENT_INFERENCES=1,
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

    lock = threading.Lock()
    active_count = 0
    max_observed = 0

    def _slow_reconstruct(*args: Any, **kwargs: Any) -> Any:
        nonlocal active_count, max_observed
        with lock:
            active_count += 1
            max_observed = max(max_observed, active_count)
        try:
            time.sleep(0.05)
            return reconstruct_avatar(*args, **kwargs)
        finally:
            with lock:
                active_count -= 1

    monkeypatch.setattr("app.services.job_queue.reconstruct_avatar", _slow_reconstruct)

    async def _run() -> None:
        try:
            jobs = [await queue.create_job(measurements) for _ in range(3)]
            results = await asyncio.gather(
                *(queue.process_job(j.job_id, measurements) for j in jobs)
            )
            assert all(res.status == "completed" for res in results)
            assert max_observed == 1
        finally:
            await supabase.close()

    asyncio.run(_run())


def test_reconstruct_prefers_authenticated_user_id_over_body(
    client: TestClient,
) -> None:
    auth_uid = uuid4()
    spoofed_uid = uuid4()
    token = _make_jwt(str(auth_uid))
    recorded_users: list[UUID | None] = []
    original_create_job = client.app.state.job_queue.create_job

    async def _spy_create_job(
        measurements: BodyMeasurementsCm,
        *,
        user_id: UUID | None = None,
        source_image_path: str | None = None,
    ) -> AvatarJobResponse:
        recorded_users.append(user_id)
        return await original_create_job(
            measurements,
            user_id=user_id,
            source_image_path=source_image_path,
        )

    client.app.state.job_queue.create_job = _spy_create_job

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
            "userId": str(spoofed_uid),
        },
    )
    assert res.status_code == 202
    assert recorded_users == [auth_uid]


def test_supabase_client_persists_and_restores_progress_and_inference_mode() -> None:
    posted_rows: list[dict[str, Any]] = []
    job_id = uuid4()
    user_id = uuid4()

    def _handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path.endswith("/rest/v1/avatar_jobs"):
            posted_rows.append(json.loads(request.content.decode("utf-8")))
            return httpx.Response(201, content=b"")
        if request.method == "GET" and request.url.path.endswith("/rest/v1/avatar_jobs"):
            return httpx.Response(
                200,
                json=[
                    {
                        "id": str(job_id),
                        "user_id": str(user_id),
                        "status": "processing",
                        "progress": 42,
                        "inference_mode": "cpu",
                        "result_json": None,
                        "error_message": None,
                    }
                ],
            )
        return httpx.Response(404)

    settings = Settings(
        INFERENCE_MODE="cpu",
        SUPABASE_URL="https://example.supabase.co",
        SUPABASE_SERVICE_ROLE_KEY="test-service-role-key",
    )

    async def _run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(_handler)) as http_client:
            supabase = SupabaseClient(settings, http_client=http_client)
            job = AvatarJobResponse(
                jobId=job_id,
                status="processing",
                progress=42,
                inferenceMode="cpu",
            )
            await supabase.upsert_avatar_job(job, user_id=user_id)
            assert posted_rows[0]["progress"] == 42
            assert posted_rows[0]["inference_mode"] == "cpu"

            # 메모리 캐시를 비우고 원격 조회 복원 검증
            supabase.reset_memory_store()
            restored = await supabase.get_avatar_job(job_id)
            assert restored is not None
            assert restored.progress == 42
            assert restored.inference_mode == "cpu"

    asyncio.run(_run())


def test_reconstruct_downloads_private_storage_source_image_path(
    client: TestClient,
) -> None:
    user_id = uuid4()
    token = _make_jwt(str(user_id))
    object_path = f"{user_id}/portrait.png"
    png_bytes = _sample_png_bytes((190, 140, 110))

    asyncio.run(
        client.app.state.supabase_client.upload_private_image(
            object_path,
            png_bytes,
            content_type="image/png",
        )
    )

    post_res = client.post(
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
            "sourceImagePath": object_path,
        },
    )
    assert post_res.status_code == 202
    job_id = post_res.json()["jobId"]

    poll_res = client.get(
        f"/api/v1/avatars/jobs/{job_id}",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert poll_res.status_code == 200
    body = poll_res.json()
    assert body["status"] == "completed"
    assert body["result"]["skinToneHex"] == "#BE8C6E"


def test_get_avatar_job_isolates_other_user_with_404(client: TestClient) -> None:
    owner_token = _make_jwt(str(uuid4()))
    other_token = _make_jwt(str(uuid4()))

    post_res = client.post(
        "/api/v1/avatars/reconstruct",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={
            "measurementsCm": {
                "height": 170.0,
                "chest": 90.0,
                "waist": 70.0,
                "hip": 96.0,
                "shoulderWidth": 41.0,
            },
        },
    )
    assert post_res.status_code == 202
    job_id = post_res.json()["jobId"]

    other_res = client.get(
        f"/api/v1/avatars/jobs/{job_id}",
        headers={"Authorization": f"Bearer {other_token}"},
    )
    assert other_res.status_code == 404

    owner_res = client.get(
        f"/api/v1/avatars/jobs/{job_id}",
        headers={"Authorization": f"Bearer {owner_token}"},
    )
    assert owner_res.status_code == 200


def test_reconstruct_multipart_accepts_image_content_type_with_params(
    client: TestClient,
) -> None:
    png_bytes = _sample_png_bytes((205, 165, 135))
    post_res = client.post(
        "/api/v1/avatars/reconstruct",
        data={
            "height": "168",
            "chest": "88",
            "waist": "68",
            "hip": "94",
            "shoulderWidth": "40",
        },
        files={"file": ("portrait.png", png_bytes, "image/png; charset=binary")},
    )
    assert post_res.status_code == 202
    job_id = post_res.json()["jobId"]

    poll_res = client.get(f"/api/v1/avatars/jobs/{job_id}")
    assert poll_res.status_code == 200
    assert poll_res.json()["status"] == "completed"


def test_reconstruct_rejects_oversized_file_with_413(client: TestClient) -> None:
    oversized = b"x" * (client.app.state.settings.max_upload_size_bytes + 1)
    post_res = client.post(
        "/api/v1/avatars/reconstruct",
        data={
            "height": "168",
            "chest": "88",
            "waist": "68",
            "hip": "94",
            "shoulderWidth": "40",
        },
        files={"file": ("big.png", oversized, "image/png")},
    )
    assert post_res.status_code == 413
