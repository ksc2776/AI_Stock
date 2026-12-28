"""Supabase PostgREST 및 Private Storage Signed URL 클라이언트 (인메모리 폴백 포함)."""

from __future__ import annotations

import logging
import secrets
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote
from uuid import UUID, uuid4

import httpx

from app.config import MAX_SIGNED_URL_EXPIRES_IN, Settings
from app.schemas.avatar import AvatarJobResponse
from app.schemas.catalog import DEFAULT_CATALOG_ITEMS, CatalogCategory, CatalogItem
from app.schemas.outfit import SavedOutfitCreateRequest, SavedOutfitRecord

logger = logging.getLogger(__name__)


def validate_signed_url_ttl(expires_in: int) -> int:
    """Signed URL 만료 시간이 1초 이상 900초(15분) 이하인지 강제 검증한다."""
    if isinstance(expires_in, bool) or not isinstance(expires_in, int):
        raise ValueError("expiresIn은 정수(초)여야 합니다.")
    if expires_in <= 0 or expires_in > MAX_SIGNED_URL_EXPIRES_IN:
        raise ValueError(
            f"Signed URL 만료 시간은 1~{MAX_SIGNED_URL_EXPIRES_IN}초(15분) 이하여야 합니다. "
            f"(요청값: {expires_in})"
        )
    return expires_in


def sanitize_storage_path(object_path: str) -> str:
    """경로 순회(path traversal) 및 빈 경로를 차단한다."""
    normalized = object_path.strip().replace("\\", "/")
    if not normalized or normalized.startswith("/"):
        raise ValueError("유효하지 않은 스토리지 경로입니다.")
    segments = [seg for seg in normalized.split("/") if seg]
    if not segments or any(seg in {".", ".."} for seg in segments):
        raise ValueError("스토리지 경로에 허용되지 않는 세그먼트가 포함되어 있습니다.")
    return "/".join(segments)


def validate_storage_owner_prefix(object_path: str, user_id: UUID | None) -> str:
    """스토리지 경로가 요청자 소유 prefix(user_id/ 또는 guest/)와 일치하는지 검증한다."""
    safe_path = sanitize_storage_path(object_path)
    expected_prefix = f"{user_id}/" if user_id is not None else "guest/"
    if not safe_path.startswith(expected_prefix):
        raise PermissionError("요청한 스토리지 경로에 접근할 권한이 없습니다.")
    return safe_path


