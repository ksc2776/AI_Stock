"""아바타 복원 API 엔드포인트 통합 테스트."""

from __future__ import annotations

import io
import json
from typing import Any
from uuid import uuid4

from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator, FormatChecker
from PIL import Image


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
