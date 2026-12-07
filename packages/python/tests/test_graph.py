import pytest

from spotter_sdk.graph import is_read_only_action, parse_graph
from spotter_sdk.ids import claim_id, element_id, snake_case, words
from spotter_sdk.selector import parse_role_selector, role_selector
from spotter_sdk.text import cut_text
from tests.helpers import read_conformance_json


def test_parses_the_conformance_graph_and_keeps_unknown_fields():
    raw = read_conformance_json("graph.json")
    assert parse_graph(raw).model_dump(by_alias=True, exclude_unset=True) == raw


def test_keeps_x_fields_at_every_level():
    extended = parse_graph({"version": "1", "x-team": "a", "pages": [{"path": "/", "x-owner": "b"}]})
    dumped = extended.model_dump(by_alias=True)
    assert (dumped["x-team"], dumped["pages"][0]["x-owner"]) == ("a", "b")


def test_round_trips_camel_case_fields():
    graph = parse_graph({"version": "1", "pages": [{"path": "/", "hidden": True, "hiddenReason": "paywall"}]})
    assert graph.model_dump(by_alias=True, exclude_unset=True)["pages"][0]["hiddenReason"] == "paywall"


@pytest.mark.parametrize(
    ("raw", "message"),
    [({"version": 1, "pages": []}, "Unsupported graph version 1"),
     ({"version": "2", "pages": []}, 'Unsupported graph version "2"'),
     ({"version": 1.0, "pages": []}, "Unsupported graph version 1"),
     ({"version": [1e21], "pages": []}, "Unsupported graph version [1e+21]"),
     ({"pages": []}, "Unsupported graph version (none)"),
     ([], "Unsupported graph version (none)")],
)
def test_rejects_other_versions(raw, message):
    with pytest.raises(ValueError) as error:
        parse_graph(raw)
    assert str(error.value) == message


def test_rejects_a_parent_cycle():
    with pytest.raises(ValueError) as error:
        parse_graph({"version": "1", "pages": [{"path": "/a", "parent": "/b"}, {"path": "/b", "parent": "/a"}]})
    assert str(error.value) == "Parent cycle: /a → /b → /a"


def test_rejects_a_click_action_without_an_element():
    action = {"name": "log_out", "description": "Log out", "run": "click"}
    with pytest.raises(ValueError) as error:
        parse_graph({"version": "1", "pages": [], "actions": [action]})
    assert str(error.value) == 'Action log_out: run "click" needs an element'


@pytest.mark.parametrize(
    ("fields", "message"),
    [({"params": {}}, 'Action add_rule: run "form" needs an element'),
     ({"element": "save", "params": {"name": {"type": "string"}}}, "Action add_rule: param name needs an element")],
)
def test_rejects_a_form_action_without_its_submit_or_field_element(fields, message):
    action = {"name": "add_rule", "description": "Add a rule", "run": "form", **fields}
    with pytest.raises(ValueError) as error:
        parse_graph({"version": "1", "pages": [], "actions": [action]})
    assert str(error.value) == message


def test_rejects_an_unknown_run_kind():
    with pytest.raises(ValueError):
        parse_graph({"version": "1", "pages": [], "actions": [{"name": "a", "description": "A", "run": "submit"}]})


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


def test_role_selector_escapes_do_not_cross_line_terminators():
    assert parse_role_selector('role=button[name="a\\\nb"]') is None
    assert parse_role_selector('role=button[name="a\\\u2028b"]') is None


def test_rejects_null_on_a_declared_optional_field():
    with pytest.raises(ValueError, match="title may be left out but not null"):
        parse_graph({"version": "1", "pages": [{"path": "/", "title": None}]})


def test_rejects_python_names():
    with pytest.raises(ValueError, match="hidden_reason: use hiddenReason"):
        parse_graph({"version": "1", "pages": [{"path": "/", "hidden_reason": "paywall"}]})


def test_dumps_defaulted_surfaces_and_actions():
    dumped = parse_graph({"version": "1", "pages": []}).model_dump(by_alias=True, exclude_unset=True)
    assert dumped == {"version": "1", "pages": [], "surfaces": [], "actions": []}


def test_keeps_unknown_fields_set_to_null():
    raw = {"version": "1", "x-note": None, "pages": [{"path": "/", "x-owner": None}], "surfaces": [], "actions": []}
    assert parse_graph(raw).model_dump(by_alias=True, exclude_unset=True) == raw


