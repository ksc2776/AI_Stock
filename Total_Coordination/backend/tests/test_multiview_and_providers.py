"""3면 사진 분석, 멀티뷰 업로드 및 Pluggable 3D 복원 프로바이더 테스트."""

from __future__ import annotations

import io
import json
import logging
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator, FormatChecker
from PIL import Image, ImageDraw
from pydantic import ValidationError

from app.config import Settings
from app.main import create_app
from app.schemas.avatar import AvatarProfile, BodyMeasurementsCm
from app.services.reconstruction_providers import (
    ExternalHttpReconstructionProvider,
    LocalSmplxProvider,
    is_external_provider_configured,
    list_provider_infos,
    resolve_provider,
    validate_safe_external_https_url,
)
from app.services.smplx_pipeline import (
    DEFAULT_SKIN_TONE_HEX,
    analyze_multiview_photos,
    reconstruct_avatar,
)


def _to_png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_person_silhouette(
    *,
    bg_rgb: tuple[int, int, int] = (248, 248, 248),
    skin_rgb: tuple[int, int, int] = (218, 178, 148),
    hair_rgb: tuple[int, int, int] = (46, 32, 24),
    body_rgb: tuple[int, int, int] = (180, 140, 120),
    width_scale: float = 1.0,
) -> bytes:
    img = Image.new("RGB", (180, 260), color=bg_rgb)
    draw = ImageDraw.Draw(img)
    cx = 90

    # 머리(헤어 상단 + 얼굴 중앙)
    head_half = max(10, int(18 * min(width_scale, 1.2)))
    draw.rectangle([cx - head_half, 18, cx + head_half, 42], fill=hair_rgb)
    draw.rectangle([cx - head_half, 42, cx + head_half, 68], fill=skin_rgb)

    # 어깨/가슴/허리/골반/다리 실루엣
    sh_half = max(14, int(30 * width_scale))
    ch_half = max(12, int(25 * width_scale))
    wa_half = max(10, int(20 * width_scale))
    hi_half = max(12, int(27 * width_scale))
    leg_half = max(8, int(18 * width_scale))

    draw.rectangle([cx - sh_half, 68, cx + sh_half, 92], fill=body_rgb)
    draw.rectangle([cx - ch_half, 92, cx + ch_half, 118], fill=skin_rgb)
    draw.rectangle([cx - wa_half, 118, cx + wa_half, 142], fill=skin_rgb)
    draw.rectangle([cx - hi_half, 142, cx + hi_half, 172], fill=skin_rgb)
    draw.rectangle([cx - leg_half, 172, cx + leg_half, 244], fill=body_rgb)
    return _to_png(img)


def _make_side_profile(
    *,
    bg_rgb: tuple[int, int, int] = (248, 248, 248),
    skin_rgb: tuple[int, int, int] = (218, 178, 148),
    hair_rgb: tuple[int, int, int] = (46, 32, 24),
    body_rgb: tuple[int, int, int] = (180, 140, 120),
    depth_scale: float = 1.0,
) -> bytes:
    img = Image.new("RGB", (180, 260), color=bg_rgb)
    draw = ImageDraw.Draw(img)
    cx = 90
    head_half = max(8, int(12 * min(depth_scale, 1.15)))
    draw.rectangle([cx - head_half, 18, cx + head_half, 42], fill=hair_rgb)
    draw.rectangle([cx - head_half, 42, cx + head_half, 68], fill=skin_rgb)

    ch_half = max(6, int(16 * depth_scale))
    wa_half = max(5, int(12 * depth_scale))
    hi_half = max(6, int(17 * depth_scale))
    leg_half = max(5, int(12 * depth_scale))

    draw.rectangle([cx - ch_half, 68, cx + ch_half, 102], fill=body_rgb)
    draw.rectangle([cx - wa_half, 102, cx + wa_half, 128], fill=skin_rgb)
    draw.rectangle([cx - hi_half, 128, cx + hi_half, 162], fill=skin_rgb)
    draw.rectangle([cx - leg_half, 162, cx + leg_half, 244], fill=body_rgb)
    return _to_png(img)


