import json
import logging

import pytest

from spotter_sdk import proxy as proxy_module
from spotter_sdk.graph import Page, parse_graph
from spotter_sdk.llm_client import LLMConfig
from spotter_sdk.proxy import EMPTY_QUERY, PROCESSING_FAILED, SpotterProxyOptions, create_spotter_proxy
from spotter_sdk.respond import MODEL_FAILED
from tests.fakes import fake_client
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))
MANIFEST = read_conformance_json("manifest.json")
LLM = LLMConfig(api_key="test")
QUESTION = {"query": "billing", "url": "https://app.com/projects"}


@pytest.fixture
def model(monkeypatch):
    """Makes the proxy's LLM client answer with the given decision; returns the fake client."""
    holder = {}

    def answering(content):
        holder["client"] = fake_client(content)
        return holder["client"]

    monkeypatch.setattr(proxy_module, "create_llm_client", lambda config: holder["client"])
    return answering


async def ask(body, request=None, **options):
    events = []
    settings = {"config": GRAPH, "llm": LLM, "on_analytics": events.append, **options}
    handle = create_spotter_proxy(SpotterProxyOptions(**settings))
    response = await handle(body, request)
    return response, events[0]


async def test_go_navigates_and_logs_the_page(model):
    model({"type": "go", "page": "/settings/billing"})
    response, event = await ask(QUESTION)
    assert (response["type"], response["path"]) == ("navigate", "/settings/billing")
    assert event["responseType"] == "navigate"
    assert event["routePath"] == "/settings/billing"
    assert isinstance(event["latencyMs"], int)


async def test_do_with_the_manifest_runs_and_logs_the_action(model):
    model({"type": "do", "action": "change_theme", "args": {"theme": "dark"}})
    response, event = await ask({**QUESTION, "actions": MANIFEST})
    assert response == {"type": "run", "action": "change_theme", "args": {"theme": "dark"}}
    assert (event["responseType"], event["actionName"]) == ("run", "change_theme")


async def test_choose_offers_and_logs_what_was_offered(model):
    choices = [{"type": "go", "page": "/settings/billing"}, {"type": "go", "page": "/projects"}]
    model({"type": "choose", "message": "Which?", "choices": choices})
    response, event = await ask(QUESTION)
    assert response["type"] == "offer"
    assert event["offered"] == [{"routePath": "/settings/billing"}, {"routePath": "/projects"}]


async def test_absent_event_keys_are_left_out(model):
    model({"type": "say", "message": "hi"})
    _, event = await ask(QUESTION)
    assert set(event) == {"type", "query", "responseType", "url", "ts", "latencyMs"}


async def test_route_filter_gets_pages_and_the_request_and_a_rejected_page_cannot_be_reached(model):
    model({"type": "go", "page": "/settings/billing"})
    seen = []

    def route_filter(page, request):
        seen.append((type(page), request))
        return page.path != "/settings/billing"

    response, _ = await ask(QUESTION, route_filter=route_filter, request="the request")
    assert seen == [(Page, "the request")] * len(GRAPH.pages)
    assert response["type"] == "answer"


async def test_route_filter_allows_only_a_literal_true(model):
    model({"type": "go", "page": "/settings/billing"})
    response, _ = await ask(QUESTION, route_filter=lambda page, request: 1)
    assert response["type"] == "answer"


async def test_route_filter_may_be_async(model):
    model({"type": "go", "page": "/settings/billing"})

    async def route_filter(page, request):
        return True

    response, _ = await ask(QUESTION, route_filter=route_filter)
    assert response["type"] == "navigate"


async def test_a_raising_route_filter_fails_closed(model):
    model({"type": "go", "page": "/settings/billing"})

    def route_filter(page, request):
        raise RuntimeError("session lookup failed")

    response, event = await ask(QUESTION, route_filter=route_filter)
    assert response == {"type": "error", "message": PROCESSING_FAILED}
    assert event["error"] == "session lookup failed"


async def test_a_pre_release_config_errors_and_logs_the_rerun_message(model, caplog):
    model({"type": "say", "message": "hi"})
    with caplog.at_level(logging.ERROR, logger="spotter_sdk"):
        response, event = await ask(QUESTION, config={"version": "1", "routes": [], "actions": []})
    assert response == {"type": "error", "message": PROCESSING_FAILED}
    assert "Re-run `spotter-sdk analyze`" in event["error"]
    assert any("Re-run `spotter-sdk analyze`" in r.getMessage() for r in caplog.records)


