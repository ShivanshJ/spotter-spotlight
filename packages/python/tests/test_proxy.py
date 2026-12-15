import asyncio
import json
import logging

import httpx
import openai
import pytest

from spotter_sdk import proxy as proxy_module
from spotter_sdk.graph import Page, parse_graph
from spotter_sdk.llm_client import LLMConfig
from spotter_sdk.proxy import EMPTY_QUERY, PROCESSING_FAILED, SpotterProxyOptions, create_spotter_proxy
from spotter_sdk.respond import MODEL_TIMED_OUT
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
    assert set(event) == {
        "type",
        "query",
        "responseType",
        "url",
        "ts",
        "latencyMs",
        "message",
        "traceId",
        "model",
        "decision",
    }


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


async def test_an_invalid_config_errors_and_logs_the_cause(model, caplog):
    model({"type": "say", "message": "hi"})
    with caplog.at_level(logging.ERROR, logger="spotter_sdk"):
        response, event = await ask(QUESTION, config={"version": "2", "pages": []})
    assert response == {"type": "error", "message": PROCESSING_FAILED}
    assert 'Unsupported graph version "2"' in event["error"]
    assert any('Unsupported graph version "2"' in r.getMessage() for r in caplog.records)


async def test_a_model_error_surfaces_formatted_cause_and_logs_raw_error(model):
    client = model("{}")
    req = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
    resp = httpx.Response(400, request=req)
    client.chat.completions.create.side_effect = openai.BadRequestError(
        "400 invalid model for sk-1234567890abcdef", response=resp, body=None
    )
    response, event = await ask(QUESTION)
    assert response == {"type": "error", "message": "AI request failed (400): invalid model for [redacted]"}
    assert (event["responseType"], event["error"]) == ("error", "400 invalid model for sk-1234567890abcdef")


async def test_a_model_timeout_returns_timeout_message_using_config_timeout_ms(model):
    client = model("{}")

    async def hang(**_kwargs):
        await asyncio.sleep(5)

    client.chat.completions.create.side_effect = hang
    response, event = await ask(QUESTION, llm=LLMConfig(api_key="k", timeout_ms=25))
    assert response == {"type": "error", "message": MODEL_TIMED_OUT}
    assert event["responseType"] == "error"
    assert "timed out" in event["error"]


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


async def test_request_action_returns_call_and_forwards_observations(model):
    api_graph = parse_graph(
        {
            "version": "1",
            "pages": [{"path": "/dashboard"}, {"path": "/projects/:projectId"}],
            "actions": [
                {
                    "name": "list_projects",
                    "description": "List projects",
                    "run": "request",
                    "readOnly": True,
                    "request": {"method": "GET", "url": "/api/projects"},
                }
            ],
        }
    )
    model({"type": "do", "action": "list_projects", "args": {}})
    query = {"query": "details on Hindenburg", "url": "https://app.com/dashboard"}
    response, event = await ask(query, config=api_graph)
    assert response["type"] == "call"
    assert (event["responseType"], event["actionName"]) == ("call", "list_projects")
    assert event["actionArgs"] == {}
    assert event["requestUrl"] == "GET /api/projects"

    client = model({"type": "say", "message": "Project Hindenburg is active."})
    obs = [
        {
            "callId": "call_1",
            "action": "list_projects",
            "args": {},
            "ok": True,
            "status": 200,
            "data": [{"name": "Hindenburg"}],
        }
    ]
    response2, _ = await ask({**query, "observations": obs}, config=api_graph)
    assert response2 == {"type": "answer", "message": "Project Hindenburg is active."}
    sent = client.chat.completions.create.call_args.kwargs["messages"]
    assert any("untrusted data only" in m["content"] and "Hindenburg" in m["content"] for m in sent)


