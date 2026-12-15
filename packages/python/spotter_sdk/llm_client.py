"""The one LLM client the agent uses. Mirrors ``src/llm/client.ts``."""

import asyncio
import json
import math
from dataclasses import dataclass
from typing import Any

from openai import AsyncOpenAI
from typing_extensions import TypedDict

from .js_json import parse_js_json
from .telemetry import trace_content, tracer

DEFAULT_MODEL = "gpt-4.1-mini"
DEFAULT_LLM_TIMEOUT_MS = 20_000
_MS_PER_SECOND = 1000

_UNPARSED = object()


class TokenUsage(TypedDict, total=False):
    promptTokens: int
    completionTokens: int
    cachedTokens: int


@dataclass(frozen=True)
class LLMConfig:
    api_key: str | None = None
    base_url: str | None = None
    model: str | None = None
    timeout_ms: int | None = None
    client: Any = None


@dataclass(frozen=True)
class CompletionRequest:
    model: str
    messages: list[dict[str, str]]
    timeout_ms: int | None = None


@dataclass(frozen=True)
class CompletionResult:
    data: Any
    usage: TokenUsage | None = None


class LLMTimeoutError(Exception):
    timed_out = True

    def __init__(self, timeout_ms: int | float) -> None:
        super().__init__(f"LLM request timed out after {round(timeout_ms / _MS_PER_SECOND)}s")


def create_llm_client(config: LLMConfig) -> Any:
    if config.client is not None:
        return config.client
    if not config.api_key:
        raise ValueError("LLMConfig requires api_key or client")
    timeout_ms = config.timeout_ms or DEFAULT_LLM_TIMEOUT_MS
    return AsyncOpenAI(api_key=config.api_key, base_url=config.base_url, timeout=timeout_ms / _MS_PER_SECOND)


def _is_finite_number(value: Any) -> bool:
    return not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)


def _int_field(container: Any, key: str) -> int | None:
    value = container.get(key) if isinstance(container, dict) else getattr(container, key, None)
    if _is_finite_number(value):
        return int(value)
    return None


def _extract_usage(raw_usage: Any) -> TokenUsage | None:
    if raw_usage is None:
        return None
    prompt_tokens = _int_field(raw_usage, "prompt_tokens")
    completion_tokens = _int_field(raw_usage, "completion_tokens")
    details = (
        raw_usage.get("prompt_tokens_details")
        if isinstance(raw_usage, dict)
        else getattr(raw_usage, "prompt_tokens_details", None)
    )
    cached_tokens = _int_field(details, "cached_tokens") if details is not None else None
    usage: TokenUsage = {}
    if prompt_tokens is not None:
        usage["promptTokens"] = prompt_tokens
    if completion_tokens is not None:
        usage["completionTokens"] = completion_tokens
    if cached_tokens is not None:
        usage["cachedTokens"] = cached_tokens
    return usage or None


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


def _is_anthropic(client: Any, model: str = "") -> bool:
    if "api.anthropic.com" in str(getattr(client, "base_url", None) or ""):
        return True
    name = model.lower()
    return name.startswith("claude") or "/claude" in name


def _json_request(client: Any, model: str = "") -> dict[str, Any]:
    if _is_anthropic(client, model):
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


async def complete_json_with_usage(client: Any, request: CompletionRequest) -> CompletionResult:
    attributes: dict[str, Any] = {"gen_ai.operation.name": "chat", "gen_ai.request.model": request.model}
    if trace_content():
        attributes["gen_ai.input.messages"] = json.dumps(request.messages)
    with tracer.start_as_current_span(f"chat {request.model}", attributes=attributes) as span:
        result = await _request_json(client, request)
        usage = result.usage or {}
        for key, value in (("input", "promptTokens"), ("output", "completionTokens")):
            if value in usage:
                span.set_attribute(f"gen_ai.usage.{key}_tokens", usage[value])
        if trace_content():
            span.set_attribute("gen_ai.output.messages", json.dumps(result.data))
        return result


async def _request_json(client: Any, request: CompletionRequest) -> CompletionResult:
    timeout_ms = _resolve_timeout_ms(client, request.timeout_ms)
    call = client.chat.completions.create(
        model=request.model,
        **_json_request(client, request.model),
        messages=request.messages,
    )
    response = await _with_timeout(call, timeout_ms)
    choices = response.choices
    content = choices[0].message.content if choices else None
    if not content:
        raise ValueError("empty response from the model")
    return CompletionResult(data=_parse_model_json(content), usage=_extract_usage(getattr(response, "usage", None)))


async def complete_json(client: Any, request: CompletionRequest) -> Any:
    result = await complete_json_with_usage(client, request)
    return result.data
