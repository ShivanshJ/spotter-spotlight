import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from spotter_sdk.llm_client import (
    DEFAULT_LLM_TIMEOUT_MS,
    CompletionRequest,
    LLMConfig,
    LLMTimeoutError,
    complete_json,
    complete_json_with_usage,
    create_llm_client,
)
from tests.fakes import fake_client

MESSAGES = [{"role": "user", "content": "hi"}]


async def test_asks_for_json_mode_and_temperature_0():
    client = fake_client('{"a":1}')
    await complete_json(client, CompletionRequest(model="m", messages=MESSAGES))
    client.chat.completions.create.assert_called_once_with(
        model="m", response_format={"type": "json_object"}, temperature=0, messages=MESSAGES
    )


async def test_leaves_json_mode_off_on_anthropic():
    client = fake_client('{"a":1}', "https://api.anthropic.com/v1/")
    await complete_json(client, CompletionRequest(model="m", messages=MESSAGES))
    client.chat.completions.create.assert_called_once_with(model="m", messages=MESSAGES)


async def test_leaves_json_mode_off_for_claude_via_openrouter():
    client = fake_client('{"a":1}', "https://openrouter.ai/api/v1")
    await complete_json(client, CompletionRequest(model="anthropic/claude-haiku-4.5", messages=MESSAGES))
    client.chat.completions.create.assert_called_once_with(model="anthropic/claude-haiku-4.5", messages=MESSAGES)


@pytest.mark.parametrize("content", ['```json\n{"a":1}\n```', 'Sure! {"a":1} Hope that helps'])
async def test_parses_json_wrapped_in_fences_or_prose(content):
    assert await complete_json(fake_client(content), CompletionRequest(model="m", messages=MESSAGES)) == {"a": 1}


async def test_parses_json_null_as_a_value():
    assert await complete_json(fake_client("null"), CompletionRequest(model="m", messages=MESSAGES)) is None


@pytest.mark.parametrize("content", ["no json here", '{"a": NaN}', '{"a": Infinity}'])
async def test_raises_when_the_content_is_not_json(content):
    with pytest.raises(ValueError, match="^the model did not return JSON$"):
        await complete_json(fake_client(content), CompletionRequest(model="m", messages=MESSAGES))


@pytest.mark.parametrize("content", [None, ""])
async def test_raises_on_empty_content(content):
    with pytest.raises(ValueError, match="^empty response from the model$"):
        await complete_json(fake_client(content), CompletionRequest(model="m", messages=MESSAGES))


async def test_raises_on_no_choices():
    create = AsyncMock(return_value=SimpleNamespace(choices=[]))
    client = SimpleNamespace(base_url=None, chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    with pytest.raises(ValueError, match="^empty response from the model$"):
        await complete_json(client, CompletionRequest(model="m", messages=MESSAGES))


async def test_raises_llm_timeout_error_when_model_hangs():
    async def hang(**_kwargs):
        await asyncio.sleep(5)

    client = SimpleNamespace(base_url=None, chat=SimpleNamespace(completions=SimpleNamespace(create=hang)))
    with pytest.raises(LLMTimeoutError) as exc_info:
        await complete_json(client, CompletionRequest(model="m", messages=MESSAGES, timeout_ms=25))
    assert exc_info.value.timed_out is True


async def test_uses_client_timeout_when_request_timeout_is_omitted():
    async def hang(**_kwargs):
        await asyncio.sleep(5)

    client = SimpleNamespace(
        base_url=None, timeout=0.025, chat=SimpleNamespace(completions=SimpleNamespace(create=hang))
    )
    with pytest.raises(LLMTimeoutError) as exc_info:
        await complete_json(client, CompletionRequest(model="m", messages=MESSAGES))
    assert exc_info.value.timed_out is True


def test_create_llm_client_passes_base_url_and_timeout():
    default_client = create_llm_client(LLMConfig(api_key="k", base_url="https://openrouter.ai/api/v1"))
    assert str(default_client.base_url).startswith("https://openrouter.ai/api/v1")
    assert default_client.timeout == DEFAULT_LLM_TIMEOUT_MS / 1000

    custom_client = create_llm_client(LLMConfig(api_key="k", timeout_ms=5_000))
    assert custom_client.timeout == 5.0


def test_create_llm_client_returns_injected_client_without_api_key():
    injected = fake_client('{"ok":true}')
    assert create_llm_client(LLMConfig(client=injected)) is injected
    with pytest.raises(ValueError, match="api_key or client"):
        create_llm_client(LLMConfig())


async def test_complete_json_with_usage_extracts_token_counts():
    usage = SimpleNamespace(
        prompt_tokens=110,
        completion_tokens=14,
        prompt_tokens_details=SimpleNamespace(cached_tokens=50),
    )
    response = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content='{"ok":true}'))], usage=usage)
    create = AsyncMock(return_value=response)
    client = SimpleNamespace(base_url=None, chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    result = await complete_json_with_usage(client, CompletionRequest(model="m", messages=MESSAGES))
    assert result.data == {"ok": True}
    assert result.usage == {"promptTokens": 110, "completionTokens": 14, "cachedTokens": 50}
