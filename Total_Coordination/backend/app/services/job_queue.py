"""비동기 아바타 복원 Job 상태 관리 큐 (queued -> processing -> completed | failed)."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from uuid import UUID, uuid4

from app.config import Settings
from app.schemas.avatar import AvatarJobResponse, BodyMeasurementsCm
from app.services.reconstruction_providers import resolve_provider
from app.services.smplx_pipeline import detect_inference_mode, reconstruct_avatar
from app.services.supabase_client import SupabaseClient

_ALLOWED_EXTENSIONS = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}


def _token_kwargs(access_token: str | None) -> dict[str, str]:
    """테스트 스파이 호환을 위해 access_token이 None이 아닐 때만 키워드 인자를 구성한다."""
    return {"access_token": access_token} if access_token is not None else {}


class JobQueue:
    """FastAPI BackgroundTasks와 연동되는 비동기 복원 Job 매니저."""

    def __init__(self, settings: Settings, supabase: SupabaseClient) -> None:
        self.settings = settings
        self.supabase = supabase
        self._inference_semaphore = asyncio.Semaphore(settings.max_concurrent_inferences)

    async def create_job(
        self,
        measurements: BodyMeasurementsCm,
        *,
        user_id: UUID | None = None,
        source_image_path: str | None = None,
        provider_id: str | None = None,
        access_token: str | None = None,
    ) -> AvatarJobResponse:
        now = datetime.now(UTC)
        job_id = uuid4()
        mode = detect_inference_mode(
            configured_mode=self.settings.inference_mode,
            model_dir=self.settings.smplx_model_dir,
        )
        effective_provider = resolve_provider(
            provider_id,
            self.settings,
            reconstruct_fn=reconstruct_avatar,
        )
        job = AvatarJobResponse(
            jobId=job_id,
            status="queued",
            progress=0,
            inferenceMode=mode,
            providerId=effective_provider.provider_id,
            result=None,
            errorMessage=None,
            createdAt=now,
            updatedAt=now,
        )
        await self.supabase.upsert_avatar_job(
            job,
            user_id=user_id,
            source_image_path=source_image_path,
            measurements_json=measurements.model_dump(mode="json", by_alias=True),
            **_token_kwargs(access_token),
        )
        return job

    async def get_job(
        self,
        job_id: UUID,
        *,
        user_id: UUID | None = None,
        access_token: str | None = None,
    ) -> AvatarJobResponse | None:
        return await self.supabase.get_avatar_job(
            job_id,
            user_id=user_id,
            **_token_kwargs(access_token),
        )

    async def process_job(
        self,
        job_id: UUID,
        measurements: BodyMeasurementsCm,
        *,
        image_bytes: bytes | None = None,
        image_content_type: str | None = None,
        front_bytes: bytes | None = None,
        front_content_type: str | None = None,
        side_bytes: bytes | None = None,
        side_content_type: str | None = None,
        back_bytes: bytes | None = None,
        back_content_type: str | None = None,
        provider_id: str | None = None,
        skin_tone_override: str | None = None,
        source_image_path: str | None = None,
        user_id: UUID | None = None,
        access_token: str | None = None,
    ) -> AvatarJobResponse:
        """백그라운드에서 복원 파이프라인을 실행하고 Job 상태를 전이시킨다."""
        token_kw = _token_kwargs(access_token)
        current = await self.supabase.get_avatar_job(
            job_id,
            user_id=user_id,
            **token_kw,
        )
        created_at = current.created_at if current and current.created_at else datetime.now(UTC)
        stored_path = source_image_path
        measurements_json = measurements.model_dump(mode="json", by_alias=True)
        provider = resolve_provider(
            provider_id or (current.provider_id if current else None),
            self.settings,
            reconstruct_fn=reconstruct_avatar,
        )

        processing_job = AvatarJobResponse(
            jobId=job_id,
            status="processing",
            progress=25,
            inferenceMode=current.inference_mode if current else None,
            providerId=provider.provider_id,
            result=None,
            errorMessage=None,
            createdAt=created_at,
            updatedAt=datetime.now(UTC),
        )
        await self.supabase.upsert_avatar_job(
            processing_job,
            user_id=user_id,
            source_image_path=stored_path,
            measurements_json=measurements_json,
            **token_kw,
        )

        try:
            owner_prefix = str(user_id) if user_id is not None else "guest"
            resolved_front_bytes = front_bytes
            resolved_side_bytes = side_bytes
            resolved_back_bytes = back_bytes
            resolved_front_type = front_content_type
            resolved_side_type = side_content_type
            resolved_back_type = back_content_type
            has_multiview = any((resolved_front_bytes, resolved_side_bytes, resolved_back_bytes))
            if has_multiview and resolved_front_bytes is None and image_bytes is not None:
                resolved_front_bytes = image_bytes
                resolved_front_type = image_content_type

            if has_multiview:
                primary_uploaded_path: str | None = None
                for angle, data, ctype in (
                    ("front", resolved_front_bytes, resolved_front_type or "image/jpeg"),
                    ("side", resolved_side_bytes, resolved_side_type or "image/jpeg"),
                    ("back", resolved_back_bytes, resolved_back_type or "image/jpeg"),
                ):
                    if not data:
                        continue
                    ext = _ALLOWED_EXTENSIONS.get(ctype, ".jpg")
                    target_path = f"{owner_prefix}/{angle}_{job_id}{ext}"
                    uploaded_path = await self.supabase.upload_private_image(
                        target_path,
                        data,
                        content_type=ctype,
                        **token_kw,
                    )
                    await self.supabase.create_signed_url(
                        uploaded_path,
                        expires_in=self.settings.signed_url_expires_in,
                        **token_kw,
                    )
                    if primary_uploaded_path is None:
                        primary_uploaded_path = uploaded_path
                if primary_uploaded_path is not None:
                    stored_path = primary_uploaded_path
            elif image_bytes:
                ext = _ALLOWED_EXTENSIONS.get(image_content_type or "image/jpeg", ".jpg")
                target_path = f"{owner_prefix}/{job_id}{ext}"
                stored_path = await self.supabase.upload_private_image(
                    target_path,
                    image_bytes,
                    content_type=image_content_type or "image/jpeg",
                    **token_kw,
                )
                # 업로드 직후 만료형(<= 900초) Signed URL 발급 가능성을 검증한다.
                await self.supabase.create_signed_url(
                    stored_path,
                    expires_in=self.settings.signed_url_expires_in,
                    **token_kw,
                )
                resolved_front_bytes = image_bytes
                resolved_front_type = image_content_type
            elif stored_path:
                downloaded = await self.supabase.download_private_image(
                    stored_path,
                    user_id=user_id,
                    max_bytes=self.settings.max_upload_size_bytes,
                    **token_kw,
                )
                resolved_front_bytes = downloaded
                resolved_front_type = image_content_type

            async with self._inference_semaphore:
                output = await asyncio.to_thread(
                    provider.reconstruct,
                    measurements,
                    front_bytes=resolved_front_bytes,
                    side_bytes=resolved_side_bytes,
                    back_bytes=resolved_back_bytes,
                    front_content_type=resolved_front_type,
                    side_content_type=resolved_side_type,
                    back_content_type=resolved_back_type,
                    skin_tone_override=skin_tone_override,
                    configured_mode=self.settings.inference_mode,
                    model_dir=self.settings.smplx_model_dir,
                )

            completed_job = AvatarJobResponse(
                jobId=job_id,
                status="completed",
                progress=100,
                inferenceMode=output.profile.inference_mode,
                providerId=output.provider_id,
                customAvatarGlbUrl=output.custom_avatar_glb_url,
                multiViewAnalysis=output.multi_view_analysis,
                result=output.profile,
                errorMessage=None,
                createdAt=created_at,
                updatedAt=datetime.now(UTC),
            )
            await self.supabase.upsert_avatar_job(
                completed_job,
                user_id=user_id,
                source_image_path=stored_path,
                measurements_json=measurements_json,
                **token_kw,
            )
            return completed_job
        except Exception as exc:
            failed_job = AvatarJobResponse(
                jobId=job_id,
                status="failed",
                progress=100,
                inferenceMode=current.inference_mode if current else None,
                providerId=provider.provider_id,
                result=None,
                errorMessage=f"아바타 복원 실패: {type(exc).__name__}",
                createdAt=created_at,
                updatedAt=datetime.now(UTC),
            )
            await self.supabase.upsert_avatar_job(
                failed_job,
                user_id=user_id,
                source_image_path=stored_path,
                measurements_json=measurements_json,
                **token_kw,
            )
            return failed_job