def test_cut_text_counts_code_points():
    assert cut_text("a😀b", 2) == "a😀"
    assert cut_text("ab", 0) == ""


def test_parses_a_surface_source_file():
    surface = {"id": "left_nav", "on": ["/metrics"], "source": {"file": "src/LeftNav.tsx"}, "elements": []}
    graph = parse_graph({"version": "1", "pages": [], "surfaces": [surface]})
    assert graph.surfaces[0].source is not None and graph.surfaces[0].source.file == "src/LeftNav.tsx"


def test_rejects_a_surface_source_that_is_not_an_object():
    surface = {"id": "left_nav", "source": "src/LeftNav.tsx", "elements": []}
    with pytest.raises(ValueError):
        parse_graph({"version": "1", "pages": [], "surfaces": [surface]})


def test_parses_a_request_action_and_app_api_base_url():
    graph = parse_graph(
        {
            "version": "1",
            "app": {"name": "Acme", "apiBaseUrl": "https://api.acme.com"},
            "pages": [{"path": "/projects/:projectId"}],
            "actions": [
                {
                    "name": "get_project_details",
                    "description": "Get details for a project",
                    "run": "request",
                    "readOnly": True,
                    "returns": "Project details",
                    "page": "/projects/:projectId",
                    "params": {"project_id": {"type": "string"}},
                    "required": ["project_id"],
                    "request": {
                        "method": "GET",
                        "url": "/api/projects/details/{project_id}",
                        "headers": {"Accept": "application/json"},
                    },
                },
                {
                    "name": "sign_out",
                    "description": "Sign out",
                    "run": "request",
                    "request": {"method": "POST", "url": "/api/auth/logout", "after": "/login"},
                },
                {
                    "name": "refresh_session",
                    "description": "Refresh session",
                    "run": "request",
                    "request": {"method": "POST", "url": "/api/auth/refresh", "after": "reload"},
                },
            ],
        }
    )
    assert graph.app is not None and graph.app.api_base_url == "https://api.acme.com"
    details, sign_out, refresh = graph.actions
    assert details.request is not None and details.request.url == "/api/projects/details/{project_id}"
    assert sign_out.request is not None and sign_out.request.after == "/login"
    assert refresh.request is not None and refresh.request.after == "reload"
    assert (is_read_only_action(details), is_read_only_action(sign_out)) == (True, False)


def test_read_only_defaults_from_http_method():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [],
            "actions": [
                {
                    "name": "list_all",
                    "description": "List",
                    "run": "request",
                    "request": {"method": "GET", "url": "/a"},
                },
                {
                    "name": "force_write",
                    "description": "Write",
                    "run": "request",
                    "readOnly": False,
                    "request": {"method": "GET", "url": "/b"},
                },
            ],
        }
    )
    assert [is_read_only_action(a) for a in graph.actions] == [True, False]


@pytest.mark.parametrize(
    ("fields", "message"),
    [
        ({}, 'Action a: run "request" needs a request'),
        ({"request": {"method": "GET", "url": "/api/../secret"}}, 'Action a: request url cannot contain ".."'),
        (
            {"request": {"method": "GET", "url": "/api/projects/{project_id}"}},
            "Action a: request url param project_id is not in params",
        ),
        (
            {"request": {"method": "GET", "url": "/api/projects/{bad-id}"}},
            "Action a: request url param bad-id is not in params",
        ),
        (
            {"request": {"method": "GET", "url": "/api/projects", "query": {"q": "missing"}}},
            "Action a: request param missing is not in params",
        ),
        (
            {"request": {"method": "POST", "url": "/api/projects", "body": {"name": "missing"}}},
            "Action a: request param missing is not in params",
        ),
    ],
)
def test_rejects_invalid_request_action_config(fields, message):
    raw = {"version": "1", "pages": [], "actions": [{"name": "a", "description": "A", "run": "request", **fields}]}
    with pytest.raises(ValueError) as error:
        parse_graph(raw)
    assert str(error.value) == message


@pytest.mark.parametrize("bad_after", ["none", "//evil.com", "https://evil.com", "invalid"])
def test_rejects_invalid_request_after_target(bad_after):
    raw = {
        "version": "1",
        "pages": [],
        "actions": [
            {
                "name": "a",
                "description": "A",
                "run": "request",
                "request": {"method": "POST", "url": "/api/logout", "after": bad_after},
            }
        ],
    }
    with pytest.raises(ValueError):
        parse_graph(raw)
