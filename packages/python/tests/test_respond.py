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
    view = build_view(GRAPH, case.get("url"))
    manifest = [ActionManifest.model_validate(m) for m in case.get("manifest", [])]
    actions = runnable_actions(GRAPH, manifest)
    context = RespondContext(view=view, query=case["query"], actions=actions, file_actions=GRAPH.actions)
    assert _json_text(respond(parse_decision(case["decision"]), context)) == _json_text(case["expected"])


def test_a_failed_model_call_is_an_error_with_the_cause():
    view = build_view(parse_graph({"version": "1", "pages": []}))
    context = RespondContext(view=view, query="x", actions=[], file_actions=[])
    assert respond({"type": "failed", "error": "400 bad"}, context) == {
        "response": {"type": "error", "message": MODEL_FAILED},
        "error": "400 bad",
    }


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
