from typing import Any

import pytest

from spotter_sdk.actions import press_target, runnable_actions
from spotter_sdk.decide import NOT_FOUND, parse_decision
from spotter_sdk.graph import parse_graph
from spotter_sdk.js_json import js_stringify
from spotter_sdk.respond import MODEL_FAILED, MODEL_TIMED_OUT, RespondContext, check_args, format_model_error, respond
from spotter_sdk.types import ActionManifest, ToolObservation
from spotter_sdk.view import build_view
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))


def _sorted_keys(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _sorted_keys(value[k]) for k in sorted(value)}
    return [_sorted_keys(v) for v in value] if isinstance(value, list) else value


def _json_text(value: Any) -> str:
    """Compared as the JSON text JavaScript would print, so 1 and 1.0 are not the same answer."""
    return js_stringify(_sorted_keys(value))


@pytest.mark.parametrize("case", read_conformance_json("respond-cases.json"), ids=lambda c: c["name"])
def test_respond_cases(case):
    graph = parse_graph(case["graph"]) if "graph" in case else GRAPH
    view = build_view(graph, case.get("url"))
    manifest = [ActionManifest.model_validate(m) for m in case.get("manifest", [])]
    actions = runnable_actions(view, manifest)
    context = RespondContext(view=view, query=case["query"], actions=actions, file_actions=graph.actions)
    assert _json_text(respond(parse_decision(case["decision"]), context)) == _json_text(case["expected"])


def test_a_failed_model_call_is_an_error_with_the_cause_status_or_timeout():
    view = build_view(parse_graph({"version": "1", "pages": []}))
    context = RespondContext(view=view, query="x", actions=[], file_actions=[])
    assert respond({"type": "failed", "error": "400 bad"}, context) == {
        "response": {"type": "error", "message": "AI request failed: 400 bad"},
        "error": "400 bad",
    }
    assert respond({"type": "failed", "error": "400 invalid model", "status": 400}, context) == {
        "response": {"type": "error", "message": "AI request failed (400): invalid model"},
        "error": "400 invalid model",
    }
    assert respond({"type": "failed", "error": "LLM request timed out after 20s", "timedOut": True}, context) == {
        "response": {"type": "error", "message": MODEL_TIMED_OUT},
        "error": "LLM request timed out after 20s",
    }
    redacted = respond(
        {"type": "failed", "error": "Invalid key sk-1234567890abcdef and Bearer secret_tok", "status": 401}, context
    )
    assert redacted["response"] == {
        "type": "error",
        "message": "AI request failed (401): Invalid key [redacted] and [redacted]",
    }


def test_format_model_error_handles_status_only_blank_and_truncation():
    assert format_model_error({"type": "failed", "error": "400", "status": 400}) == "AI request failed (400)."
    assert format_model_error({"type": "failed", "error": "400: bad param", "status": 400}) == (
        "AI request failed (400): bad param"
    )
    assert format_model_error({"type": "failed", "error": "  \n\t  "}) == MODEL_FAILED
    assert format_model_error({"type": "failed", "error": "x" * 250}) == f"AI request failed: {'x' * 200}"


def _respond_in(view, decision):
    return respond(decision, RespondContext(view=view, query="x", actions=[], file_actions=[]))


def test_navigates_as_usual_when_the_user_is_on_a_page_the_view_leaves_out():
    decision = {"type": "go", "page": "/reports", "element": "add_rule_button"}
    responded = _respond_in(build_view(GRAPH, "https://app.com/alerts", lambda p: p.path != "/alerts"), decision)
    assert responded["routePath"] == "/reports"
    assert responded["response"]["message"] == "Taking you to Reports."