def _make_back_view(
    *,
    bg_rgb: tuple[int, int, int] = (248, 248, 248),
    hair_rgb: tuple[int, int, int] = (54, 34, 22),
    body_rgb: tuple[int, int, int] = (170, 145, 130),
    width_scale: float = 1.0,
) -> bytes:
    img = Image.new("RGB", (180, 260), color=bg_rgb)
    draw = ImageDraw.Draw(img)
    cx = 90
    head_half = max(10, int(18 * min(width_scale, 1.2)))
    draw.rectangle([cx - head_half, 18, cx + head_half, 74], fill=hair_rgb)
    sh_half = max(14, int(29 * width_scale))
    draw.rectangle([cx - sh_half, 68, cx + sh_half, 172], fill=body_rgb)
    leg_half = max(8, int(17 * width_scale))
    draw.rectangle([cx - leg_half, 172, cx + leg_half, 244], fill=body_rgb)
    return _to_png(img)


def _base_measurements() -> BodyMeasurementsCm:
    return BodyMeasurementsCm(
        height=168.0,
        chest=88.0,
        waist=68.0,
        hip=94.0,
        shoulderWidth=40.0,
    )


def test_config_provider_settings_and_empty_to_none() -> None:
    s = Settings(
        INFERENCE_MODE="mock",
        RECONSTRUCTION_PROVIDER="EXTERNAL_HTTP",
        EXTERNAL_RECON_API_URL="   ",
        EXTERNAL_RECON_API_KEY="",
        EXTERNAL_RECON_TIMEOUT_SECONDS=45.0,
    )
    assert s.reconstruction_provider == "external_http"
    assert s.external_recon_api_url is None
    assert s.external_recon_api_key is None
    assert s.external_recon_timeout_seconds == 45.0

    # repr에 API 키가 노출되지 않아야 함
    secret = "sk-super-secret-recon-key-12345"
    s_secret = Settings(
        EXTERNAL_RECON_API_URL="https://recon.example.com/v1/reconstruct",
        EXTERNAL_RECON_API_KEY=secret,
    )
    assert secret not in repr(s_secret)
    assert "recon.example.com" not in repr(s_secret)

    with pytest.raises(ValidationError):
        Settings(EXTERNAL_RECON_TIMEOUT_SECONDS=0.5)
    with pytest.raises(ValidationError):
        Settings(EXTERNAL_RECON_TIMEOUT_SECONDS=121.0)


def test_analyze_multiview_photos_full_partial_and_corrupt() -> None:
    base = _base_measurements()
    front = _make_person_silhouette(skin_rgb=(210, 168, 138), hair_rgb=(40, 28, 22))
    side_thin = _make_side_profile(depth_scale=0.75)
    side_thick = _make_side_profile(depth_scale=1.25)
    back = _make_back_view(hair_rgb=(80, 44, 28))

    # 0면
    empty_res = analyze_multiview_photos(fallback_measurements=base)
    assert empty_res.views_provided == []
    assert empty_res.estimated_skin_tone_hex == DEFAULT_SKIN_TONE_HEX
    assert empty_res.estimated_hair_color_hex is None
    assert empty_res.silhouette_confidence == 0.0
    assert empty_res.estimated_measurements_cm == base

    # 1면 (정면만)
    one_res = analyze_multiview_photos(front_bytes=front, fallback_measurements=base)
    assert one_res.views_provided == ["front"]
    assert one_res.estimated_hair_color_hex is not None
    assert 0.0 < one_res.silhouette_confidence < 0.6

    # 2면 (정면 + 측면)
    two_res = analyze_multiview_photos(
        front_bytes=front,
        side_bytes=side_thick,
        fallback_measurements=base,
    )
    assert two_res.views_provided == ["front", "side"]
    assert two_res.silhouette_confidence > one_res.silhouette_confidence

    # 3면 (얇은 측면 vs 두꺼운 측면 -> 둘레 보정 방향 검증)
    full_thin = analyze_multiview_photos(
        front_bytes=front,
        side_bytes=side_thin,
        back_bytes=back,
        fallback_measurements=base,
    )
    full_thick = analyze_multiview_photos(
        front_bytes=front,
        side_bytes=side_thick,
        back_bytes=back,
        fallback_measurements=base,
    )
    assert full_thin.views_provided == ["front", "side", "back"]
    assert full_thick.silhouette_confidence > two_res.silhouette_confidence
    assert full_thick.estimated_hair_color_hex is not None
    assert full_thin.estimated_measurements_cm is not None
    assert full_thick.estimated_measurements_cm is not None
    assert full_thick.estimated_measurements_cm.chest > full_thin.estimated_measurements_cm.chest
    assert full_thick.estimated_measurements_cm.waist > full_thin.estimated_measurements_cm.waist
    assert full_thick.estimated_measurements_cm.hip > full_thin.estimated_measurements_cm.hip

    # 손상 바이트 + 정상 바이트 혼합 -> 안전 무시
    mixed_res = analyze_multiview_photos(
        front_bytes=b"corrupt-image",
        side_bytes=None,
        back_bytes=back,
        fallback_measurements=base,
    )
    assert mixed_res.views_provided == ["back"]
    assert mixed_res.estimated_hair_color_hex is not None


