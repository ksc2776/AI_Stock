"""Pluggable 3D 아바타 복원 프로바이더 어댑터 및 SSRF/URL 보안 검증."""

from __future__ import annotations

import base64
import ipaddress
import logging
import re
import socket
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol
from urllib.parse import urlsplit

import httpx
from pydantic import ValidationError

from app.config import Settings
from app.schemas.avatar import (
    AvatarProfile,
    BodyMeasurementsCm,
    MultiViewAnalysisSummary,
    ReconstructionProviderId,
    ReconstructionProviderInfo,
)
from app.services.smplx_pipeline import analyze_multiview_photos, reconstruct_avatar

logger = logging.getLogger(__name__)

_LOCAL_HOSTNAMES = {"localhost", "ip6-localhost", "ip6-loopback"}
_BLOCKED_SUFFIXES = (".localhost", ".local", ".internal")
_NUMERIC_HOST_RE = re.compile(r"^(?:0x[0-9a-f]+|\d+)$", re.IGNORECASE)

ReconstructCallable = Callable[..., AvatarProfile]


def _is_unsafe_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """사설/루프백/링크로컬/예약/멀티캐스트/미지정 IP 여부를 판정한다."""
    if (
        isinstance(ip_obj, ipaddress.IPv6Address)
        and ip_obj.ipv4_mapped is not None
        and _is_unsafe_ip(ip_obj.ipv4_mapped)
    ):
        return True
    return (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def validate_safe_external_https_url(url: str, *, resolve_dns: bool = False) -> str:
    """외부 API 및 customAvatarGlbUrl에 대해 HTTPS 스킴 및 SSRF 안전성을 강제 검증한다."""
    if not isinstance(url, str):
        raise ValueError("URL은 문자열이어야 합니다.")
    cleaned = url.strip()
    if not cleaned or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in cleaned):
        raise ValueError("비어 있거나 제어 문자가 포함된 URL은 허용되지 않습니다.")

    parsed = urlsplit(cleaned)
    if parsed.scheme.lower() != "https":
        raise ValueError("외부 URL은 반드시 https:// 스킴이어야 합니다.")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("인증 정보가 포함된 URL은 허용되지 않습니다.")

    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        raise ValueError("유효한 호스트명이 필요합니다.")
    if hostname in _LOCAL_HOSTNAMES or hostname.endswith(_BLOCKED_SUFFIXES):
        raise ValueError("localhost 또는 내부 도메인은 허용되지 않습니다.")
    if _NUMERIC_HOST_RE.match(hostname):
        raise ValueError("숫자/16진수 인코딩 IP 호스트명은 허용되지 않습니다.")

    # IP 리터럴 직접 차단
    try:
        ip_obj = ipaddress.ip_address(hostname)
    except ValueError:
        ip_obj = None
    if ip_obj is not None:
        if _is_unsafe_ip(ip_obj):
            raise ValueError("사설/루프백/링크로컬 IP 주소는 허용되지 않습니다.")
        return cleaned

    if resolve_dns:
        port = parsed.port or 443
        try:
            addr_infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
        except socket.gaierror as exc:
            raise ValueError("외부 호스트명 DNS 해석에 실패했습니다.") from exc
        if not addr_infos:
            raise ValueError("외부 호스트명에 대한 IP 레코드가 없습니다.")
        for info in addr_infos:
            sockaddr = info[4]
            if not sockaddr:
                continue
            resolved_ip = ipaddress.ip_address(sockaddr[0])
            if _is_unsafe_ip(resolved_ip):
                raise ValueError("외부 호스트명이 허용되지 않는 내부 IP로 해석되었습니다.")

    return cleaned


@dataclass(frozen=True)
class ProviderReconstructionOutput:
    """프로바이더 3D 복원 통합 결과."""

    provider_id: ReconstructionProviderId
    profile: AvatarProfile
    multi_view_analysis: MultiViewAnalysisSummary | None = None
    custom_avatar_glb_url: str | None = None