class SupabaseClient:
    """httpx.AsyncClient 기반 Supabase 연동 클라이언트.

    SUPABASE_URL 또는 SUPABASE_SERVICE_ROLE_KEY가 미설정된 로컬/CI 환경에서는
    동일 인터페이스를 제공하는 인메모리 저장소로 안전하게 폴백한다.
    """

    def __init__(
        self,
        settings: Settings,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self.settings = settings
        self._owns_client = http_client is None
        self._client = http_client or httpx.AsyncClient(timeout=15.0)
        self._memory_storage: dict[str, bytes] = {}
        self._memory_jobs: dict[UUID, AvatarJobResponse] = {}
        self._memory_job_owners: dict[UUID, UUID | None] = {}
        self._memory_outfits: dict[UUID, SavedOutfitRecord] = {}

    @property
    def is_configured(self) -> bool:
        return self.settings.supabase_configured

    @property
    def bucket(self) -> str:
        return self.settings.supabase_storage_bucket

    def _base_url(self) -> str:
        assert self.settings.supabase_url is not None
        return self.settings.supabase_url.rstrip("/")

    def _headers(
        self,
        extra: dict[str, str] | None = None,
        *,
        access_token: str | None = None,
        use_service_role: bool = False,
    ) -> dict[str, str]:
        if (
            not use_service_role
            and self.settings.supabase_rls_passthrough
            and access_token
            and access_token.strip()
        ):
            apikey = self.settings.supabase_client_key
            assert apikey is not None
            headers = {
                "apikey": apikey,
                "Authorization": f"Bearer {access_token.strip()}",
            }
        elif self.settings.supabase_service_role_key:
            headers = {
                "apikey": self.settings.supabase_service_role_key,
                "Authorization": f"Bearer {self.settings.supabase_service_role_key}",
            }
        else:
            apikey = self.settings.supabase_client_key
            assert apikey is not None
            headers = {
                "apikey": apikey,
            }
        if extra:
            headers.update(extra)
        return headers

    async def close(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    def reset_memory_store(self) -> None:
        """테스트 격리를 위해 인메모리 폴백 저장소를 비운다."""
        self._memory_storage.clear()
        self._memory_jobs.clear()
        self._memory_job_owners.clear()
        self._memory_outfits.clear()

    async def resolve_user_id_from_token(self, access_token: str) -> UUID | None:
        """Supabase Auth(/auth/v1/user)로 Bearer 토큰을 검증하고 user_id(UUID)를 반환한다."""
        if not self.is_configured or not access_token.strip():
            return None

        url = f"{self._base_url()}/auth/v1/user"
        apikey = self.settings.supabase_client_key
        assert apikey is not None
        try:
            response = await self._client.get(
                url,
                headers=self._headers(
                    {
                        "apikey": apikey,
                        "Authorization": f"Bearer {access_token.strip()}",
                    },
                    use_service_role=True,
                ),
            )
            if response.status_code == 200:
                payload = response.json()
                raw_id = payload.get("id") if isinstance(payload, dict) else None
                if not raw_id:
                    return None
                return UUID(str(raw_id))
            if response.status_code in {401, 403}:
                return None
            logger.warning(
                "Supabase 토큰 검증 비정상 응답: status=%s",
                response.status_code,
            )
            return None
        except (httpx.HTTPError, ValueError, TypeError) as exc:
            logger.warning("Supabase 토큰 검증 중 오류 발생: %s", type(exc).__name__)
            return None

    async def upload_private_image(
        self,
        object_path: str,
        data: bytes,
        content_type: str = "image/jpeg",
        *,
        access_token: str | None = None,
    ) -> str:
        """사용자 이미지를 Private 버킷에 업로드한다."""
        safe_path = sanitize_storage_path(object_path)
        if not data:
            raise ValueError("빈 이미지 데이터는 업로드할 수 없습니다.")

        if not self.is_configured:
            self._memory_storage[safe_path] = data
            return safe_path

        encoded_path = quote(safe_path, safe="/")
        url = f"{self._base_url()}/storage/v1/object/{self.bucket}/{encoded_path}"
        response = await self._client.post(
            url,
            content=data,
            headers=self._headers(
                {
                    "Content-Type": content_type,
                    "x-upsert": "true",
                },
                access_token=access_token,
            ),
        )
        response.raise_for_status()
        return safe_path

    async def download_private_image(
        self,
        object_path: str,
        *,
        user_id: UUID | None = None,
        max_bytes: int | None = None,
        access_token: str | None = None,
    ) -> bytes | None:
        """Private 버킷에서 소유권 검증 후 이미지를 다운로드한다 (미존재 시 None)."""
        safe_path = validate_storage_owner_prefix(object_path, user_id)
        limit = max_bytes if max_bytes is not None else self.settings.max_upload_size_bytes

        if not self.is_configured:
            data = self._memory_storage.get(safe_path)
            if data is None:
                return None
            if len(data) > limit:
                raise ValueError("다운로드 이미지가 최대 허용 크기를 초과했습니다.")
            return data

        encoded_path = quote(safe_path, safe="/")
        url = f"{self._base_url()}/storage/v1/object/{self.bucket}/{encoded_path}"
        async with self._client.stream(
            "GET",
            url,
            headers=self._headers(access_token=access_token),
        ) as response:
            if response.status_code == 404:
                return None
            response.raise_for_status()

            raw_length = response.headers.get("content-length")
            if raw_length is not None:
                try:
                    content_length = int(raw_length)
                except ValueError:
                    content_length = None
                if content_length is not None and content_length > limit:
                    raise ValueError("다운로드 이미지가 최대 허용 크기를 초과했습니다.")

            buf = bytearray()
            async for chunk in response.aiter_bytes():
                buf.extend(chunk)
                if len(buf) > limit:
                    raise ValueError("다운로드 이미지가 최대 허용 크기를 초과했습니다.")
            if not buf:
                return None
            return bytes(buf)

    async def create_signed_url(
        self,
        object_path: str,
        expires_in: int | None = None,
        *,
        access_token: str | None = None,
    ) -> dict[str, Any]:
        """Private 버킷 객체에 대한 만료형 Signed URL을 생성한다 (최대 900초)."""
        safe_path = sanitize_storage_path(object_path)
        ttl = validate_signed_url_ttl(
            self.settings.signed_url_expires_in if expires_in is None else expires_in
        )

        if not self.is_configured:
            ephemeral_token = secrets.token_urlsafe(16)
            return {
                "path": safe_path,
                "expiresIn": ttl,
                "signedUrl": f"memory://{self.bucket}/{safe_path}?token={ephemeral_token}&expiresIn={ttl}",
            }

        encoded_path = quote(safe_path, safe="/")
        url = f"{self._base_url()}/storage/v1/object/sign/{self.bucket}/{encoded_path}"
        response = await self._client.post(
            url,
            json={"expiresIn": ttl},
            headers=self._headers(
                {"Content-Type": "application/json"},
                access_token=access_token,
            ),
        )
        response.raise_for_status()
        payload = response.json()
        raw_signed = payload.get("signedURL") or payload.get("signedUrl") or ""
        full_signed_url = (
            raw_signed
            if raw_signed.startswith("http")
            else f"{self._base_url()}/storage/v1{raw_signed}"
        )
        return {
            "path": safe_path,
            "expiresIn": ttl,
            "signedUrl": full_signed_url,
        }

    async def upsert_avatar_job(
        self,
        job: AvatarJobResponse,
        *,
        user_id: UUID | None = None,
        source_image_path: str | None = None,
        measurements_json: dict[str, Any] | None = None,
        access_token: str | None = None,
    ) -> AvatarJobResponse:
        """복원 Job 상태를 저장/갱신한다."""
        if not self.is_configured:
            self._memory_jobs[job.job_id] = job
            self._memory_job_owners[job.job_id] = user_id
            return job

        # 실제 Supabase DB 스키마(avatar_jobs)는 user_id가 NOT NULL일 수 있으므로
        # user_id가 제공되지 않은 비인증 프리뷰 요청은 인메모리에 안전하게 보관한다.
        if user_id is None:
            self._memory_jobs[job.job_id] = job
            self._memory_job_owners[job.job_id] = None
            return job

        row: dict[str, Any] = {
            "id": str(job.job_id),
            "user_id": str(user_id),
            "status": job.status,
            "progress": job.progress,
            "inference_mode": job.inference_mode,
            "source_image_path": source_image_path,
            "result_json": job.result.model_dump(mode="json", by_alias=True)
            if job.result is not None
            else None,
            "error_message": job.error_message,
        }
        if measurements_json is not None:
            row["measurements_json"] = measurements_json

        url = f"{self._base_url()}/rest/v1/avatar_jobs"
        response = await self._client.post(
            url,
            json=row,
            headers=self._headers(
                {
                    "Content-Type": "application/json",
                    "Prefer": "resolution=merge-duplicates,return=minimal",
                },
                access_token=access_token,
            ),
        )
        response.raise_for_status()
        self._memory_jobs[job.job_id] = job
        self._memory_job_owners[job.job_id] = user_id
        return job

    async def get_avatar_job(
        self,
        job_id: UUID,
        *,
        user_id: UUID | None = None,
        access_token: str | None = None,
    ) -> AvatarJobResponse | None:
        """복원 Job 상태를 조회한다 (user_id 지정 시 소유자 격리)."""
        if job_id in self._memory_jobs:
            if user_id is not None and self._memory_job_owners.get(job_id) != user_id:
                return None
            return self._memory_jobs[job_id]
        if not self.is_configured:
            return None

        params: dict[str, str] = {"id": f"eq.{job_id}", "select": "*"}
        if user_id is not None:
            params["user_id"] = f"eq.{user_id}"

        url = f"{self._base_url()}/rest/v1/avatar_jobs"
        response = await self._client.get(
            url,
            params=params,
            headers=self._headers(access_token=access_token),
        )
        response.raise_for_status()
        rows = response.json()
        if not rows:
            return None
        row = rows[0]
        self._memory_job_owners[job_id] = (
            UUID(row["user_id"]) if row.get("user_id") else None
        )
        status = row["status"]
        raw_progress = row.get("progress")
        if isinstance(raw_progress, int) and not isinstance(raw_progress, bool):
            progress = max(0, min(100, raw_progress))
        else:
            progress = (
                100
                if status in {"completed", "failed"}
                else (25 if status == "processing" else 0)
            )
        return AvatarJobResponse(
            jobId=UUID(row["id"]),
            status=status,
            progress=progress,
            inferenceMode=row.get("inference_mode"),
            result=row.get("result_json"),
            errorMessage=row.get("error_message"),
            createdAt=row.get("created_at"),
            updatedAt=row.get("updated_at"),
        )

    async def list_catalog_items(
        self,
        category: CatalogCategory | None = None,
    ) -> list[CatalogItem]:
        """카탈로그 아이템을 조회한다 (미설정 시 표준 11개 아이템 반환)."""
        if self.is_configured:
            params: dict[str, str] = {"select": "*", "order": "id.asc"}
            if category is not None:
                params["category"] = f"eq.{category}"
            url = f"{self._base_url()}/rest/v1/catalog_items"
            response = await self._client.get(url, params=params, headers=self._headers())
            response.raise_for_status()
            rows = response.json()
            if rows:
                return [
                    CatalogItem(
                        id=row["id"],
                        category=row["category"],
                        slot=row.get("slot"),
                        name=row["name"],
                        glbUrl=row["glb_url"],
                        thumbnailUrl=row["thumbnail_url"],
                        defaultColorHex=row["default_color_hex"],
                        defaultRoughness=row.get("default_roughness", 0.6),
                        defaultMetalness=row.get("default_metalness", 0.05),
                        supportsMorphs=bool(row.get("supports_morphs", False)),
                    )
                    for row in rows
                ]

        items = list(DEFAULT_CATALOG_ITEMS)
        if category is not None:
            return [item for item in items if item.category == category]
        return items

    async def list_outfits(
        self,
        user_id: UUID | None = None,
        *,
        access_token: str | None = None,
    ) -> list[SavedOutfitRecord]:
        """저장된 코디 목록을 최신순으로 조회한다."""
        if not self.is_configured:
            records = list(self._memory_outfits.values())
            if user_id is not None:
                records = [rec for rec in records if rec.user_id == user_id]
            return sorted(records, key=lambda rec: rec.updated_at, reverse=True)

        params: dict[str, str] = {"select": "*", "order": "updated_at.desc"}
        if user_id is not None:
            params["user_id"] = f"eq.{user_id}"
        url = f"{self._base_url()}/rest/v1/saved_outfits"
        response = await self._client.get(
            url,
            params=params,
            headers=self._headers(access_token=access_token),
        )
        response.raise_for_status()
        rows = response.json()
        remote_records = [
            SavedOutfitRecord(
                id=UUID(row["id"]),
                userId=UUID(row["user_id"]) if row.get("user_id") else None,
                avatarJobId=UUID(row["avatar_job_id"]) if row.get("avatar_job_id") else None,
                name=row["name"],
                stateJson=row["state_json"],
                createdAt=row["created_at"],
                updatedAt=row["updated_at"],
            )
            for row in rows
        ]
        if user_id is None and self._memory_outfits:
            combined = {rec.id: rec for rec in remote_records}
            combined.update(self._memory_outfits)
            return sorted(combined.values(), key=lambda rec: rec.updated_at, reverse=True)
        return remote_records

    async def create_outfit(
        self,
        payload: SavedOutfitCreateRequest,
        *,
        access_token: str | None = None,
    ) -> SavedOutfitRecord:
        """새 코디 레코드를 저장한다."""
        now = datetime.now(UTC)
        outfit_id = uuid4()
        resolved_name = (payload.name or payload.state_json.outfit_name).strip()
        record = SavedOutfitRecord(
            id=outfit_id,
            userId=payload.user_id,
            avatarJobId=payload.avatar_job_id,
            name=resolved_name,
            stateJson=payload.state_json,
            createdAt=now,
            updatedAt=now,
        )

        if not self.is_configured or payload.user_id is None:
            self._memory_outfits[outfit_id] = record
            return record

        url = f"{self._base_url()}/rest/v1/saved_outfits"
        row = {
            "id": str(record.id),
            "user_id": str(record.user_id),
            "avatar_job_id": str(record.avatar_job_id) if record.avatar_job_id else None,
            "name": record.name,
            "state_json": record.state_json.model_dump(mode="json", by_alias=True),
            "created_at": record.created_at.isoformat(),
            "updated_at": record.updated_at.isoformat(),
        }
        response = await self._client.post(
            url,
            json=row,
            headers=self._headers(
                {
                    "Content-Type": "application/json",
                    "Prefer": "return=representation",
                },
                access_token=access_token,
            ),
        )
        response.raise_for_status()
        self._memory_outfits[outfit_id] = record
        return record

    async def delete_outfit(
        self,
        outfit_id: UUID,
        *,
        user_id: UUID | None = None,
        access_token: str | None = None,
    ) -> bool:
        """저장된 코디를 삭제한다. 소유자가 다르거나 대상이 없으면 False를 반환한다."""
        existing = self._memory_outfits.get(outfit_id)
        if existing is not None and user_id is not None and existing.user_id != user_id:
            return False

        if not self.is_configured:
            if existing is None:
                return False
            self._memory_outfits.pop(outfit_id, None)
            return True

        params: dict[str, str] = {"id": f"eq.{outfit_id}"}
        if user_id is not None:
            params["user_id"] = f"eq.{user_id}"

        url = f"{self._base_url()}/rest/v1/saved_outfits"
        response = await self._client.delete(
            url,
            params=params,
            headers=self._headers(
                {"Prefer": "return=representation"},
                access_token=access_token,
            ),
        )
        response.raise_for_status()
        deleted_rows = response.json() if response.content else []
        if deleted_rows:
            self._memory_outfits.pop(outfit_id, None)
            return True
        if existing is not None and existing.user_id is None and user_id is None:
            self._memory_outfits.pop(outfit_id, None)
            return True
        return False