def test_analyze_multiview_photos_clamps_extreme_measurements() -> None:
    front = _make_person_silhouette(width_scale=1.8)
    side = _make_person_silhouette(width_scale=1.8)
    extreme = BodyMeasurementsCm(
        height=220.0,
        chest=150.0,
        waist=140.0,
        hip=160.0,
        shoulderWidth=65.0,
    )
    summary = analyze_multiview_photos(
        front_bytes=front,
        side_bytes=side,
        fallback_measurements=extreme,
    )
    est = summary.estimated_measurements_cm
    assert est is not None
    assert 130.0 <= est.height <= 220.0
    assert 60.0 <= est.chest <= 150.0
    assert 45.0 <= est.waist <= 140.0
    assert 65.0 <= est.hip <= 160.0
    assert 30.0 <= est.shoulder_width <= 65.0


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "file:///etc/passwd",
        "http://example.com/avatar.glb",
        "http://127.0.0.1:8000/avatar.glb",
        "https://127.0.0.1/avatar.glb",
        "https://localhost/avatar.glb",
        "https://sub.localhost/avatar.glb",
        "https://10.0.0.5/avatar.glb",
        "https://172.16.0.1/avatar.glb",
        "https://192.168.1.10/avatar.glb",
        "https://169.254.169.254/latest/meta-data/",
        "https://0.0.0.0/avatar.glb",
        "https://[::1]/avatar.glb",
        "https://[::ffff:127.0.0.1]/avatar.glb",
        "https://user:pass@recon.example.com/api",
        "https://2130706433/avatar.glb",
        "https://internal.local/api",
    ],
)
def test_validate_safe_external_https_url_blocks_unsafe_targets(bad_url: str) -> None:
    with pytest.raises(ValueError):
        validate_safe_external_https_url(bad_url, resolve_dns=False)