class ReconstructionProvider(Protocol):
    """Pluggable 3D 복원 프로바이더 인터페이스."""

    provider_id: ReconstructionProviderId

    def reconstruct(
        self,
        measurements: BodyMeasurementsCm,
        *,
        front_bytes: bytes | None = None,
        side_bytes: bytes | None = None,
        back_bytes: bytes | None = None,
        front_content_type: str | None = None,
        side_content_type: str | None = None,
        back_content_type: str | None = None,
        skin_tone_override: str | None = None,
        configured_mode: str = "auto",
        model_dir: str | None = None,
    ) -> ProviderReconstructionOutput: ...


class LocalSmplxProvider:
    """로컬 SMPL-X 파이프라인 + 3면 사진 NumPy/Pillow 분석 프로바이더."""

    provider_id: ReconstructionProviderId = "local_smplx"

    def __init__(self, *, reconstruct_fn: ReconstructCallable | None = None) -> None:
        self._reconstruct_fn: ReconstructCallable = reconstruct_fn or reconstruct_avatar

    def reconstruct(
        self,
        measurements: BodyMeasurementsCm,
        *,
        front_bytes: bytes | None = None,
        side_bytes: bytes | None = None,
        back_bytes: bytes | None = None,
        front_content_type: str | None = None,
        side_content_type: str | None = None,
        back_content_type: str | None = None,
        skin_tone_override: str | None = None,
        configured_mode: str = "auto",
        model_dir: str | None = None,
    ) -> ProviderReconstructionOutput:
        has_any_view = any((front_bytes, side_bytes, back_bytes))
        analysis: MultiViewAnalysisSummary | None = None
        if has_any_view:
            analysis = analyze_multiview_photos(
                front_bytes=front_bytes,
                side_bytes=side_bytes,
                back_bytes=back_bytes,
                fallback_measurements=measurements,
            )

        primary_image = front_bytes or side_bytes or back_bytes
        effective_skin_tone = skin_tone_override
        if effective_skin_tone is None and analysis is not None and analysis.views_provided:
            effective_skin_tone = analysis.estimated_skin_tone_hex

        profile = self._reconstruct_fn(
            measurements,
            image_bytes=primary_image,
            skin_tone_override=effective_skin_tone,
            configured_mode=configured_mode,
            model_dir=model_dir,
        )
        return ProviderReconstructionOutput(
            provider_id=self.provider_id,
            profile=profile,
            multi_view_analysis=analysis,
            custom_avatar_glb_url=None,
        )


