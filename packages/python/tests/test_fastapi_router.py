import json

from fastapi import FastAPI
from fastapi.testclient import TestClient

from spotter_sdk import proxy as proxy_module
from spotter_sdk.fastapi_router import MAX_BODY_BYTES, create_spotter_router
from spotter_sdk.graph import parse_graph
from spotter_sdk.llm_client import LLMConfig
from spotter_sdk.proxy import EMPTY_QUERY, SpotterProxyOptions, create_spotter_proxy
from tests.fakes import fake_client
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))
BODY = {"query": "billing", "url": "https://app.com/projects"}


def make_app(monkeypatch, path=None, route_filter=None):
    client = fake_client({"type": "go", "page": "/settings/billing"})
    monkeypatch.setattr(proxy_module, "create_llm_client", lambda config: client)
    options = SpotterProxyOptions(config=GRAPH, llm=LLMConfig(api_key="t"), route_filter=route_filter)
    handle = create_spotter_proxy(options)
    app = FastAPI()
    app.include_router(create_spotter_router(handle, path) if path else create_spotter_router(handle))
    return TestClient(app)


def test_serves_a_navigate_reply_on_the_default_path(monkeypatch):
    response = make_app(monkeypatch).post("/api/spotter", json={**BODY, "sessionToken": "abc", "role": "user"})
    assert response.status_code == 200
    assert response.json()["path"] == "/settings/billing"


def test_supports_a_custom_path(monkeypatch):
    response = make_app(monkeypatch, path="/spotter/query").post("/spotter/query", json=BODY)
    assert response.json()["type"] == "navigate"


def test_a_body_without_a_query_is_answered_like_an_empty_query(monkeypatch):
    response = make_app(monkeypatch).post("/api/spotter", json={"url": "https://app.com"})
    assert response.json() == {"type": "answer", "message": EMPTY_QUERY}


def test_rejects_a_body_that_is_not_json(monkeypatch):
    response = make_app(monkeypatch).post("/api/spotter", content=b"{nope")
    assert response.status_code == 400


def test_rejects_a_body_that_starts_with_a_bom(monkeypatch):
    body = b"\xef\xbb\xbf" + json.dumps(BODY).encode()
    response = make_app(monkeypatch).post("/api/spotter", content=body)
    assert (response.status_code, response.json()["message"]) == (400, "request body is not JSON")


def test_rejects_an_oversized_body(monkeypatch):
    big = {**BODY, "query": "q" * MAX_BODY_BYTES}
    assert make_app(monkeypatch).post("/api/spotter", json=big).status_code == 413


def test_passes_the_request_to_the_route_filter(monkeypatch):
    def pro_only(page, request):
        return request.headers.get("x-plan") == "pro" or page.path != "/settings/billing"

    client = make_app(monkeypatch, route_filter=pro_only)
    assert client.post("/api/spotter", json=BODY).json()["type"] == "answer"
    assert client.post("/api/spotter", json=BODY, headers={"x-plan": "pro"}).json()["type"] == "navigate"


def test_returns_400_on_invalid_flow_and_dom_step_payloads(monkeypatch):
    client = make_app(monkeypatch)
    flow_res = client.post("/api/spotter", json={"type": "flow", "event": "unknown"})
    assert flow_res.status_code == 400
    assert flow_res.json() == {"ok": False, "error": "Invalid flow event"}

    dom_res = client.post("/api/spotter", json={"type": "dom_step", "goal": ""})
    assert dom_res.status_code == 400
    assert dom_res.json() == {"op": "fail", "message": "Invalid dom_step request"}
