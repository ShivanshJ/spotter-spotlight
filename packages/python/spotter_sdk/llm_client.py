"""The one LLM client the agent uses. Mirrors ``src/llm/client.ts``."""

import json
from dataclasses import dataclass
from typing import Any

from openai import AsyncOpenAI

DEFAULT_MODEL = "gpt-4o-mini"

_UNPARSED = object()


@dataclass(frozen=True)
class LLMConfig:
    api_key: str
    base_url: str | None = None
    model: str | None = None


def create_llm_client(config: LLMConfig) -> AsyncOpenAI:
    return AsyncOpenAI(api_key=config.api_key, base_url=config.base_url)


def _json_request(client: Any) -> dict[str, Any]:
    if "api.anthropic.com" in str(getattr(client, "base_url", None) or ""):
        return {}
    return {"response_format": {"type": "json_object"}, "temperature": 0}


def _reject_constant(name: str) -> Any:
    """JavaScript's ``JSON.parse`` rejects ``NaN`` and ``Infinity``, so both SDKs fail the same way."""
    raise ValueError(f"{name} is not JSON")


def _try_parse(text: str) -> Any:
    try:
        return json.loads(text, parse_constant=_reject_constant)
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


async def complete_json(client: Any, *, model: str, messages: list[dict[str, str]]) -> Any:
    response = await client.chat.completions.create(model=model, **_json_request(client), messages=messages)
    choices = response.choices
    content = choices[0].message.content if choices else None
    if not content:
        raise ValueError("empty response from the model")
    return _parse_model_json(content)
