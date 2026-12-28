"""운영 하드닝 순수 ASGI 미들웨어 (레이트 리밋, 보안 헤더, 요청 추적, 구조화 로그)."""

from __future__ import annotations

import json
import logging
import math
import re
import threading
import time
from collections import deque
from collections.abc import Callable
from uuid import uuid4

from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import Settings

_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
_http_logger = logging.getLogger("app.http")


class SlidingWindowRateLimiter:
    """스레드 안전한 슬라이딩 윈도우 기반 인메모리 레이트 리미터."""

    def __init__(
        self,
        clock: Callable[[], float] = time.monotonic,
        max_buckets: int = 10_000,
    ) -> None:
        self._clock = clock
        self._max_buckets = max(1, max_buckets)
        self._lock = threading.Lock()
        self._buckets: dict[str, tuple[deque[float], int]] = {}

    def _prune_expired_locked(self, now: float) -> None:
        expired_keys: list[str] = []
        for bucket_key, (timestamps, window) in self._buckets.items():
            cutoff = now - window
            while timestamps and timestamps[0] <= cutoff:
                timestamps.popleft()
            if not timestamps:
                expired_keys.append(bucket_key)
        for bucket_key in expired_keys:
            self._buckets.pop(bucket_key, None)

        while len(self._buckets) > self._max_buckets:
            oldest_key = next(iter(self._buckets))
            self._buckets.pop(oldest_key, None)

    def check(
        self,
        key: str,
        *,
        limit: int,
        window_seconds: int,
    ) -> tuple[bool, int, int]:
        """요청 허용 여부, 남은 횟수, 차단 시 Retry-After(초)를 반환한다."""
        with self._lock:
            now = self._clock()
            cutoff = now - window_seconds
            entry = self._buckets.get(key)
            if entry is None:
                timestamps: deque[float] = deque()
                self._buckets[key] = (timestamps, window_seconds)
            else:
                timestamps, _ = entry
                self._buckets[key] = (timestamps, window_seconds)

            while timestamps and timestamps[0] <= cutoff:
                timestamps.popleft()

            if len(timestamps) >= limit:
                oldest = timestamps[0]
                retry_after = max(1, math.ceil(oldest + window_seconds - now))
                return False, 0, retry_after

            timestamps.append(now)
            remaining = max(0, limit - len(timestamps))
            if len(self._buckets) > self._max_buckets:
                self._prune_expired_locked(now)
            return True, remaining, 0


def _decode_headers(
    raw_headers: list[tuple[bytes, bytes]] | tuple[tuple[bytes, bytes], ...],
) -> dict[str, str]:
    decoded: dict[str, str] = {}
    for raw_name, raw_value in raw_headers:
        name = raw_name.decode("latin-1").lower()
        value = raw_value.decode("latin-1")
        decoded[name] = value
    return decoded


def _upsert_response_headers(
    raw_headers: list[tuple[bytes, bytes]],
    updates: dict[str, str],
) -> list[tuple[bytes, bytes]]:
    lowered_keys = {k.lower() for k in updates}
    filtered = [
        (name, value)
        for name, value in raw_headers
        if name.decode("latin-1").lower() not in lowered_keys
    ]
    for key, val in updates.items():
        filtered.append((key.encode("latin-1"), val.encode("latin-1")))
    return filtered