def test_external_provider_mock_success_unsafe_glb_strip_and_fallback(
    caplog: pytest.LogCaptureFixture,
) -> None:
    secret_key = "ext-secret-token-never-log"
    ext_url = "https://recon.example.com/api/v1/reconstruct"
    base = _base_measurements()
    front = _make_person_silhouette()
    side = _make_person_silhouette()
    back = _make_back_view()
    valid_profile = reconstruct_avatar(base, configured_mode="mock")
    captured_headers: list[str | None] = []
    captured_views: list[list[str]] = []

    def _ok_handler(request: httpx.Request) -> httpx.Response:
        captured_headers.append(request.headers.get("authorization"))
        body = json.loads(request.content.decode("utf-8"))
        captured_views.append(sorted(body["views"].keys()))
        return httpx.Response(
            200,
            json={
                "profile": valid_profile.model_dump(mode="json", by_alias=True),
                "customAvatarGlbUrl": "https://cdn.example.com/avatars/user-avatar.glb",
            },
        )

    settings = Settings(
        INFERENCE_MODE="mock",
        RECONSTRUCTION_PROVIDER="external_http",
        EXTERNAL_RECON_API_URL=ext_url,
        EXTERNAL_RECON_API_KEY=secret_key,
    )
    assert is_external_provider_configured(settings) is True

    with httpx.Client(transport=httpx.MockTransport(_ok_handler)) as http_client:
        provider = ExternalHttpReconstructionProvider(settings, http_client=http_client)
        out = provider.reconstruct(
            base,
            front_bytes=front,
            side_bytes=side,
            back_bytes=back,
            configured_mode="mock",
        )
    assert out.provider_id == "external_http"
    assert out.custom_avatar_glb_url == "https://cdn.example.com/avatars/user-avatar.glb"
    assert out.multi_view_analysis is not None
    assert out.multi_view_analysis.views_provided == ["front", "side", "back"]
    assert captured_headers == [f"Bearer {secret_key}"]
    assert captured_views == [["back", "front", "side"]]

    # 위험한 customAvatarGlbUrl 반환 시 즉시 제거됨
    def _unsafe_glb_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "profile": valid_profile.model_dump(mode="json", by_alias=True),
                "customAvatarGlbUrl": "javascript:alert(1)",
            },
        )

    with (
        caplog.at_level(logging.WARNING),
        httpx.Client(transport=httpx.MockTransport(_unsafe_glb_handler)) as http_client,
    ):
        provider = ExternalHttpReconstructionProvider(settings, http_client=http_client)
        out_unsafe = provider.reconstruct(base, front_bytes=front, configured_mode="mock")
    assert out_unsafe.custom_avatar_glb_url is None
    assert secret_key not in caplog.text

    # 외부 장애(500) 시 local_smplx로 안전 폴백
    def _error_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": "upstream failure"})

    caplog.clear()
    with (
        caplog.at_level(logging.WARNING),
        httpx.Client(transport=httpx.MockTransport(_error_handler)) as http_client,
    ):
        provider = ExternalHttpReconstructionProvider(settings, http_client=http_client)
        out_fallback = provider.reconstruct(base, front_bytes=front, configured_mode="mock")
    assert out_fallback.provider_id == "local_smplx"
    assert out_fallback.custom_avatar_glb_url is None
    assert secret_key not in caplog.text
    assert ext_url not in caplog.text

    # 미설정 또는 사설 IP URL이면 resolve_provider가 local_smplx 반환
    private_settings = Settings(
        INFERENCE_MODE="mock",
        EXTERNAL_RECON_API_URL="https://127.0.0.1/internal",
    )
    assert is_external_provider_configured(private_settings) is False
    assert isinstance(resolve_provider("external_http", private_settings), LocalSmplxProvider)


def test_list_providers_endpoint_hides_secrets_and_external_url() -> None:
    secret_key = "never-leak-this-api-key"
    secret_url = "https://private-gpu.example.com/v2/secret-path"
    settings = Settings(
        INFERENCE_MODE="mock",
        EXTERNAL_RECON_API_URL=secret_url,
        EXTERNAL_RECON_API_KEY=secret_key,
    )
    infos = list_provider_infos(settings)
    assert [p.id for p in infos] == ["local_smplx", "external_http"]
    assert infos[0].configured is True
    assert infos[1].configured is True

    app = create_app(settings)
    with TestClient(app) as tc:
        res = tc.get("/api/v1/avatars/providers")
        assert res.status_code == 200
        assert res.headers.get("Cache-Control") == "no-store"
        raw = res.text
        assert secret_key not in raw
        assert secret_url not in raw
        assert "private-gpu.example.com" not in raw
        data = res.json()
        assert len(data) == 2
        assert {p["id"] for p in data} == {"local_smplx", "external_http"}
        ext_entry = next(p for p in data if p["id"] == "external_http")
        assert ext_entry["configured"] is True
        assert ext_entry["supportsMultiView"] is True
        assert ext_entry["supportsCustomGlb"] is True