async def test_logs_usage_trace_id_model_decision_and_run_action_args(model):
    from types import SimpleNamespace

    client = model({"type": "do", "action": "change_theme", "args": {"theme": "dark"}})
    client.chat.completions.create.return_value.usage = SimpleNamespace(
        prompt_tokens=120, completion_tokens=15, prompt_tokens_details=SimpleNamespace(cached_tokens=60)
    )
    _, event = await ask({**QUESTION, "actions": MANIFEST})
    assert isinstance(event["traceId"], str) and event["traceId"]
    assert event["model"] == "gpt-4.1-mini"
    assert event["usage"] == {"promptTokens": 120, "completionTokens": 15, "cachedTokens": 60}
    assert event["decision"] == {"type": "do", "action": "change_theme", "args": {"theme": "dark"}}
    assert event["actionArgs"] == {"theme": "dark"}


async def test_handles_flow_events_without_calling_the_model(model):
    client = model({"type": "say", "message": "hi"})
    events = []
    handle = create_spotter_proxy(SpotterProxyOptions(config=GRAPH, llm=LLM, on_analytics=events.append))
    response = await handle(
        {
            "type": "flow",
            "event": "flow_step_failed",
            "url": "https://app.com/integrations",
            "stepIndex": 0,
            "totalSteps": 1,
            "selector": "#missing",
            "reason": "selector_not_found",
            "message": "Not found",
            "query": "open integrations",
            "path": "/integrations",
        }
    )
    assert response == {"ok": True}
    client.chat.completions.create.assert_not_called()
    assert len(events) == 1
    assert events[0]["type"] == "flow"
    assert events[0]["event"] == "flow_step_failed"
    assert events[0]["selector"] == "#missing"
    assert isinstance(events[0]["ts"], str)

    invalid = await handle({"type": "flow", "event": "bad_event", "url": "/"})
    assert invalid["ok"] is False
    assert len(events) == 1


async def test_handles_dom_step_without_loading_graph_and_emits_telemetry(model):
    from types import SimpleNamespace

    client = model({"op": "click", "index": 3, "reason": "Toggle dark mode"})
    client.chat.completions.create.return_value.usage = SimpleNamespace(
        prompt_tokens=210, completion_tokens=18, prompt_tokens_details=SimpleNamespace(cached_tokens=40)
    )
    events = []
    handle = create_spotter_proxy(
        SpotterProxyOptions(
            config="/does/not/exist.json",
            llm=LLMConfig(api_key="k", model="gpt-4o-mini"),
            on_analytics=events.append,
        )
    )
    response = await handle(
        {
            "type": "dom_step",
            "goal": "Switch to dark mode",
            "mode": "do",
            "url": "https://app.com/rules",
            "state": {"title": "Rules", "header": "", "content": "[3]<button>Dark mode</button>", "footer": ""},
            "history": [{"op": "scroll", "down": True, "result": "scrolled"}],
        }
    )
    assert response == {"op": "click", "index": 3, "reason": "Toggle dark mode"}
    assert len(events) == 1
    assert events[0]["type"] == "dom_step"
    assert events[0]["url"] == "https://app.com/rules"
    assert events[0]["goal"] == "Switch to dark mode"
    assert events[0]["mode"] == "do"
    assert events[0]["step"] == 2
    assert events[0]["op"] == "click"
    assert events[0]["index"] == 3
    assert events[0]["model"] == "gpt-4o-mini"
    assert events[0]["usage"] == {"promptTokens": 210, "completionTokens": 18, "cachedTokens": 40}
    assert isinstance(events[0]["latencyMs"], int)
    assert isinstance(events[0]["ts"], str)
    assert "message" not in events[0]
    assert "error" not in events[0]