def test_navigates_as_usual_when_the_in_place_control_shares_its_id_with_another_control_on_the_page():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [
                {"path": "/a", "elements": [{"id": "add", "label": "Something else", "role": "button"}]},
                {"path": "/b", "elements": [{"id": "add", "label": "Add", "role": "button"}]},
            ],
            "surfaces": [{"id": "shell", "elements": [{"id": "add", "label": "Add", "role": "button"}]}],
        }
    )
    responded = _respond_in(build_view(graph, "https://app.com/a"), {"type": "go", "page": "/b", "element": "add"})
    assert responded["routePath"] == "/b"
    assert responded["response"]["message"] == "Taking you to B."


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (float("inf"), "Infinity"),
        (float("-inf"), "-Infinity"),
        (float("nan"), "NaN"),
        (10**400, "Infinity"),
        (1.0, "1"),
    ],
)
def test_numbers_become_text_as_javascript_writes_them(value, text):
    action = ActionManifest.model_validate({"name": "a", "description": "A", "params": {"s": {"type": "string"}}})
    assert check_args(action, {"s": value}).args == {"s": text}


def test_surface_id_fallback_resolves_single_locatable_control():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [{"path": "/metrics", "title": "Metrics"}],
            "surfaces": [
                {
                    "id": "filter_file_paths",
                    "on": ["/metrics"],
                    "elements": [{"id": "enter_regex", "label": "Enter regex pattern", "role": "textbox"}],
                }
            ],
        }
    )
    view = build_view(graph, "https://app.com/metrics")
    decision = {"type": "go", "page": "/metrics", "element": "filter_file_paths", "message": "Here's the regex input."}
    res = respond(decision, RespondContext(view=view, query="highlight", actions=[], file_actions=[]))
    assert res["routePath"] == "/metrics"
    assert res["element"] == "enter_regex"
    assert res["response"]["message"] == "Here's the regex input."
    assert res["response"]["steps"] == [
        {
            "selector": 'role=textbox[name="Enter regex pattern"]',
            "description": "Enter regex pattern",
            "interactionType": "none",
        }
    ]


def test_surface_id_fallback_does_not_resolve_multi_control_surface():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [{"path": "/metrics", "title": "Metrics"}],
            "surfaces": [
                {
                    "id": "toolbar",
                    "on": ["/metrics"],
                    "elements": [
                        {"id": "a", "label": "A", "role": "button"},
                        {"id": "b", "label": "B", "role": "button"},
                    ],
                }
            ],
        }
    )
    view = build_view(graph, "https://app.com/metrics")
    decision = {"type": "go", "page": "/metrics", "element": "toolbar", "message": "Here it is."}
    res = respond(decision, RespondContext(view=view, query="toolbar", actions=[], file_actions=[]))
    assert "element" not in res
    assert res["response"]["message"] == "You're already on Metrics."


def test_navigates_to_concrete_path_matching_allowed_dynamic_route():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [{"path": "/dashboard"}, {"path": "/projects/:projectId", "title": "Project"}],
            "actions": [
                {
                    "name": "list_projects",
                    "description": "List projects",
                    "run": "request",
                    "request": {"method": "GET", "url": "/api/projects"},
                }
            ],
        }
    )
    view = build_view(graph, "https://app.com/dashboard")
    decision = {"type": "go", "page": "/projects/proj_hindenburg", "message": "Opening Project Hindenburg."}
    ctx = RespondContext(view=view, query="open project", actions=graph.actions, file_actions=graph.actions)
    res = respond(decision, ctx)
    assert res["routePath"] == "/projects/:projectId"
    assert res["response"]["type"] == "navigate"
    assert res["response"]["path"] == "/projects/proj_hindenburg"
    assert res["response"]["message"] == "Opening Project Hindenburg."


def test_concrete_dynamic_go_rejected_when_route_is_denied():
    graph = parse_graph({"version": "1", "pages": [{"path": "/dashboard"}, {"path": "/projects/:projectId"}]})
    view = build_view(graph, "https://app.com/dashboard", lambda p: p.path != "/projects/:projectId")
    res = _respond_in(view, {"type": "go", "page": "/projects/proj_99"})
    assert res["response"]["type"] == "answer"