class OperationalHardeningMiddleware:
    """요청 ID, 레이트 리밋, 보안 응답 헤더, 구조화 접근 로그를 적용하는 ASGI 미들웨어."""

    def __init__(
        self,
        app: ASGIApp,
        settings: Settings,
        rate_limiter: SlidingWindowRateLimiter,
    ) -> None:
        self.app = app
        self.settings = settings
        self.rate_limiter = rate_limiter

    def _resolve_request_id(self, headers: dict[str, str]) -> str:
        incoming = headers.get("x-request-id", "").strip()
        if incoming and _REQUEST_ID_RE.fullmatch(incoming):
            return incoming
        return uuid4().hex

    def _resolve_client_ip(self, scope: Scope, headers: dict[str, str]) -> str:
        if self.settings.trust_proxy_headers:
            xff = headers.get("x-forwarded-for", "").strip()
            if xff:
                first_ip = xff.split(",", 1)[0].strip()
                if first_ip:
                    return first_ip
        client = scope.get("client")
        if isinstance(client, (tuple, list)) and client and client[0]:
            return str(client[0])
        return "unknown"

    def _resolve_rate_limit_subject(self, client_ip: str) -> str:
        return f"ip:{client_ip}"

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        start_time = time.perf_counter()
        method = str(scope.get("method", "GET")).upper()
        path = str(scope.get("path", ""))
        headers = _decode_headers(scope.get("headers") or ())
        request_id = self._resolve_request_id(headers)
        scope.setdefault("state", {})["request_id"] = request_id
        client_ip = self._resolve_client_ip(scope, headers)

        should_rate_limit = (
            self.settings.rate_limit_enabled
            and method != "OPTIONS"
            and path.startswith("/api/v1/")
        )
        rate_limit_bucket: str | None = None
        rate_limit_max = 0
        rate_limit_remaining = 0

        if should_rate_limit:
            if method == "POST" and path == "/api/v1/avatars/reconstruct":
                rate_limit_bucket = "reconstruct"
                rate_limit_max = self.settings.rate_limit_reconstruct_max_requests
            else:
                rate_limit_bucket = "api"
                rate_limit_max = self.settings.rate_limit_api_max_requests

            subject = self._resolve_rate_limit_subject(client_ip)
            allowed, rate_limit_remaining, retry_after = self.rate_limiter.check(
                f"{rate_limit_bucket}:{subject}",
                limit=rate_limit_max,
                window_seconds=self.settings.rate_limit_window_seconds,
            )
            if not allowed:
                body = json.dumps(
                    {"detail": "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요."},
                    ensure_ascii=False,
                ).encode("utf-8")
                response_headers = [
                    (b"content-type", b"application/json; charset=utf-8"),
                    (b"content-length", str(len(body)).encode("latin-1")),
                    (b"retry-after", str(retry_after).encode("latin-1")),
                    (b"x-ratelimit-limit", str(rate_limit_max).encode("latin-1")),
                    (b"x-ratelimit-remaining", b"0"),
                    (b"x-request-id", request_id.encode("latin-1")),
                    (b"x-content-type-options", b"nosniff"),
                    (b"x-frame-options", b"DENY"),
                    (b"referrer-policy", b"no-referrer"),
                    (b"cache-control", b"no-store"),
                ]
                await send(
                    {
                        "type": "http.response.start",
                        "status": 429,
                        "headers": response_headers,
                    }
                )
                await send({"type": "http.response.body", "body": body, "more_body": False})
                duration_ms = round((time.perf_counter() - start_time) * 1000, 2)
                _http_logger.info(
                    "레이트 리밋 초과로 요청이 차단되었습니다.",
                    extra={
                        "requestId": request_id,
                        "method": method,
                        "path": path,
                        "statusCode": 429,
                        "durationMs": duration_ms,
                        "clientIp": client_ip,
                        "rateLimitBucket": rate_limit_bucket,
                    },
                )
                return

        status_code = 500
        is_sensitive_api = path.startswith("/api/v1/avatars") or path.startswith("/api/v1/outfits")

        async def send_wrapper(message: Message) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = int(message.get("status", 200))
                updates: dict[str, str] = {
                    "X-Request-ID": request_id,
                    "X-Content-Type-Options": "nosniff",
                    "X-Frame-Options": "DENY",
                    "Referrer-Policy": "no-referrer",
                }
                if is_sensitive_api:
                    updates["Cache-Control"] = "no-store"
                if should_rate_limit:
                    updates["X-RateLimit-Limit"] = str(rate_limit_max)
                    updates["X-RateLimit-Remaining"] = str(rate_limit_remaining)
                message["headers"] = _upsert_response_headers(
                    list(message.get("headers", ())),
                    updates,
                )
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            duration_ms = round((time.perf_counter() - start_time) * 1000, 2)
            extra: dict[str, object] = {
                "requestId": request_id,
                "method": method,
                "path": path,
                "statusCode": status_code,
                "durationMs": duration_ms,
                "clientIp": client_ip,
            }
            if rate_limit_bucket is not None:
                extra["rateLimitBucket"] = rate_limit_bucket
            _http_logger.info("HTTP 요청 처리 완료", extra=extra)
