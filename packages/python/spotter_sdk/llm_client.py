import json
import logging
from dataclasses import dataclass
from typing import Any

from openai import AsyncOpenAI

DEFAULT_MODEL = "gpt-4o-mini"

_ROUTING_PROMPT_HEADER = """You are a navigation classifier for a web application.
Given a user query and the app's site map, determine:
1. Is this a UI navigation or action request?
2. If navigate: which route path best matches, and which page action (if any) the user wants to perform there?
3. If action: which action intent best matches?

Respond with a JSON object, exactly one of:
- {"type":"navigate","routePath":"/exact/path"}
- {"type":"navigate","routePath":"/exact/path","actionName":"exact page action name"}
- {"type":"action","actionIntent":"exact intent string"}
- {"type":"general"}

Only return "navigate" or "action" if you are confident in the match. When unsure, return "general".

Site map:
"""

_logger = logging.getLogger("spotter_sdk")

_GENERAL: dict[str, Any] = {"type": "general"}


@dataclass(frozen=True)
class LLMConfig:
    api_key: str
    base_url: str | None = None
    model: str | None = None


def _json_request(client: AsyncOpenAI) -> dict[str, Any]:
    if "api.anthropic.com" in str(getattr(client, "base_url", "")):
        return {}
    return {"response_format": {"type": "json_object"}, "temperature": 0}


def _parse_model_json(content: str) -> Any:
    try:
        return json.loads(content)
    except json.JSONDecodeError:
        start, end = content.find("{"), content.rfind("}")
        if start < 0 or end <= start:
            raise
        return json.loads(content[start : end + 1])


def build_routing_prompt(site_map_summary: str) -> str:
    return _ROUTING_PROMPT_HEADER + site_map_summary


def create_llm_client(config: LLMConfig) -> AsyncOpenAI:
    return AsyncOpenAI(api_key=config.api_key, base_url=config.base_url)


async def route_query(
    client: AsyncOpenAI,
    query: str,
    site_map_summary: str,
    model: str = DEFAULT_MODEL,
) -> dict[str, Any]:
    try:
        response = await client.chat.completions.create(
            model=model,
            **_json_request(client),
            messages=[
                {"role": "system", "content": build_routing_prompt(site_map_summary)},
                {"role": "user", "content": query},
            ],
        )
        content = response.choices[0].message.content
        if not content:
            return dict(_GENERAL)
        result = _parse_model_json(content)
        return result if isinstance(result, dict) else dict(_GENERAL)
    except Exception as err:
        _logger.warning("spotter LLM routing failed", exc_info=True)
        return {"type": "general", "error": str(err).split("\n")[0] or type(err).__name__}