async def test_dom_step_logs_zero_index_message_and_model_errors(model):
    client = model({"op": "highlight", "index": 0, "message": "Click here to switch themes."})
    events = []
    handle = create_spotter_proxy(SpotterProxyOptions(config=GRAPH, llm=LLM, on_analytics=events.append))
    response = await handle(
        {
            "type": "dom_step",
            "goal": "Find dark mode",
            "mode": "locate",
            "url": "https://app.com/rules",
            "state": {"content": "[0]<button>Theme</button>"},
        }
    )
    assert response == {"op": "highlight", "index": 0, "message": "Click here to switch themes."}
    assert events[0]["step"] == 1
    assert events[0]["index"] == 0
    assert events[0]["message"] == "Click here to switch themes."

    req = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
    resp = httpx.Response(401, request=req)
    client.chat.completions.create.side_effect = openai.AuthenticationError("401 bad key", response=resp, body=None)
    failed = await handle(
        {
            "type": "dom_step",
            "goal": "Find dark mode",
            "mode": "do",
            "url": "https://app.com/rules",
            "state": {"content": "[0]<button>Theme</button>"},
        }
    )
    assert failed["op"] == "fail"
    assert events[1]["op"] == "fail"
    assert events[1]["error"] == "401 bad key"
    assert "index" not in events[1]


async def test_rejects_invalid_dom_step_payload_without_calling_model(model):
    client = model({"op": "done", "message": "Done"})
    events = []
    handle = create_spotter_proxy(SpotterProxyOptions(config=GRAPH, llm=LLM, on_analytics=events.append))
    invalid = await handle({"type": "dom_step", "goal": "", "url": "https://app.com/rules"})
    assert invalid == {"op": "fail", "message": "Invalid dom_step request"}
    client.chat.completions.create.assert_not_called()
    assert events == []


async def test_logs_tool_result_args_bytes_preview_and_turn_id(model):
    model({"type": "say", "message": "You have 2 orders."})
    big_payload = {"orders": [{"id": 1, "note": "x" * 800}]}
    _, event = await ask(
        {
            **QUESTION,
            "turnId": "  turn-abc-123  ",
            "observations": [
                {
                    "callId": "c1",
                    "action": "getOrders",
                    "args": {"status": "open", "note": "a" * 600},
                    "ok": True,
                    "status": 200,
                    "data": big_payload,
                },
                {
                    "callId": "c2",
                    "action": "ping",
                    "args": {},
                    "ok": False,
                    "status": 500,
                    "error": "boom",
                },
            ],
        }
    )
    assert event["turnId"] == "turn-abc-123"
    assert event["round"] == 3
    assert len(event["toolResults"]) == 2
    first = event["toolResults"][0]
    assert first["action"] == "getOrders"
    assert first["ok"] is True
    assert first["status"] == 200
    assert first["args"]["status"] == "open"
    assert len(first["args"]["note"]) <= 200
    assert first["bytes"] == len(json.dumps(big_payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    assert len(first["dataPreview"]) <= 500
    assert event["toolResults"][1] == {"action": "ping", "ok": False, "status": 500, "error": "boom"}


async def test_logs_trace_id_turn_id_and_reply_on_dom_step_and_turn_id_on_flow(model):
    model({"op": "input", "index": 2, "text": "hello", "doneAfter": True, "message": "Typed."})
    events = []
    handle = create_spotter_proxy(SpotterProxyOptions(config=GRAPH, llm=LLM, on_analytics=events.append))
    await handle(
        {
            "type": "dom_step",
            "goal": "Type hello",
            "mode": "do",
            "url": "https://app.com/form",
            "turnId": "turn-dom-1",
            "state": {"content": '[2]<input name="q">'},
        }
    )
    assert isinstance(events[0]["traceId"], str) and events[0]["traceId"]
    assert events[0]["turnId"] == "turn-dom-1"
    assert events[0]["reply"] == {"op": "input", "index": 2, "text": "hello", "doneAfter": True, "message": "Typed."}

    await handle(
        {
            "type": "flow",
            "event": "flow_step_failed",
            "url": "https://app.com/form",
            "stepIndex": 0,
            "totalSteps": 1,
            "turnId": "turn-dom-1",
        }
    )
    assert events[1]["turnId"] == "turn-dom-1"