def _request_graph():
    return parse_graph(
        {
            "version": "1",
            "pages": [{"path": "/dashboard"}, {"path": "/projects/:projectId"}],
            "actions": [
                {
                    "name": "get_project_details",
                    "description": "Get details for a project",
                    "run": "request",
                    "readOnly": True,
                    "page": "/projects/:projectId",
                    "params": {
                        "project_id": {"type": "string"},
                        "verbose": {"type": "boolean"},
                    },
                    "required": ["project_id"],
                    "request": {"method": "GET", "url": "/api/projects/details/{project_id}"},
                },
                {
                    "name": "search_projects",
                    "description": "Search projects",
                    "run": "request",
                    "params": {"term": {"type": "string"}, "page": {"type": "number"}},
                    "request": {"method": "GET", "url": "/api/projects?active=1", "query": {"q": "term"}},
                },
                {
                    "name": "set_theme",
                    "description": "Set theme",
                    "run": "request",
                    "params": {"theme": {"type": "string", "enum": ["light", "dark"]}},
                    "required": ["theme"],
                    "request": {
                        "method": "PATCH",
                        "url": "/api/preferences",
                        "staticBody": {"source": "chat"},
                        "headers": {"X-App": "spotter"},
                    },
                },
                {
                    "name": "sign_out",
                    "description": "Sign out",
                    "run": "request",
                    "request": {"method": "POST", "url": "/api/auth/logout", "after": "reload"},
                },
                {
                    "name": "delete_project",
                    "description": "Delete a project",
                    "run": "request",
                    "confirm": True,
                    "params": {"project_id": {"type": "string"}},
                    "required": ["project_id"],
                    "request": {"method": "DELETE", "url": "/api/projects/{project_id}"},
                },
            ],
        }
    )


def test_request_get_builds_encoded_url_and_query():
    graph = _request_graph()
    view = build_view(graph, "https://app.com/dashboard")
    ctx = RespondContext(view=view, query="details", actions=graph.actions, file_actions=graph.actions)
    decision = {"type": "do", "action": "get_project_details", "args": {"project_id": "proj 1", "verbose": True}}
    res = respond(decision, ctx)
    assert res["actionName"] == "get_project_details"
    assert res["response"] == {
        "type": "call",
        "calls": [
            {
                "id": "call_1",
                "action": "get_project_details",
                "args": {"project_id": "proj 1", "verbose": True},
                "method": "GET",
                "url": "/api/projects/details/proj%201?verbose=true",
                "readOnly": True,
            }
        ],
    }


def test_request_get_appends_mapped_and_default_query_to_existing_query():
    graph = _request_graph()
    view = build_view(graph, "https://app.com/dashboard")
    ctx = RespondContext(view=view, query="search", actions=graph.actions, file_actions=graph.actions)
    res = respond({"type": "do", "action": "search_projects", "args": {"term": "a b", "page": 2}}, ctx)
    assert res["response"]["calls"][0]["url"] == "/api/projects?active=1&q=a+b&page=2"


def test_request_patch_merges_static_body_and_omits_absent_after():
    graph = _request_graph()
    view = build_view(graph, "https://app.com/dashboard")
    ctx = RespondContext(view=view, query="dark mode on", actions=graph.actions, file_actions=graph.actions)
    decision = {"type": "do", "action": "set_theme", "args": {"theme": "dark"}, "message": "Switching to dark mode."}
    res = respond(decision, ctx)
    assert res["response"] == {
        "type": "call",
        "message": "Switching to dark mode.",
        "calls": [
            {
                "id": "call_1",
                "action": "set_theme",
                "args": {"theme": "dark"},
                "method": "PATCH",
                "url": "/api/preferences",
                "body": {"source": "chat", "theme": "dark"},
                "headers": {"X-App": "spotter"},
                "readOnly": False,
                "message": "Switching to dark mode.",
            }
        ],
    }


def test_request_post_keeps_after_reload():
    graph = _request_graph()
    view = build_view(graph, "https://app.com/dashboard")
    ctx = RespondContext(view=view, query="sign out", actions=graph.actions, file_actions=graph.actions)
    res = respond({"type": "do", "action": "sign_out", "args": {}}, ctx)
    assert res["response"]["calls"][0]["after"] == "reload"


