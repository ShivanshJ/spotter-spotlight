import pytest

from spotter_sdk.graph import parse_graph
from spotter_sdk.ids import claim_id, element_id, snake_case, words
from spotter_sdk.selector import parse_role_selector, role_selector
from tests.helpers import read_conformance_json


def test_parses_the_conformance_graph_and_keeps_unknown_fields():
    raw = read_conformance_json("graph.json")
    assert parse_graph(raw).model_dump(by_alias=True, exclude_none=True) == raw


def test_keeps_x_fields_at_every_level():
    extended = parse_graph({"version": "1", "x-team": "a", "pages": [{"path": "/", "x-owner": "b"}]})
    dumped = extended.model_dump(by_alias=True)
    assert (dumped["x-team"], dumped["pages"][0]["x-owner"]) == ("a", "b")


def test_round_trips_camel_case_fields():
    graph = parse_graph({"version": "1", "pages": [{"path": "/", "hidden": True, "hiddenReason": "paywall"}]})
    assert graph.model_dump(by_alias=True, exclude_none=True)["pages"][0]["hiddenReason"] == "paywall"


def test_rejects_a_pre_release_config():
    with pytest.raises(ValueError, match="Re-run `spotter-sdk analyze`"):
        parse_graph({"version": "1", "routes": [], "actions": []})


@pytest.mark.parametrize(
    ("raw", "message"),
    [({"version": 1, "pages": []}, "Unsupported graph version 1"),
     ({"version": "2", "pages": []}, 'Unsupported graph version "2"'),
     ({"pages": []}, "Unsupported graph version (none)")],
)
def test_rejects_other_versions(raw, message):
    with pytest.raises(ValueError) as error:
        parse_graph(raw)
    assert str(error.value) == message


def test_rejects_a_parent_cycle():
    with pytest.raises(ValueError) as error:
        parse_graph({"version": "1", "pages": [{"path": "/a", "parent": "/b"}, {"path": "/b", "parent": "/a"}]})
    assert str(error.value) == "Parent cycle: /a → /b → /a"


@pytest.mark.parametrize("bad", ["héllo", "a b", "a-b", "a\n"])
def test_rejects_identifiers_outside_ascii_word_characters(bad):
    with pytest.raises(ValueError):
        parse_graph({"version": "1", "pages": [{"path": "/", "elements": [{"id": bad, "label": "x"}]}]})


@pytest.mark.parametrize("bad", ["//host", "/\\host", "/a b", '/a"', "/a\n", "x", ""])
def test_rejects_unsafe_paths(bad):
    with pytest.raises(ValueError):
        parse_graph({"version": "1", "pages": [{"path": bad}]})


def test_accepts_non_ascii_paths():
    assert parse_graph({"version": "1", "pages": [{"path": "/café"}]}).pages[0].path == "/café"


def test_naming_helpers():
    assert snake_case("billingButton") == "billing_button"
    assert snake_case("Save & Close") == "save_close"
    assert words("themeToggle") == "Theme toggle"
    assert element_id("!!") == "control"


def test_claim_id_suffixes_taken_ids():
    taken = {"save"}
    assert (claim_id("save", taken), claim_id("save", taken)) == ("save_2", "save_3")


def test_role_selector_round_trips_escapes():
    selector = role_selector("button", 'Say "hi" \\ bye')
    assert parse_role_selector(selector) == ("button", 'Say "hi" \\ bye')
    assert parse_role_selector("#x") is None
