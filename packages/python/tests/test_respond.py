from typing import Any

import pytest

from spotter_sdk.actions import runnable_actions
from spotter_sdk.decide import parse_decision
from spotter_sdk.graph import parse_graph
from spotter_sdk.js_json import js_stringify
from spotter_sdk.respond import MODEL_FAILED, RespondContext, check_args, respond
from spotter_sdk.types import ActionManifest
from spotter_sdk.view import build_view
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))


def _sorted_keys(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _sorted_keys(value[k]) for k in sorted(value)}
    return [_sorted_keys(v) for v in value] if isinstance(value, list) else value


def _json_text(value: Any) -> str:
    """Compared as the JSON text JavaScript would print, so 1 and 1.0 are not the same answer."""
    return js_stringify(_sorted_keys(value))


@pytest.mark.parametrize("case", read_conformance_json("respond-cases.json"), ids=lambda c: c["name"])
def test_respond_cases(case):
    graph = parse_graph(case["graph"]) if "graph" in case else GRAPH
    view = build_view(graph, case.get("url"))
    manifest = [ActionManifest.model_validate(m) for m in case.get("manifest", [])]
    actions = runnable_actions(graph, manifest)
    context = RespondContext(view=view, query=case["query"], actions=actions, file_actions=graph.actions)
    assert _json_text(respond(parse_decision(case["decision"]), context)) == _json_text(case["expected"])


def test_a_failed_model_call_is_an_error_with_the_cause():
    view = build_view(parse_graph({"version": "1", "pages": []}))
    context = RespondContext(view=view, query="x", actions=[], file_actions=[])
    assert respond({"type": "failed", "error": "400 bad"}, context) == {
        "response": {"type": "error", "message": MODEL_FAILED},
        "error": "400 bad",
    }


def _respond_in(view, decision):
    return respond(decision, RespondContext(view=view, query="x", actions=[], file_actions=[]))


def test_navigates_as_usual_when_the_user_is_on_a_page_the_view_leaves_out():
    decision = {"type": "go", "page": "/reports", "element": "add_rule_button"}
    responded = _respond_in(build_view(GRAPH, "https://app.com/alerts", lambda p: p.path != "/alerts"), decision)
    assert responded["routePath"] == "/reports"
    assert responded["response"]["message"] == "Taking you to Reports."


def test_navigates_as_usual_when_the_in_place_control_shares_its_id_with_another_control_on_the_page():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [
                {"path": "/a", "elements": [{"id": "add", "label": "Something else", "role": "button"}]},
                {"path": "/b", "elements": [{"id": "add", "label": "Add", "role": "button"}]},
            ],
            "surfaces": [{"id": "shell", "elements": [{"id": "add", "label": "Add", "role": "button"}]}],
        }
    )
    responded = _respond_in(build_view(graph, "https://app.com/a"), {"type": "go", "page": "/b", "element": "add"})
    assert responded["routePath"] == "/b"
    assert responded["response"]["message"] == "Taking you to B."


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (float("inf"), "Infinity"),
        (float("-inf"), "-Infinity"),
        (float("nan"), "NaN"),
        (10**400, "Infinity"),
        (1.0, "1"),
    ],
)
def test_numbers_become_text_as_javascript_writes_them(value, text):
    action = ActionManifest.model_validate({"name": "a", "description": "A", "params": {"s": {"type": "string"}}})
    assert check_args(action, {"s": value}).args == {"s": text}
