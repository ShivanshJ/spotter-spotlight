from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from spotter_sdk.llm_client import LLMConfig, complete_json, create_llm_client
from tests.fakes import fake_client

MESSAGES = [{"role": "user", "content": "hi"}]


async def test_asks_for_json_mode_and_temperature_0():
    client = fake_client('{"a":1}')
    await complete_json(client, model="m", messages=MESSAGES)
    client.chat.completions.create.assert_called_once_with(
        model="m", response_format={"type": "json_object"}, temperature=0, messages=MESSAGES
    )


async def test_leaves_json_mode_off_on_anthropic():
    client = fake_client('{"a":1}', "https://api.anthropic.com/v1/")
    await complete_json(client, model="m", messages=MESSAGES)
    client.chat.completions.create.assert_called_once_with(model="m", messages=MESSAGES)


@pytest.mark.parametrize("content", ['```json\n{"a":1}\n```', 'Sure! {"a":1} Hope that helps'])
async def test_parses_json_wrapped_in_fences_or_prose(content):
    assert await complete_json(fake_client(content), model="m", messages=MESSAGES) == {"a": 1}


async def test_parses_json_null_as_a_value():
    assert await complete_json(fake_client("null"), model="m", messages=MESSAGES) is None


@pytest.mark.parametrize("content", ["no json here", '{"a": NaN}', '{"a": Infinity}'])
async def test_raises_when_the_content_is_not_json(content):
    with pytest.raises(ValueError, match="^the model did not return JSON$"):
        await complete_json(fake_client(content), model="m", messages=MESSAGES)


@pytest.mark.parametrize("content", [None, ""])
async def test_raises_on_empty_content(content):
    with pytest.raises(ValueError, match="^empty response from the model$"):
        await complete_json(fake_client(content), model="m", messages=MESSAGES)


async def test_raises_on_no_choices():
    create = AsyncMock(return_value=SimpleNamespace(choices=[]))
    client = SimpleNamespace(base_url=None, chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    with pytest.raises(ValueError, match="^empty response from the model$"):
        await complete_json(client, model="m", messages=MESSAGES)


def test_create_llm_client_passes_base_url():
    client = create_llm_client(LLMConfig(api_key="k", base_url="https://openrouter.ai/api/v1"))
    assert str(client.base_url).startswith("https://openrouter.ai/api/v1")