def test_reconstruct_multiview_upload_storage_and_schema(
    client: TestClient,
    avatar_schema: dict[str, Any],
) -> None:
    front = _make_person_silhouette()
    side = _make_person_silhouette(width_scale=1.15)
    back = _make_back_view()
    measurements = {
        "height": 170.0,
        "chest": 90.0,
        "waist": 70.0,
        "hip": 96.0,
        "shoulderWidth": 41.0,
    }

    post_res = client.post(
        "/api/v1/avatars/reconstruct",
        data={
            "measurementsCm": json.dumps(measurements),
            "provider": "local_smplx",
        },
        files={
            "front_file": ("front.png", front, "image/png"),
            "sideFile": ("side.png", side, "image/png"),
            "back_file": ("back.png", back, "image/png"),
        },
    )
    assert post_res.status_code == 202
    job_id = post_res.json()["jobId"]

    poll_res = client.get(f"/api/v1/avatars/jobs/{job_id}")
    assert poll_res.status_code == 200
    body = poll_res.json()
    assert body["status"] == "completed"
    assert body["providerId"] == "local_smplx"
    assert body["customAvatarGlbUrl"] is None
    assert body["multiViewAnalysis"] is not None
    assert body["multiViewAnalysis"]["viewsProvided"] == ["front", "side", "back"]
    assert body["multiViewAnalysis"]["estimatedHairColorHex"] is not None

    # Private Storage에 front_/side_/back_ 경로 저장 검증
    stored_keys = set(client.app.state.supabase_client._memory_storage.keys())
    assert any(k.endswith(f"/front_{job_id}.png") for k in stored_keys)
    assert any(k.endswith(f"/side_{job_id}.png") for k in stored_keys)
    assert any(k.endswith(f"/back_{job_id}.png") for k in stored_keys)

    # AvatarProfile 계약 무결성 검증
    AvatarProfile.model_validate(body["result"])
    Draft202012Validator(avatar_schema, format_checker=FormatChecker()).validate(body["result"])


def test_reconstruct_multiview_validation_errors(client: TestClient) -> None:
    measurements = json.dumps(
        {
            "height": 168.0,
            "chest": 88.0,
            "waist": 68.0,
            "hip": 94.0,
            "shoulderWidth": 40.0,
        }
    )

    # 지원하지 않는 MIME
    bad_mime = client.post(
        "/api/v1/avatars/reconstruct",
        data={"measurementsCm": measurements},
        files={"side_file": ("side.gif", b"GIF89a", "image/gif")},
    )
    assert bad_mime.status_code == 415

    # 개별 파일 크기 초과
    oversized = b"x" * (client.app.state.settings.max_upload_size_bytes + 1)
    bad_size = client.post(
        "/api/v1/avatars/reconstruct",
        data={"measurementsCm": measurements},
        files={"back_file": ("back.png", oversized, "image/png")},
    )
    assert bad_size.status_code == 413

    # 총합 크기 초과 (4파일 x 0.8 * max = 3.2 * max > 3 * max)
    chunk_size = int(client.app.state.settings.max_upload_size_bytes * 0.8)
    chunk = b"x" * chunk_size
    bad_total = client.post(
        "/api/v1/avatars/reconstruct",
        data={"measurementsCm": measurements},
        files={
            "file": ("legacy.png", chunk, "image/png"),
            "front_file": ("front.png", chunk, "image/png"),
            "side_file": ("side.png", chunk, "image/png"),
            "back_file": ("back.png", chunk, "image/png"),
        },
    )
    assert bad_total.status_code == 413

    # 지원하지 않는 provider
    bad_provider = client.post(
        "/api/v1/avatars/reconstruct",
        data={"measurementsCm": measurements, "provider": "unknown_engine"},
    )
    assert bad_provider.status_code == 422
