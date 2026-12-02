import pytest

from spotter_sdk.navigate_steps import build_navigate_steps
from spotter_sdk.site_map import find_route_by_path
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

