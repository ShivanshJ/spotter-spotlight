import pytest

from spotter_sdk.navigate_steps import build_navigate_steps
from spotter_sdk.site_map import find_route_by_path
from spotter_sdk.paths import FillOptions, current_pathname, fill_pattern, match_pattern
from spotter_sdk.view import build_view
from tests.helpers import read_conformance_json

CASES = read_conformance_json("context-cases.json")


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_matches_conformance_case(conformance_config, case):
    deny = set(case.get("deny") or [])
    allow = (lambda route: route.path not in deny) if "deny" in case else None
    view = build_view(conformance_config, case["url"], allow)
    assert [route.path for route in view.config.routes] == case["expectedPaths"]
    if case.get("routePath"):
        route = find_route_by_path(view.config, case["routePath"])
        assert view.pattern_of[route.path] == case["expectedRoutePath"]
        assert build_navigate_steps(view.config, route, case.get("actionName")) == case["expectedSteps"]


def test_current_pathname():
    assert current_pathname("https://app.com/projects/42/?tab=1") == "/projects/42"
    assert current_pathname("/projects/42") == "/projects/42"
    assert current_pathname("https://app.com/#/projects/42?x=1") == "/projects/42"
    assert current_pathname("https://app.com/") == "/"
    assert current_pathname(None) == ""


def test_match_pattern():
    assert match_pattern("/projects/:projectId", "/projects/42") == {"projectId": "42"}
    assert match_pattern("/projects/:projectId", "/projects/42/settings") is None
    assert match_pattern("/:lang?/about", "/about") == {}
    assert match_pattern("/:lang?/about", "/fr/about") == {"lang": "fr"}


def test_fill_pattern():
    assert fill_pattern("/projects/:id/settings", "/projects/42/x", FillOptions({})) == "/projects/42/settings"
    assert fill_pattern("/projects/:id/settings", "/teams/5", FillOptions({})) is None
    assert fill_pattern("/:workspace/billing", "/settings", FillOptions({})) is None
    assert fill_pattern("/projects/:id/settings", "/projects/new", FillOptions({}, {"/projects/new"})) is None
    assert fill_pattern("/:lang?/about", "/", FillOptions({})) == "/about"