def test_request_confirm_wraps_call_reply_in_offer():
    graph = _request_graph()
    view = build_view(graph, "https://app.com/dashboard")
    ctx = RespondContext(view=view, query="delete p1", actions=graph.actions, file_actions=graph.actions)
    res = respond({"type": "do", "action": "delete_project", "args": {"project_id": "p1"}}, ctx)
    assert res["response"]["type"] == "offer"
    assert res["response"]["message"] == "Delete a project?"
    assert res["response"]["choices"][0]["label"] == "Yes"
    assert res["response"]["choices"][0]["reply"]["type"] == "call"
    assert res["response"]["choices"][0]["reply"]["calls"][0]["url"] == "/api/projects/p1"


@pytest.mark.parametrize("bad_id", [".", ".."])
def test_request_rejects_traversal_path_params(bad_id):
    graph = _request_graph()
    view = build_view(graph, "https://app.com/dashboard")
    ctx = RespondContext(view=view, query="hack", actions=graph.actions, file_actions=graph.actions)
    res = respond({"type": "do", "action": "get_project_details", "args": {"project_id": bad_id}}, ctx)
    assert res["response"]["type"] == "answer"


def test_request_stops_at_max_tool_rounds():
    graph = _request_graph()
    view = build_view(graph, "https://app.com/dashboard")
    observations = [
        ToolObservation(
            call_id=f"call_{i + 1}",
            action="get_project_details",
            args={"project_id": "p1"},
            ok=True,
            status=200,
        )
        for i in range(5)
    ]
    ctx = RespondContext(
        view=view, query="details", actions=graph.actions, file_actions=graph.actions, observations=observations
    )
    res = respond({"type": "do", "action": "get_project_details", "args": {"project_id": "p1"}}, ctx)
    assert res["response"]["type"] == "answer"
    assert "maximum number of lookups" in res["response"]["message"]


def test_choose_deduplicates_identical_call_choices():
    graph = _request_graph()
    view = build_view(graph, "https://app.com/dashboard")
    ctx = RespondContext(view=view, query="sign out", actions=graph.actions, file_actions=graph.actions)
    decision = {
        "type": "choose",
        "message": "Sign out?",
        "choices": [
            {"type": "do", "action": "sign_out", "args": {}, "label": "Sign out"},
            {"type": "do", "action": "sign_out", "args": {}, "label": "Log out"},
        ],
    }
    res = respond(decision, ctx)
    assert len(res["response"]["choices"]) == 1


def _shared_theme_graph():
    return parse_graph(
        {
            "version": "1",
            "pages": [
                {"path": "/rules", "title": "Rules"},
                {"path": "/integrations", "title": "Integrations"},
                {"path": "/other", "title": "Other"},
            ],
            "surfaces": [
                {
                    "id": "sidebar",
                    "on": ["/rules", "/integrations"],
                    "elements": [{"id": "dark_button", "label": "Dark", "role": "button"}],
                },
                {
                    "id": "navbar_ui",
                    "on": ["/integrations"],
                    "elements": [{"id": "dark_button", "label": "Dark", "role": "button"}],
                },
            ],
            "actions": [
                {"name": "dark_mode", "description": "Switch to dark mode", "element": "dark_button", "run": "click"}
            ],
        }
    )


def test_surface_press_target_allows_single_present_holder():
    graph = _shared_theme_graph()
    view = build_view(graph, "https://app.com/rules")
    target = press_target(view, graph.actions[0])
    assert target is not None
    assert target.located.surface is not None
    assert target.located.surface.id == "sidebar"
    assert target.page is None
    assert [a.name for a in runnable_actions(view)] == ["dark_mode"]


def test_surface_press_target_allows_multiple_direct_holders_with_same_selector():
    graph = _shared_theme_graph()
    view = build_view(graph, "https://app.com/integrations")
    target = press_target(view, graph.actions[0])
    assert target is not None
    assert target.located.surface is not None
    assert target.located.surface.id == "sidebar"
    assert [a.name for a in runnable_actions(view)] == ["dark_mode"]


