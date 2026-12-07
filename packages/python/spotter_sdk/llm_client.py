"""The one LLM client the agent uses. Mirrors ``src/llm/client.ts``."""

import asyncio
import math
from dataclasses import dataclass
from typing import Any

from openai import AsyncOpenAI

from .js_json import parse_js_json

DEFAULT_MODEL = "gpt-4o-mini"
DEFAULT_LLM_TIMEOUT_MS = 20_000
_MS_PER_SECOND = 1000

_UNPARSED = object()


@dataclass(frozen=True)
class LLMConfig:
    api_key: str
    base_url: str | None = None
    model: str | None = None
    timeout_ms: int | None = None


@dataclass(frozen=True)
class CompletionRequest:
    model: str
    messages: list[dict[str, str]]
    timeout_ms: int | None = None


class LLMTimeoutError(Exception):
    timed_out = True

    def __init__(self, timeout_ms: int | float) -> None:
        super().__init__(f"LLM request timed out after {round(timeout_ms / _MS_PER_SECOND)}s")


def create_llm_client(config: LLMConfig) -> AsyncOpenAI:
    timeout_ms = config.timeout_ms or DEFAULT_LLM_TIMEOUT_MS
    return AsyncOpenAI(api_key=config.api_key, base_url=config.base_url, timeout=timeout_ms / _MS_PER_SECOND)


def _is_finite_number(value: Any) -> bool:
    return not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)


def _resolve_timeout_ms(client: Any, timeout_ms: int | None) -> int | float:
    if timeout_ms is not None:
        return timeout_ms
    client_timeout_ms = getattr(client, "timeout_ms", None)
    if _is_finite_number(client_timeout_ms):
        return client_timeout_ms
    client_timeout_s = getattr(client, "timeout", None)
    if _is_finite_number(client_timeout_s):
        return client_timeout_s * _MS_PER_SECOND
    return DEFAULT_LLM_TIMEOUT_MS


async def _with_timeout(awaitable: Any, timeout_ms: int | float) -> Any:
    if not _is_finite_number(timeout_ms) or timeout_ms <= 0:
        return await awaitable
    try:
        return await asyncio.wait_for(awaitable, timeout=timeout_ms / _MS_PER_SECOND)
    except asyncio.TimeoutError as err:
        raise LLMTimeoutError(timeout_ms) from err


def _json_request(client: Any) -> dict[str, Any]:
    if "api.anthropic.com" in str(getattr(client, "base_url", None) or ""):
        return {}
    return {"response_format": {"type": "json_object"}, "temperature": 0}


def _try_parse(text: str) -> Any:
    try:
        return parse_js_json(text)
    except ValueError:
        return _UNPARSED


def _parse_model_json(content: str) -> Any:
    whole = _try_parse(content)
    if whole is not _UNPARSED:
        return whole
    start, end = content.find("{"), content.rfind("}")
    inner = _try_parse(content[start : end + 1]) if start >= 0 and end > start else _UNPARSED
    if inner is _UNPARSED:
        raise ValueError("the model did not return JSON")
    return inner


async def complete_json(client: Any, request: CompletionRequest) -> Any:
    timeout_ms = _resolve_timeout_ms(client, request.timeout_ms)
    call = client.chat.completions.create(
        model=request.model,
        **_json_request(client),
        messages=request.messages,
    )
    response = await _with_timeout(call, timeout_ms)
    choices = response.choices
    content = choices[0].message.content if choices else None
    if not content:
        raise ValueError("empty response from the model")
    return _parse_model_json(content)
