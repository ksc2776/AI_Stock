"""아바타 3D 복원 비동기 Job 라우터."""

from __future__ import annotations

import json
import re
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
)
from app.services.job_queue import JobQueue
from app.services.smplx_pipeline import get_inference_runtime_info
from app.services.supabase_client import SupabaseClient, validate_storage_owner_prefix

router = APIRouter(prefix="/avatars", tags=["avatars"])

_ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
_HEX_RE = re.compile(HEX_COLOR_PATTERN)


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


async def _parse_multipart_request(
    request: Request,
    settings: Settings,
) -> tuple[BodyMeasurementsCm, bytes | None, str | None, str | None, UUID | None, str | None]:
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

    upload = form.get("file") or form.get("image")
    image_bytes: bytes | None = None
    image_content_type: str | None = None
    if isinstance(upload, UploadFile):
        content_type = (upload.content_type or "").split(";", 1)[0].strip().lower()
        if content_type not in _ALLOWED_IMAGE_TYPES:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail="지원하지 않는 이미지 형식입니다. (jpeg, png, webp 허용)",
            )
        image_bytes = await upload.read(settings.max_upload_size_bytes + 1)
        if len(image_bytes) > settings.max_upload_size_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail="업로드 이미지가 최대 허용 크기를 초과했습니다.",
            )
        if not image_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="빈 이미지 파일은 업로드할 수 없습니다.",
            )
        image_content_type = content_type

    return (
        measurements,
        image_bytes,
        image_content_type,
        skin_tone_override,
        user_id,
        source_image_path,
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
    """사진(선택) 및 신체 치수로 비동기 3D 아바타 복원 Job을 생성한다."""
    content_type = (request.headers.get("content-type") or "").lower()

    image_bytes: bytes | None = None
    image_content_type: str | None = None
    skin_tone_override: str | None = None
    user_id: UUID | None = None
    source_image_path: str | None = None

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
    elif (
        "multipart/form-data" in content_type
        or "application/x-www-form-urlencoded" in content_type
    ):
        (
            measurements,
            image_bytes,
            image_content_type,
            skin_tone_override,
            user_id,
            source_image_path,
        ) = await _parse_multipart_request(request, settings)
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

    token_kwargs = {"access_token": auth.access_token} if auth.access_token is not None else {}
    job = await job_queue.create_job(
        measurements,
        user_id=effective_user_id,
        source_image_path=source_image_path,
        **token_kwargs,
    )
    background_tasks.add_task(
        job_queue.process_job,
        job.job_id,
        measurements,
        image_bytes=image_bytes,
        image_content_type=image_content_type,
        skin_tone_override=skin_tone_override,
        source_image_path=source_image_path,
        user_id=effective_user_id,
        **token_kwargs,
    )
    return job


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
