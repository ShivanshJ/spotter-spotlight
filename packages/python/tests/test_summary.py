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
    actions = runnable_actions(view, _manifest(read_conformance_json("manifest.json")))
    assert summarize_view(view, actions) == read_conformance_text("graph-summary.txt")


@pytest.mark.parametrize("case", read_conformance_json("summary-cases.json"), ids=lambda c: c["name"])
def test_summary_cases(case):
    graph = parse_graph(case["graph"])
    deny = set(case.get("deny", []))
    view = build_view(graph, case.get("url"), (lambda p: p.path not in deny) if deny else None)
    assert summarize_view(view, runnable_actions(view, _manifest(case.get("manifest", [])))) == case["expected"]


def test_text_strips_only_ascii_whitespace():
    assert trim_text("  a \t\n") == "  a"
    assert inline(" a \n\t b ") == "a b"


def test_summary_renders_request_actions_and_record_pages():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [
                {"path": "/dashboard", "title": "Dashboard"},
                {"path": "/projects/:projectId", "title": "Project", "description": "Project details"},
            ],
            "actions": [
                {
                    "name": "list_projects",
                    "description": "List all projects",
                    "run": "request",
                    "readOnly": True,
                    "returns": "Array of projects with id and name",
                    "request": {"method": "GET", "url": "/api/projects"},
                },
                {
                    "name": "sign_out",
                    "description": "Sign out of your account",
                    "run": "request",
                    "request": {"method": "POST", "url": "/api/auth/logout"},
                },
            ],
        }
    )
    view = build_view(graph, "https://app.com/dashboard")
    summary = summarize_view(view, runnable_actions(view))
    expected_record = (
        "Record pages (fill :param with an id from a [read] action):\n"
        '  - /projects/:projectId: "Project" Project details'
    )
    assert expected_record in summary
    assert "  - list_projects [read]: List all projects → returns: Array of projects with id and name" in summary
    assert "  - sign_out [write]: Sign out of your account" in summary


def test_summary_omits_record_pages_when_no_read_request_action():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [{"path": "/dashboard"}, {"path": "/projects/:projectId"}],
            "actions": [
                {
                    "name": "sign_out",
                    "description": "Sign out",
                    "run": "request",
                    "request": {"method": "POST", "url": "/api/auth/logout"},
                }
            ],
        }
    )
    view = build_view(graph, "https://app.com/dashboard")
    assert "Record pages" not in summarize_view(view, runnable_actions(view))
