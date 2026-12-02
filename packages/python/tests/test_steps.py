import pytest

from spotter_sdk.graph import parse_graph
from spotter_sdk.steps import navigate_reply
from spotter_sdk.view import build_view
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))


@pytest.mark.parametrize("case", read_conformance_json("steps-cases.json"), ids=lambda c: c["name"])
def test_steps_cases(case):
    view = build_view(parse_graph(case["graph"]) if "graph" in case else GRAPH, case.get("url"))
    page = next(p for p in view.graph.pages if p.path == case["page"])
    assert navigate_reply(view, page, case.get("element")) == {"type": "navigate", **case["expected"]}
