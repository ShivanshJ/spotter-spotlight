import logging

from spotter_sdk.model import AgentRequest, ask_agent
from spotter_sdk.types import Turn
from tests.fakes import fake_client


async def test_sends_system_history_and_message_and_parses_the_decision():
    client = fake_client({"type": "go", "page": "/settings"})
    history = [Turn(role="user", text="billing"), Turn(role="assistant", text="Taking you there.")]
    decision = await ask_agent(client, AgentRequest(model="m", system="sys", history=history, message="settings"))
    assert decision == {"type": "go", "page": "/settings"}
    assert client.chat.completions.create.call_args.kwargs["messages"] == [
        {"role": "system", "content": "sys"},
        {"role": "user", "content": "billing"},
        {"role": "assistant", "content": "Taking you there."},
        {"role": "user", "content": "settings"},
    ]


async def test_a_reply_that_is_not_json_fails_with_the_typescript_message():
    decision = await ask_agent(fake_client("nope"), AgentRequest(model="m", system="s", history=[], message="q"))
    assert decision == {"type": "failed", "error": "the model did not return JSON"}


async def test_a_raising_call_fails_and_is_logged(caplog):
    client = fake_client("{}")
    client.chat.completions.create.side_effect = RuntimeError("401 bad key")
    with caplog.at_level(logging.WARNING, logger="spotter_sdk"):
        decision = await ask_agent(client, AgentRequest(model="m", system="s", history=[], message="q"))
    assert decision == {"type": "failed", "error": "401 bad key"}
    assert any(r.exc_info for r in caplog.records)
