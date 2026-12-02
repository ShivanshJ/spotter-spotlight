import pytest

from spotter_sdk.paths import FillOptions, current_pathname, fill_pattern, match_pattern
from tests.helpers import read_conformance_json


@pytest.mark.parametrize(("url", "expected"), read_conformance_json("pathname-cases.json"))
def test_pathname_cases(url, expected):
    assert current_pathname(url) == expected


def test_no_url_has_no_pathname():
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
