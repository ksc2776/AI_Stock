"""아바타 3D 복원 비동기 Job 라우터."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from uuid import UUID

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Request,
    status,
)
from pydantic import ValidationError
from starlette.datastructures import UploadFile

from app.config import Settings
from app.deps import (
    AuthContext,
    get_app_settings,
    get_job_queue,
    get_supabase_client,
    require_auth_context_when_supabase_configured,
    resolve_effective_user_id,
)
from app.schemas.avatar import (
    HEX_COLOR_PATTERN,
    AvatarJobResponse,
    AvatarReconstructRequest,
    BodyMeasurementsCm,
    InferenceRuntimeResponse,
    ReconstructionProviderInfo,
)
from app.services.job_queue import JobQueue
from app.services.reconstruction_providers import list_provider_infos
from app.services.smplx_pipeline import get_inference_runtime_info
from app.services.supabase_client import SupabaseClient, validate_storage_owner_prefix

router = APIRouter(prefix="/avatars", tags=["avatars"])

_ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
_ALLOWED_PROVIDER_IDS = {"local_smplx", "external_http"}
_HEX_RE = re.compile(HEX_COLOR_PATTERN)


@dataclass(frozen=True)
class _ParsedMultipartPayload:
    measurements: BodyMeasurementsCm
    image_bytes: bytes | None = None
    image_content_type: str | None = None
    front_bytes: bytes | None = None
    front_content_type: str | None = None
    side_bytes: bytes | None = None
    side_content_type: str | None = None
    back_bytes: bytes | None = None
    back_content_type: str | None = None
    skin_tone_override: str | None = None
    user_id: UUID | None = None
    source_image_path: str | None = None
    provider_id: str | None = None


def _validation_error_detail(exc: ValidationError) -> list[dict[str, object]]:
    return [
        {
            "loc": list(err.get("loc", ())),
            "msg": err.get("msg", "Invalid value"),
            "type": err.get("type", "value_error"),
        }
        for err in exc.errors()
    ]


def _parse_optional_uuid(raw: object, field_name: str) -> UUID | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    try:
        return UUID(text)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"{field_name}는 유효한 UUID여야 합니다.",
        ) from exc


def _parse_optional_hex(raw: object) -> str | None:
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    if not _HEX_RE.match(text):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="skinToneHex는 #RRGGBB 형식이어야 합니다.",
        )
    return text.upper()


def _parse_optional_provider(raw: object) -> str | None:
    if raw is None:
        return None
    text = str(raw).strip().lower()
    if not text:
        return None
    if text not in _ALLOWED_PROVIDER_IDS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="지원하지 않는 3D 복원 프로바이더입니다. (local_smplx, external_http 허용)",
        )
    return text


async def _read_validated_upload(
    upload: UploadFile,
    settings: Settings,
) -> tuple[bytes, str]:
    content_type = (upload.content_type or "").split(";", 1)[0].strip().lower()
    if content_type not in _ALLOWED_IMAGE_TYPES:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="지원하지 않는 이미지 형식입니다. (jpeg, png, webp 허용)",
        )
    data = await upload.read(settings.max_upload_size_bytes + 1)
    if len(data) > settings.max_upload_size_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail="업로드 이미지가 최대 허용 크기를 초과했습니다.",
        )
    if not data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="빈 이미지 파일은 업로드할 수 없습니다.",
        )
    return data, content_type


async def _parse_multipart_request(
    request: Request,
    settings: Settings,
) -> _ParsedMultipartPayload:
    form = await request.form()

    measurements_raw = form.get("measurementsCm") or form.get("measurements_cm")
    if isinstance(measurements_raw, str) and measurements_raw.strip():
        try:
            measurements_data = json.loads(measurements_raw)
        except json.JSONDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="measurementsCm 필드는 올바른 JSON 문자열이어야 합니다.",
            ) from exc
    else:
        measurements_data = {
            "height": form.get("height"),
            "chest": form.get("chest"),
            "waist": form.get("waist"),
            "hip": form.get("hip"),
            "shoulderWidth": form.get("shoulderWidth") or form.get("shoulder_width"),
        }

    try:
        measurements = BodyMeasurementsCm.model_validate(measurements_data)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=_validation_error_detail(exc),
        ) from exc

    skin_tone_override = _parse_optional_hex(form.get("skinToneHex") or form.get("skin_tone_hex"))
    user_id = _parse_optional_uuid(form.get("userId") or form.get("user_id"), "userId")
    provider_id = _parse_optional_provider(form.get("provider"))

    source_image_path_raw = form.get("sourceImagePath") or form.get("source_image_path")
    source_image_path: str | None = None
    if isinstance(source_image_path_raw, str) and source_image_path_raw.strip():
        normalized = source_image_path_raw.strip().replace("\\", "/")
        if normalized.startswith("/") or ".." in normalized.split("/"):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="sourceImagePath에 허용되지 않는 경로 패턴이 포함되어 있습니다.",
            )
        source_image_path = normalized

    total_bytes = 0
    max_total_bytes = settings.max_upload_size_bytes * 3

    async def _consume(field_a: str, field_b: str) -> tuple[bytes | None, str | None]:
        nonlocal total_bytes
        upload = form.get(field_a) or form.get(field_b)
        if not isinstance(upload, UploadFile):
            return None, None
        data, ctype = await _read_validated_upload(upload, settings)
        total_bytes += len(data)
        if total_bytes > max_total_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail="전체 업로드 이미지 크기가 최대 허용 총합을 초과했습니다.",
            )
        return data, ctype

    image_bytes, image_content_type = await _consume("file", "image")
    front_bytes, front_content_type = await _consume("front_file", "frontFile")
    side_bytes, side_content_type = await _consume("side_file", "sideFile")
    back_bytes, back_content_type = await _consume("back_file", "backFile")

    return _ParsedMultipartPayload(
        measurements=measurements,
        image_bytes=image_bytes,
        image_content_type=image_content_type,
        front_bytes=front_bytes,
        front_content_type=front_content_type,
        side_bytes=side_bytes,
        side_content_type=side_content_type,
        back_bytes=back_bytes,
        back_content_type=back_content_type,
        skin_tone_override=skin_tone_override,
        user_id=user_id,
        source_image_path=source_image_path,
        provider_id=provider_id,
    )


@router.post(
    "/reconstruct",
    response_model=AvatarJobResponse,
    response_model_by_alias=True,
    status_code=status.HTTP_202_ACCEPTED,
)
async def reconstruct_avatar_endpoint(
    request: Request,
    background_tasks: BackgroundTasks,
    settings: Settings = Depends(get_app_settings),
    job_queue: JobQueue = Depends(get_job_queue),
    supabase: SupabaseClient = Depends(get_supabase_client),
    auth: AuthContext = Depends(require_auth_context_when_supabase_configured),
) -> AvatarJobResponse:
    """사진(단일 또는 정면/측면/뒷면 3면) 및 신체 치수로 비동기 3D 아바타 복원 Job을 생성한다."""
    content_type = (request.headers.get("content-type") or "").lower()

    image_bytes: bytes | None = None
    image_content_type: str | None = None
    front_bytes: bytes | None = None
    front_content_type: str | None = None
    side_bytes: bytes | None = None
    side_content_type: str | None = None
    back_bytes: bytes | None = None
    back_content_type: str | None = None
    skin_tone_override: str | None = None
    user_id: UUID | None = None
    source_image_path: str | None = None
    provider_id: str | None = None

    if "application/json" in content_type:
        try:
            body = await request.json()
        except json.JSONDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="요청 본문이 올바른 JSON 형식이 아닙니다.",
            ) from exc
        try:
            payload = AvatarReconstructRequest.model_validate(body)
        except ValidationError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=_validation_error_detail(exc),
            ) from exc
        measurements = payload.measurements_cm
        source_image_path = payload.source_image_path
        skin_tone_override = payload.skin_tone_hex
        user_id = payload.user_id
        provider_id = payload.provider
    elif (
        "multipart/form-data" in content_type
        or "application/x-www-form-urlencoded" in content_type
    ):
        parsed = await _parse_multipart_request(request, settings)
        measurements = parsed.measurements
        image_bytes = parsed.image_bytes
        image_content_type = parsed.image_content_type
        front_bytes = parsed.front_bytes
        front_content_type = parsed.front_content_type
        side_bytes = parsed.side_bytes
        side_content_type = parsed.side_content_type
        back_bytes = parsed.back_bytes
        back_content_type = parsed.back_content_type
        skin_tone_override = parsed.skin_tone_override
        user_id = parsed.user_id
        source_image_path = parsed.source_image_path
        provider_id = parsed.provider_id
    else:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="application/json 또는 multipart/form-data 요청만 지원합니다.",
        )

    effective_user_id = resolve_effective_user_id(auth.user_id, user_id, settings, supabase)

    if source_image_path is not None:
        try:
            source_image_path = validate_storage_owner_prefix(
                source_image_path,
                effective_user_id,
            )
        except PermissionError as exc:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=str(exc),
            ) from exc
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=str(exc),
            ) from exc

    create_kwargs: dict[str, object] = {}
    if auth.access_token is not None:
        create_kwargs["access_token"] = auth.access_token
    if provider_id is not None:
        create_kwargs["provider_id"] = provider_id

    job = await job_queue.create_job(
        measurements,
        user_id=effective_user_id,
        source_image_path=source_image_path,
        **create_kwargs,
    )

    process_kwargs: dict[str, object] = {
        "image_bytes": image_bytes,
        "image_content_type": image_content_type,
        "skin_tone_override": skin_tone_override,
        "source_image_path": source_image_path,
        "user_id": effective_user_id,
    }
    if auth.access_token is not None:
        process_kwargs["access_token"] = auth.access_token
    if any((front_bytes, side_bytes, back_bytes)):
        process_kwargs.update(
            {
                "front_bytes": front_bytes,
                "front_content_type": front_content_type,
                "side_bytes": side_bytes,
                "side_content_type": side_content_type,
                "back_bytes": back_bytes,
                "back_content_type": back_content_type,
            }
        )
    if provider_id is not None:
        process_kwargs["provider_id"] = provider_id

    background_tasks.add_task(
        job_queue.process_job,
        job.job_id,
        measurements,
        **process_kwargs,
    )
    return job


@router.get(
    "/providers",
    response_model=list[ReconstructionProviderInfo],
    response_model_by_alias=True,
)
async def list_reconstruction_providers_endpoint(
    settings: Settings = Depends(get_app_settings),
) -> list[ReconstructionProviderInfo]:
    """사용 가능한 3D 복원 프로바이더 목록 및 설정 여부를 반환한다 (시크릿/외부 URL 제외)."""
    return list_provider_infos(settings)


@router.get(
    "/runtime",
    response_model=InferenceRuntimeResponse,
    response_model_by_alias=True,
)
async def get_inference_runtime_endpoint(
    settings: Settings = Depends(get_app_settings),
) -> InferenceRuntimeResponse:
    """PyTorch, CUDA, SMPL-X 가중치 준비 상태 및 추론 모드를 진단한다."""
    info = get_inference_runtime_info(
        configured_mode=settings.inference_mode,
        model_dir=settings.smplx_model_dir,
    )
    return InferenceRuntimeResponse(
        configuredMode=info.configured_mode,
        effectiveMode=info.effective_mode,
        torchInstalled=info.torch_installed,
        cudaAvailable=info.cuda_available,
        cudaDeviceName=info.cuda_device_name,
        modelDirConfigured=info.model_dir_configured,
        weightsReady=info.weights_ready,
        modelFilesFound=info.model_files_found,
        fallbackReason=info.fallback_reason,
    )


@router.get(
    "/jobs/{job_id}",
    response_model=AvatarJobResponse,
    response_model_by_alias=True,
)
async def get_avatar_job_endpoint(
    job_id: UUID,
    job_queue: JobQueue = Depends(get_job_queue),
    auth: AuthContext = Depends(require_auth_context_when_supabase_configured),
) -> AvatarJobResponse:
    """비동기 복원 Job의 진행 상태 및 완료 결과를 조회한다."""
    token_kwargs = {"access_token": auth.access_token} if auth.access_token is not None else {}
    job = await job_queue.get_job(job_id, user_id=auth.user_id, **token_kwargs)
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="요청한 복원 Job을 찾을 수 없습니다.",
        )
    return job
