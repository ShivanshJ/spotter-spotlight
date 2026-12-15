import pytest
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from spotter_sdk import proxy as proxy_module
from spotter_sdk.graph import parse_graph
from spotter_sdk.llm_client import LLMConfig
from spotter_sdk.proxy import SpotterProxyOptions, create_spotter_proxy
from tests.fakes import fake_client
from tests.helpers import read_conformance_json

EXPORTER = InMemorySpanExporter()
_provider = TracerProvider()
_provider.add_span_processor(SimpleSpanProcessor(EXPORTER))
trace.set_tracer_provider(_provider)


@pytest.fixture(autouse=True)
def clean_exporter():
    EXPORTER.clear()


async def ask_proxy(monkeypatch):
    client = fake_client({"type": "go", "page": "/settings/billing"})
    monkeypatch.setattr(proxy_module, "create_llm_client", lambda config: client)
    graph = parse_graph(read_conformance_json("graph.json"))
    handle = create_spotter_proxy(SpotterProxyOptions(config=graph, llm=LLMConfig(api_key="test", model="m")))
    await handle({"query": "billing", "url": "https://app.com/projects"})
    return {span.name: span for span in EXPORTER.get_finished_spans()}


async def test_model_call_nests_under_the_request_span(monkeypatch):
    spans = await ask_proxy(monkeypatch)
    assert spans["chat m"].parent.span_id == spans["spotter.query"].context.span_id
    assert spans["spotter.query"].attributes["spotter.response_type"] == "navigate"


async def test_retrieval_span_records_how_much_of_the_map_was_sent(monkeypatch):
    spans = await ask_proxy(monkeypatch)
    retrieve = spans["spotter.retrieve"]
    assert retrieve.parent.span_id == spans["spotter.query"].context.span_id
    assert retrieve.attributes["spotter.map.pages"] <= retrieve.attributes["spotter.map.pages_total"]
    assert retrieve.attributes["spotter.prompt.chars"] > 0


async def test_dom_step_span_flags_truncated_page_content(monkeypatch):
    client = fake_client({"op": "fail", "message": "No."})
    monkeypatch.setattr(proxy_module, "create_llm_client", lambda config: client)
    handle = create_spotter_proxy(SpotterProxyOptions(config={"version": "1", "pages": []}, llm=LLMConfig(api_key="t")))
    state = {"title": "", "header": "", "content": "x" * 30_000, "footer": ""}
    await handle({"type": "dom_step", "goal": "g", "url": "https://a.com", "mode": "do", "state": state})
    attributes = {span.name: span for span in EXPORTER.get_finished_spans()}["spotter.dom_step"].attributes
    assert (attributes["spotter.dom.content_chars"], attributes["spotter.dom.truncated"]) == (24_000, True)


async def test_prompts_stay_out_of_spans_unless_content_tracing_is_on(monkeypatch):
    assert "gen_ai.input.messages" not in (await ask_proxy(monkeypatch))["chat m"].attributes
    EXPORTER.clear()
    monkeypatch.setenv("SPOTTER_TRACE_CONTENT", "1")
    spans = await ask_proxy(monkeypatch)
    assert "gen_ai.input.messages" in spans["chat m"].attributes
    assert spans["spotter.query"].attributes["spotter.input"] == "billing"
    assert "/settings/billing" in spans["spotter.query"].attributes["spotter.output"]