class ExternalHttpReconstructionProvider:
    """외부 HTTPS GPU/AI 3D 복원 API 어댑터 (오류·미설정 시 LocalSmplxProvider 폴백)."""

    provider_id: ReconstructionProviderId = "external_http"

    def __init__(
        self,
        settings: Settings,
        *,
        fallback_provider: LocalSmplxProvider | None = None,
        http_client: httpx.Client | None = None,
    ) -> None:
        self.settings = settings
        self.fallback_provider = fallback_provider or LocalSmplxProvider()
        self._http_client = http_client

    def _fallback(
        self,
        measurements: BodyMeasurementsCm,
        *,
        front_bytes: bytes | None,
        side_bytes: bytes | None,
        back_bytes: bytes | None,
        front_content_type: str | None,
        side_content_type: str | None,
        back_content_type: str | None,
        skin_tone_override: str | None,
        configured_mode: str,
        model_dir: str | None,
    ) -> ProviderReconstructionOutput:
        return self.fallback_provider.reconstruct(
            measurements,
            front_bytes=front_bytes,
            side_bytes=side_bytes,
            back_bytes=back_bytes,
            front_content_type=front_content_type,
            side_content_type=side_content_type,
            back_content_type=back_content_type,
            skin_tone_override=skin_tone_override,
            configured_mode=configured_mode,
            model_dir=model_dir,
        )

    def reconstruct(
        self,
        measurements: BodyMeasurementsCm,
        *,
        front_bytes: bytes | None = None,
        side_bytes: bytes | None = None,
        back_bytes: bytes | None = None,
        front_content_type: str | None = None,
        side_content_type: str | None = None,
        back_content_type: str | None = None,
        skin_tone_override: str | None = None,
        configured_mode: str = "auto",
        model_dir: str | None = None,
    ) -> ProviderReconstructionOutput:
        raw_url = self.settings.external_recon_api_url
        if not raw_url:
            logger.info("외부 3D 복원 프로바이더 미설정 — local_smplx로 폴백합니다.")
            return self._fallback(
                measurements,
                front_bytes=front_bytes,
                side_bytes=side_bytes,
                back_bytes=back_bytes,
                front_content_type=front_content_type,
                side_content_type=side_content_type,
                back_content_type=back_content_type,
                skin_tone_override=skin_tone_override,
                configured_mode=configured_mode,
                model_dir=model_dir,
            )

        try:
            endpoint_url = validate_safe_external_https_url(
                raw_url,
                resolve_dns=(self._http_client is None),
            )
        except ValueError:
            logger.warning("외부 3D 복원 API URL 보안 검증 실패 — local_smplx로 폴백합니다.")
            return self._fallback(
                measurements,
                front_bytes=front_bytes,
                side_bytes=side_bytes,
                back_bytes=back_bytes,
                front_content_type=front_content_type,
                side_content_type=side_content_type,
                back_content_type=back_content_type,
                skin_tone_override=skin_tone_override,
                configured_mode=configured_mode,
                model_dir=model_dir,
            )

        views_payload: dict[str, dict[str, str]] = {}
        for angle, data, ctype in (
            ("front", front_bytes, front_content_type or "image/jpeg"),
            ("side", side_bytes, side_content_type or "image/jpeg"),
            ("back", back_bytes, back_content_type or "image/jpeg"),
        ):
            if data:
                views_payload[angle] = {
                    "contentType": ctype,
                    "dataBase64": base64.b64encode(data).decode("ascii"),
                }

        payload: dict[str, Any] = {
            "measurementsCm": measurements.model_dump(mode="json", by_alias=True),
            "skinToneHex": skin_tone_override,
            "views": views_payload,
        }
        headers: dict[str, str] = {"Content-Type": "application/json"}
        if self.settings.external_recon_api_key:
            headers["Authorization"] = f"Bearer {self.settings.external_recon_api_key}"

        try:
            if self._http_client is not None:
                response = self._http_client.post(
                    endpoint_url,
                    json=payload,
                    headers=headers,
                    follow_redirects=False,
                    timeout=self.settings.external_recon_timeout_seconds,
                )
            else:
                with httpx.Client(
                    timeout=self.settings.external_recon_timeout_seconds,
                    follow_redirects=False,
                ) as client:
                    response = client.post(endpoint_url, json=payload, headers=headers)
            response.raise_for_status()
            body = response.json()
            if not isinstance(body, dict):
                raise ValueError("외부 프로바이더 응답이 JSON 객체가 아닙니다.")
        except (httpx.HTTPError, ValueError, OSError) as exc:
            logger.warning(
                "외부 3D 복원 API 호출 실패(%s) — local_smplx로 폴백합니다.",
                type(exc).__name__,
            )
            return self._fallback(
                measurements,
                front_bytes=front_bytes,
                side_bytes=side_bytes,
                back_bytes=back_bytes,
                front_content_type=front_content_type,
                side_content_type=side_content_type,
                back_content_type=back_content_type,
                skin_tone_override=skin_tone_override,
                configured_mode=configured_mode,
                model_dir=model_dir,
            )

        raw_glb_url = body.get("customAvatarGlbUrl")
        if raw_glb_url is None:
            raw_glb_url = body.get("custom_avatar_glb_url")
        safe_glb_url: str | None = None
        if isinstance(raw_glb_url, str) and raw_glb_url.strip():
            try:
                safe_glb_url = validate_safe_external_https_url(
                    raw_glb_url,
                    resolve_dns=False,
                )
            except ValueError:
                logger.warning("외부 프로바이더가 반환한 customAvatarGlbUrl 보안 검증 거부.")
                safe_glb_url = None

        raw_profile = body.get("profile") or body.get("result")
        profile: AvatarProfile | None = None
        if raw_profile is not None:
            try:
                profile = AvatarProfile.model_validate(raw_profile)
            except ValidationError:
                logger.warning(
                    "외부 프로바이더 반환 profile 스키마 검증 실패 — 로컬 프로파일 사용."
                )
                profile = None

        raw_analysis = body.get("multiViewAnalysis") or body.get("multi_view_analysis")
        analysis: MultiViewAnalysisSummary | None = None
        if raw_analysis is not None:
            try:
                analysis = MultiViewAnalysisSummary.model_validate(raw_analysis)
            except ValidationError:
                analysis = None

        local_output = self._fallback(
            measurements,
            front_bytes=front_bytes,
            side_bytes=side_bytes,
            back_bytes=back_bytes,
            front_content_type=front_content_type,
            side_content_type=side_content_type,
            back_content_type=back_content_type,
            skin_tone_override=skin_tone_override,
            configured_mode=configured_mode,
            model_dir=model_dir,
        )

        # 외부 응답에 유효한 customAvatarGlbUrl 또는 유효한 profile이 하나도 없으면 완전 폴백
        if profile is None and safe_glb_url is None:
            return local_output

        return ProviderReconstructionOutput(
            provider_id=self.provider_id,
            profile=profile or local_output.profile,
            multi_view_analysis=analysis or local_output.multi_view_analysis,
            custom_avatar_glb_url=safe_glb_url,
        )


