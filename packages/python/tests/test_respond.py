import pytest

from spotter_sdk.actions import runnable_actions
from spotter_sdk.decide import parse_decision
from spotter_sdk.graph import GraphAction, parse_graph
from spotter_sdk.respond import MODEL_FAILED, RespondContext, respond
from spotter_sdk.view import build_view
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))


@pytest.mark.parametrize("case", read_conformance_json("respond-cases.json"), ids=lambda c: c["name"])
def test_respond_cases(case):
    view = build_view(GRAPH, case.get("url"))
    manifest = [GraphAction.model_validate(m) for m in case.get("manifest", [])]
    context = RespondContext(view=view, query=case["query"], actions=runnable_actions(GRAPH, manifest), file_actions=GRAPH.actions)
    assert respond(parse_decision(case["decision"]), context) == case["expected"]


def test_a_failed_model_call_is_an_error_with_the_cause():
    view = build_view(parse_graph({"version": "1", "pages": []}))
    context = RespondContext(view=view, query="x", actions=[], file_actions=[])
    assert respond({"type": "failed", "error": "400 bad"}, context) == {
        "response": {"type": "error", "message": MODEL_FAILED},
        "error": "400 bad",
    }