def test_surface_press_target_rejects_when_no_holder_is_present():
    graph = _shared_theme_graph()
    view = build_view(graph, "https://app.com/other")
    assert press_target(view, graph.actions[0]) is None
    assert runnable_actions(view) == []


def test_surface_press_target_rejects_conflicting_selectors_on_same_page():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [{"path": "/integrations", "title": "Integrations"}],
            "surfaces": [
                {
                    "id": "sidebar",
                    "on": ["/integrations"],
                    "elements": [{"id": "action_btn", "label": "Save", "role": "button"}],
                },
                {
                    "id": "navbar_ui",
                    "on": ["/integrations"],
                    "elements": [{"id": "action_btn", "label": "Delete", "role": "button"}],
                },
            ],
            "actions": [{"name": "run_btn", "description": "Run", "element": "action_btn", "run": "click"}],
        }
    )
    view = build_view(graph, "https://app.com/integrations")
    assert press_target(view, graph.actions[0]) is None


def test_surface_press_target_rejects_opened_surfaces_even_with_identical_labels():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [
                {
                    "path": "/a",
                    "elements": [
                        {"id": "open_one", "label": "One", "role": "button", "opens": "menu_one"},
                        {"id": "open_two", "label": "Two", "role": "button", "opens": "menu_two"},
                    ],
                }
            ],
            "surfaces": [
                {"id": "menu_one", "elements": [{"id": "delete", "label": "Delete", "role": "menuitem"}]},
                {"id": "menu_two", "elements": [{"id": "delete", "label": "Delete", "role": "menuitem"}]},
            ],
            "actions": [{"name": "delete_item", "description": "Delete", "element": "delete", "run": "click"}],
        }
    )
    view = build_view(graph, "https://app.com/a")
    assert press_target(view, graph.actions[0]) is None


def test_do_falls_back_to_on_page_control_when_not_an_action():
    graph = parse_graph(
        {
            "version": "1",
            "pages": [{"path": "/rules", "title": "Rules"}],
            "surfaces": [
                {
                    "id": "sidebar",
                    "on": ["/rules"],
                    "elements": [{"id": "dark_button", "label": "Dark", "role": "button"}],
                }
            ],
        }
    )
    view = build_view(graph, "https://app.com/rules")
    ctx = RespondContext(view=view, query="switch to dark mode", actions=[], file_actions=[])
    res = respond(
        {"type": "do", "action": "dark_button", "args": {}, "message": "Use the Dark button in the sidebar."},
        ctx,
    )
    assert res["routePath"] == "/rules"
    assert res["element"] == "dark_button"
    assert res["response"] == {
        "type": "navigate",
        "message": "Use the Dark button in the sidebar.",
        "path": "/rules",
        "breadcrumb": ["Rules"],
        "steps": [{"selector": 'role=button[name="Dark"]', "description": "Dark", "interactionType": "none"}],
    }


def _act_graph():
    return parse_graph(
        {
            "version": "1",
            "pages": [
                {"path": "/rules", "title": "Rules"},
                {"path": "/settings", "title": "Settings"},
                {"path": "/settings/billing", "title": "Billing", "parent": "/settings"},
                {"path": "/projects/:projectId", "title": "Project"},
            ],
            "actions": [
                {
                    "name": "download_invoice",
                    "description": "Download invoice",
                    "run": "request",
                    "readOnly": True,
                    "page": "/settings/billing",
                    "params": {"invoice_id": {"type": "string"}},
                    "required": ["invoice_id"],
                    "request": {"method": "GET", "url": "/api/billing/invoices/{invoice_id}"},
                }
            ],
        }
    )


def test_act_resolves_to_act_reply_on_visible_page():
    graph = _act_graph()
    view = build_view(graph, "https://app.com/rules")
    decision = parse_decision(
        {
            "type": "act",
            "page": "/rules",
            "goal": "Switch to dark mode",
            "mode": "do",
            "message": "Switching to dark mode.",
        }
    )
    res = respond(decision, RespondContext(view=view, query="switch to dark mode", actions=[], file_actions=[]))
    assert res == {
        "routePath": "/rules",
        "response": {
            "type": "act",
            "path": "/rules",
            "goal": "Switch to dark mode",
            "mode": "do",
            "message": "Switching to dark mode.",
            "breadcrumb": ["Rules"],
        },
    }