def is_external_provider_configured(settings: Settings) -> bool:
    """외부 HTTP 3D 복원 프로바이더가 유효한 HTTPS URL로 구성됐는지 반환한다."""
    if not settings.external_recon_api_url:
        return False
    try:
        validate_safe_external_https_url(settings.external_recon_api_url, resolve_dns=False)
        return True
    except ValueError:
        return False


def list_provider_infos(settings: Settings) -> list[ReconstructionProviderInfo]:
    """클라이언트에 안전하게 노출 가능한 프로바이더 목록 (시크릿/외부 URL 원문 제외)."""
    return [
        ReconstructionProviderInfo(
            id="local_smplx",
            name="Local SMPL-X Pipeline",
            kind="local",
            configured=True,
            supportsMultiView=True,
            supportsCustomGlb=False,
            description="로컬 SMPL-X 형상 최적화 및 3면 사진 실루엣 분석 (기본/폴백 엔진)",
        ),
        ReconstructionProviderInfo(
            id="external_http",
            name="External GPU Reconstruction API",
            kind="external_http",
            configured=is_external_provider_configured(settings),
            supportsMultiView=True,
            supportsCustomGlb=True,
            description="외부 HTTPS 3D 복원 API 어댑터 (미설정·오류 시 로컬 SMPL-X로 자동 폴백)",
        ),
    ]


def resolve_provider(
    requested_id: str | None,
    settings: Settings,
    *,
    reconstruct_fn: ReconstructCallable | None = None,
    http_client: httpx.Client | None = None,
) -> ReconstructionProvider:
    """요청 ID 및 환경 설정에 따라 실행 가능한 3D 복원 프로바이더를 선택한다."""
    normalized = (requested_id or settings.reconstruction_provider or "local_smplx").strip().lower()
    local_provider = LocalSmplxProvider(reconstruct_fn=reconstruct_fn)
    if normalized == "external_http" and is_external_provider_configured(settings):
        return ExternalHttpReconstructionProvider(
            settings,
            fallback_provider=local_provider,
            http_client=http_client,
        )
    return local_provider
