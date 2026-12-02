import pytest

from spotter_sdk.graph import parse_graph
from spotter_sdk.view import build_view, path_of_pattern
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))


def _view(case):
    deny = set(case.get("deny", []))
    graph = parse_graph(case["graph"]) if "graph" in case else GRAPH
    return build_view(graph, case.get("url"), (lambda p: p.path not in deny) if deny else None)


def _elements_in(graph, where):
    """``where`` is a page path or a surface id."""
    holder = next((p for p in graph.pages if p.path == where), None) or next(
        (s for s in graph.surfaces if s.id == where), None
    )
    if holder is None:
        pytest.fail(f"fixture {where} is not in the view")
    return holder.elements or []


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
    for where, ids in case.get("expectedElements", {}).items():
        assert [e.id for e in _elements_in(view.graph, where)] == ids
    for where, links in case.get("expectedLinks", {}).items():
        for element_id, to in links.items():
            assert next(e for e in _elements_in(view.graph, where) if e.id == element_id).to == to
    if "expectedCurrentElements" in case:
        assert [e.id for e in view.current.page.elements or []] == case["expectedCurrentElements"]


def test_no_url_gives_an_empty_current_page():
    view = build_view(GRAPH)
    assert (view.current.page.path, view.current.pattern) == ("", "")


def test_path_of_pattern_fills_from_the_view():
    view = build_view(GRAPH, "https://app.com/projects/42")
    assert path_of_pattern(view, "/projects/:projectId/settings") == "/projects/42/settings"
