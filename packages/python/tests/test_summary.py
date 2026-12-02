import pytest

from spotter_sdk.actions import runnable_actions
from spotter_sdk.graph import parse_graph
from spotter_sdk.summary import summarize_view
from spotter_sdk.text import inline, trim_text
from spotter_sdk.types import ActionManifest
from spotter_sdk.view import build_view
from tests.helpers import read_conformance_json, read_conformance_text


def _manifest(raw):
    return [ActionManifest.model_validate(m) for m in raw]


def test_summary_matches_conformance():
    graph = parse_graph(read_conformance_json("graph.json"))
    view = build_view(graph, "https://app.com/settings")
    actions = runnable_actions(graph, _manifest(read_conformance_json("manifest.json")))
    assert summarize_view(view, actions) == read_conformance_text("graph-summary.txt")


@pytest.mark.parametrize("case", read_conformance_json("summary-cases.json"), ids=lambda c: c["name"])
def test_summary_cases(case):
    graph = parse_graph(case["graph"])
    deny = set(case.get("deny", []))
    view = build_view(graph, case.get("url"), (lambda p: p.path not in deny) if deny else None)
    assert summarize_view(view, runnable_actions(graph, _manifest(case.get("manifest", [])))) == case["expected"]


def test_text_strips_only_ascii_whitespace():
    assert trim_text("  a \t\n") == "  a"
    assert inline(" a \n\t b ") == "a b"