def test_act_defaults_mode_and_rejects_hidden_denied_or_unknown_pages():
    graph = _act_graph()
    view = build_view(
        graph,
        "https://app.com/rules",
        lambda p: p.path not in ("/settings/billing", "/projects/:projectId"),
    )
    ctx = RespondContext(view=view, query="act", actions=[], file_actions=[])
    assert respond(parse_decision({"type": "act", "page": "/rules", "goal": "Toggle theme"}), ctx) == {
        "routePath": "/rules",
        "response": {
            "type": "act",
            "path": "/rules",
            "goal": "Toggle theme",
            "mode": "do",
            "message": "Toggle theme.",
            "breadcrumb": ["Rules"],
        },
    }
    assert respond(parse_decision({"type": "act", "page": "/settings/billing", "goal": "Open billing"}), ctx) == {
        "response": {"type": "answer", "message": NOT_FOUND}
    }
    assert respond(parse_decision({"type": "act", "page": "/unknown", "goal": "Click button"}), ctx) == {
        "response": {"type": "answer", "message": NOT_FOUND}
    }
    assert respond(parse_decision({"type": "act", "page": "/projects/p1", "goal": "Open drawer"}), ctx) == {
        "response": {"type": "answer", "message": NOT_FOUND}
    }


def test_act_resolves_dynamic_record_path():
    graph = _act_graph()
    view = build_view(graph, "https://app.com/rules")
    decision = parse_decision(
        {
            "type": "act",
            "page": "/projects/p1",
            "goal": "Open settings drawer",
            "mode": "do",
            "message": "Opening settings drawer on the project page.",
        }
    )
    res = respond(decision, RespondContext(view=view, query="open drawer", actions=[], file_actions=[]))
    assert res == {
        "routePath": "/projects/:projectId",
        "response": {
            "type": "act",
            "path": "/projects/p1",
            "pattern": "/projects/:projectId",
            "goal": "Open settings drawer",
            "mode": "do",
            "message": "Opening settings drawer on the project page.",
            "breadcrumb": ["Project"],
        },
    }


def test_act_deduplicates_choices_in_choose():
    graph = _act_graph()
    view = build_view(graph, "https://app.com/rules")
    decision = parse_decision(
        {
            "type": "choose",
            "message": "Which one?",
            "choices": [
                {"type": "act", "page": "/rules", "goal": "Switch to dark mode", "mode": "do", "label": "Switch now"},
                {"type": "act", "page": "/rules", "goal": "switch to dark mode", "mode": "do", "label": "Duplicate"},
                {"type": "act", "page": "/rules", "goal": "Switch to dark mode", "mode": "locate", "label": "Show me"},
            ],
        }
    )
    res = respond(decision, RespondContext(view=view, query="dark mode", actions=[], file_actions=[]))
    assert len(res["response"]["choices"]) == 2
    assert res["response"]["choices"][0]["reply"]["mode"] == "do"
    assert res["response"]["choices"][1]["reply"]["mode"] == "locate"


def test_request_action_on_another_page_resolves_directly_to_call_reply():
    graph = _act_graph()
    view = build_view(graph, "https://app.com/rules")
    actions = runnable_actions(view)
    ctx = RespondContext(view=view, query="download invoice inv_42", actions=actions, file_actions=graph.actions)
    decision = parse_decision(
        {"type": "do", "action": "download_invoice", "args": {"invoice_id": "inv_42"}, "message": "Fetching invoice."}
    )
    res = respond(decision, ctx)
    assert res["actionName"] == "download_invoice"
    assert res["response"] == {
        "type": "call",
        "message": "Fetching invoice.",
        "calls": [
            {
                "id": "call_1",
                "action": "download_invoice",
                "args": {"invoice_id": "inv_42"},
                "method": "GET",
                "url": "/api/billing/invoices/inv_42",
                "readOnly": True,
                "message": "Fetching invoice.",
            }
        ],
    }