async def test_a_model_error_answers_model_failed_and_logs_the_cause(model):
    client = model("{}")
    client.chat.completions.create.side_effect = RuntimeError("401 bad key")
    response, event = await ask(QUESTION)
    assert response == {"type": "error", "message": MODEL_FAILED}
    assert (event["responseType"], event["error"]) == ("error", "401 bad key")


async def test_history_reaches_the_model_as_prior_messages(model):
    client = model({"type": "say", "message": "hi"})
    history = [
        {"role": "assistant", "text": "dropped"},
        {"role": "user", "text": "billing"},
        {"role": "assistant", "text": "There."},
    ]
    await ask({**QUESTION, "query": "and plans?", "history": history})
    messages = client.chat.completions.create.call_args.kwargs["messages"]
    assert messages[1:] == [
        {"role": "user", "content": "billing"},
        {"role": "assistant", "content": "There."},
        {"role": "user", "content": "and plans?"},
    ]


async def test_an_empty_query_answers_without_calling_the_model(model):
    client = model({"type": "say", "message": "hi"})
    response, event = await ask({"query": " \n\t ", "url": QUESTION["url"]})
    assert response == {"type": "answer", "message": EMPTY_QUERY}
    assert event["responseType"] == "answer"
    client.chat.completions.create.assert_not_called()


async def test_a_query_or_url_that_is_not_a_string_is_empty(model):
    model({"type": "say", "message": "hi"})
    _, event = await ask({"query": "billing", "url": 42})
    assert event["url"] == ""
    response, _ = await ask({"query": ["billing"], "url": QUESTION["url"]})
    assert response == {"type": "answer", "message": EMPTY_QUERY}


async def test_query_and_url_are_cut_to_2000_code_points(model):
    client = model({"type": "say", "message": "hi"})
    _, event = await ask({"query": "😀" * 2500, "url": "https://app.com/" + "u" * 2500})
    assert (len(event["query"]), len(event["url"])) == (2000, 2000)
    assert len(client.chat.completions.create.call_args.kwargs["messages"][-1]["content"]) == 2000


async def test_role_is_logged_only_when_it_is_a_string_cut_to_100(model):
    model({"type": "say", "message": "hi"})
    _, event = await ask({**QUESTION, "role": "r" * 150})
    assert len(event["role"]) == 100
    _, event = await ask({**QUESTION, "role": {"admin": True}})
    assert "role" not in event


async def test_a_missing_config_file_errors_without_leaking_the_path(model):
    model({"type": "say", "message": "hi"})
    response, event = await ask(QUESTION, config="/does/not/exist.json")
    assert response == {"type": "error", "message": PROCESSING_FAILED}
    assert event["error"]


async def test_a_config_path_is_read_once(model, tmp_path):
    model({"type": "say", "message": "hi"})
    file = tmp_path / "spotter.config.json"
    file.write_text(json.dumps(read_conformance_json("graph.json")), encoding="utf-8")
    handle = create_spotter_proxy(SpotterProxyOptions(config=file, llm=LLM))
    await handle(QUESTION)
    file.write_text("not json", encoding="utf-8")
    assert await handle(QUESTION) == {"type": "answer", "message": "hi"}


async def test_a_failed_config_read_is_retried(model, tmp_path):
    model({"type": "say", "message": "hi"})
    file = tmp_path / "spotter.config.json"
    handle = create_spotter_proxy(SpotterProxyOptions(config=str(file), llm=LLM))
    assert await handle(QUESTION) == {"type": "error", "message": PROCESSING_FAILED}
    file.write_text(json.dumps(read_conformance_json("graph.json")), encoding="utf-8")
    assert await handle(QUESTION) == {"type": "answer", "message": "hi"}


async def test_passes_the_configured_model(model):
    client = model({"type": "say", "message": "hi"})
    await ask(QUESTION, llm=LLMConfig(api_key="k", model="anthropic/claude-sonnet-4"))
    assert client.chat.completions.create.call_args.kwargs["model"] == "anthropic/claude-sonnet-4"


async def test_a_failing_analytics_handler_does_not_break_the_response(model):
    model({"type": "say", "message": "hi"})

    def broken(event):
        raise RuntimeError("disk full")

    handle = create_spotter_proxy(SpotterProxyOptions(config=GRAPH, llm=LLM, on_analytics=broken))
    assert await handle(QUESTION) == {"type": "answer", "message": "hi"}


async def test_awaits_async_analytics_handlers(model):
    model({"type": "say", "message": "hi"})
    events = []

    async def on_analytics(event):
        events.append(event)

    await create_spotter_proxy(SpotterProxyOptions(config=GRAPH, llm=LLM, on_analytics=on_analytics))(QUESTION)
    assert len(events) == 1
