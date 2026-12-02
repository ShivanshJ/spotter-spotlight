import pytest

from spotter_sdk.graph import parse_graph
from spotter_sdk.graph_view import build_view, path_of_pattern
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))


def _view(case):
    deny = set(case.get("deny", []))
    graph = parse_graph(case["graph"]) if "graph" in case else GRAPH
    return build_view(graph, case.get("url"), (lambda p: p.path not in deny) if deny else None)


@pytest.mark.parametrize("case", read_conformance_json("view-cases.json"), ids=lambda c: c["name"])
def test_view_cases(case):
    view = _view(case)
    assert [p.path for p in view.graph.pages] == case["expectedPaths"]
    for path, pattern in case.get("expectedPatterns", {}).items():
        assert view.pattern_of[path] == pattern
    for path, parent in case.get("expectedParents", {}).items():
        assert next(p for p in view.graph.pages if p.path == path).parent == parent
    if "expectedCurrent" in case:
        expected = case["expectedCurrent"]
        assert (view.current.page.path, view.current.pattern) == (expected["path"], expected["pattern"])


def test_no_url_gives_an_empty_current_page():
    view = build_view(GRAPH)
    assert (view.current.page.path, view.current.pattern) == ("", "")


def test_path_of_pattern_fills_from_the_view():
    view = build_view(GRAPH, "https://app.com/projects/42")
    assert path_of_pattern(view, "/projects/:projectId/settings") == "/projects/42/settings"
