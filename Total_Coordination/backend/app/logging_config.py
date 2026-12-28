"""구조화 JSON 로깅 설정 (민감 정보 비노출 보장)."""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from typing import Any

from app.config import Settings

_OPTIONAL_EXTRA_KEYS = (
    "requestId",
    "method",
    "path",
    "statusCode",
    "durationMs",
    "clientIp",
    "rateLimitBucket",
)


class JsonLogFormatter(logging.Formatter):
    """요청 컨텍스트를 JSON 문자열로 직렬화하며 토큰·헤더·바디 원문은 제외한다."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": datetime.fromtimestamp(record.created, tz=UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        for key in _OPTIONAL_EXTRA_KEYS:
            value = getattr(record, key, None)
            if value is not None:
                payload[key] = value
        if record.exc_info and record.exc_info[0] is not None:
            payload["excType"] = record.exc_info[0].__name__
        return json.dumps(payload, ensure_ascii=False)


def configure_logging(settings: Settings) -> None:
    """`app` 로거에 지정된 레벨과 포맷터(json/text)를 중복 없이 적용한다."""
    app_logger = logging.getLogger("app")
    level = getattr(logging, settings.log_level, logging.INFO)
    app_logger.setLevel(level)
    app_logger.propagate = False

    for existing_handler in list(app_logger.handlers):
        app_logger.removeHandler(existing_handler)
        existing_handler.close()

    handler = logging.StreamHandler()
    handler.setLevel(level)
    if settings.log_format == "json":
        handler.setFormatter(JsonLogFormatter())
    else:
        handler.setFormatter(
            logging.Formatter("%(asctime)s %(levelname)s [%(name)s] %(message)s")
        )
    app_logger.addHandler(handler)
