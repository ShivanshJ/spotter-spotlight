import pytest

from spotter_sdk.actions import runnable_actions
from spotter_sdk.answer import AgentInput, answer_message
from spotter_sdk.decide import NOT_FOUND
from spotter_sdk.graph import parse_graph
from spotter_sdk.retrieve import (
    MapSliceOptions,
    build_map_slice,
    build_site_map,
    retrieve_graph_slice,
    serialize_map_slice,
)
from spotter_sdk.types import ActionManifest, Turn
from spotter_sdk.view import build_view
from tests.fakes import fake_client
from tests.helpers import read_conformance_json


def _manifest(raw):
    return [ActionManifest.model_validate(m) for m in raw]


@pytest.mark.parametrize("case", read_conformance_json("retrieve-cases.json"), ids=lambda c: c["name"])
def test_retrieve_conformance_cases(case):
    raw_graph = case.get("graph") or read_conformance_json("graph.json")
    graph = parse_graph(raw_graph)
    deny = set(case.get("deny", []))
    view = build_view(graph, case.get("url"), (lambda p: p.path not in deny) if deny else None)
    actions = runnable_actions(view, _manifest(case.get("manifest", [])))
    assert retrieve_graph_slice(view, actions, [case["query"]]) == case["expected"]


def test_retrieve_rescues_controls_beyond_40_cap_and_strips_noise():
    filler = [{"id": f"item_{i}", "label": f"Item {i}", "role": "button"} for i in range(45)]
    graph = parse_graph(
        {
            "version": "1",
            "pages": [
                {
                    "path": "/settings/appearance",
                    "title": "Appearance",
                    "elements": [
                        *filler,
                        {
                            "id": "dark_theme",
                            "label": "Dark mode",
                            "role": "switch",
                            "selector": "#dark-theme",
                            "description": "Enable dark color scheme",
                        },
                    ],
                },
                {"path": "/puzzle", "title": "Tangram Fox Puzzle"},
            ],
        }
    )
    view = build_view(graph, "https://app.com/settings/appearance")
    result = retrieve_graph_slice(view, runnable_actions(view), ["dark mode"])
    assert result is not None
    assert [e["id"] for e in result["pages"][0]["elements"]] == ["dark_theme"]
    encoded = serialize_map_slice(result)
    assert "/puzzle" not in encoded
    assert '"selector":' not in encoded


@pytest.mark.asyncio
async def test_answer_message_sends_pruned_json_subgraph_and_raw_user_query():
    filler = [{"id": f"btn_{i}", "label": f"Option {i}", "role": "button"} for i in range(45)]
    dense_graph = parse_graph(
        {
            "version": "1",
            "pages": [
                {
                    "path": "/settings/appearance",
                    "title": "Appearance",
                    "elements": [
                        *filler,
                        {"id": "dark_theme", "label": "Dark mode", "role": "switch"},
                    ],
                }
            ],
        }
    )
    client = fake_client('{"type":"go","page":"/settings/appearance","element":"dark_theme"}')
    await answer_message(client, dense_graph, AgentInput(query="dark mode", url="https://app.com/settings/appearance"))
    sent_messages = client.chat.completions.create.call_args.kwargs["messages"]
    assert '"id":"dark_theme"' in sent_messages[0]["content"]
    assert '"id":"btn_0"' not in sent_messages[0]["content"]
    assert sent_messages[-1]["content"] == "dark mode"


@pytest.mark.asyncio
async def test_answer_message_falls_back_to_history_and_compact_index_on_zero_hits():
    pages = [
        {
            "path": f"/section-{i}",
            "title": "Billing" if i == 10 else f"Section {i}",
            "elements": [
                {"id": f"s{i}_btn_{j}", "label": f"Action {i}-{j}", "role": "button"} for j in range(6)
            ],
        }
        for i in range(15)
    ]
    pages[10]["elements"].append({"id": "download_invoices", "label": "Download invoices", "role": "button"})
    graph = parse_graph({"version": "1", "pages": pages})
    client = fake_client('{"type":"go","page":"/section-10","element":"download_invoices"}')
    await answer_message(
        client,
        graph,
        AgentInput(
            query="yes do that",
            url="https://app.com/section-0",
            history=[
                Turn(role="user", text="download invoices"),
                Turn(role="assistant", text="Did you mean Billing?"),
            ],
        ),
    )
    sent_messages = client.chat.completions.create.call_args.kwargs["messages"]
    assert '"id":"download_invoices"' in sent_messages[0]["content"]
    assert "s0_btn_0" not in sent_messages[0]["content"]

    view_a = build_view(graph, "https://app.com/section-0")
    view_b = build_view(graph, "https://app.com/section-5")
    json_a = serialize_map_slice(build_map_slice(view_a, runnable_actions(view_a), MapSliceOptions(query="hello")))
    json_b = serialize_map_slice(build_map_slice(view_b, runnable_actions(view_b), MapSliceOptions(query="hello")))
    assert "s0_btn_0" not in json_a
    assert json_a.split(',"current":')[0] == json_b.split(',"current":')[0]


def test_retrieve_prunes_weak_mode_matches_and_respond_resolves_dotted_surface_element():
    from spotter_sdk.respond import RespondContext, respond

    graph = parse_graph(
        {
            "version": "1",
            "pages": [{"path": "/rules", "title": "Rules"}],
            "surfaces": [
                {
                    "id": "policy_repositories_editor",
                    "on": ["/rules"],
                    "elements": [
                        {
                            "id": "write_button",
                            "label": "Write",
                            "role": "button",
                            "description": "Switch to write mode in the Markdown editor",
                        }
                    ],
                },
                {
                    "id": "repo_selector",
                    "on": ["/rules"],
                    "elements": [
                        {"id": "user_profile_button", "label": "Profile", "role": "button", "opens": "user_dropdown"},
                        {
                            "id": "visual_button",
                            "label": "Visual",
                            "role": "button",
                            "description": "Switch to visual mode",
                        },
                    ],
                },
                {
                    "id": "user_dropdown",
                    "elements": [{"id": "dark_button", "label": "Dark", "role": "button", "selector": "#menu-dark"}],
                },
            ],
        }
    )
    view = build_view(graph, "https://app.com/rules")
    result = retrieve_graph_slice(view, runnable_actions(view), ["switch to dark mode"])
    assert result is not None
    assert [s["id"] for s in result["surfaces"]] == ["repo_selector", "user_dropdown"]
    assert [e["id"] for e in result["surfaces"][0]["elements"]] == ["user_profile_button"]
    assert result["current"]["surfaces"] == ["repo_selector"]

    reply = respond(
        {"type": "go", "page": "/rules", "element": "user_dropdown.dark_button", "message": "Use Dark in menu."},
        RespondContext(view=view, query="switch to dark mode", actions=[], file_actions=[]),
    )
    assert reply["element"] == "dark_button"
    assert [s["selector"] for s in reply["response"]["steps"]] == ['role=button[name="Profile"]', "#menu-dark"]


_THEME_GRAPH = {
    "version": "1",
    "pages": [
        {
            "path": "/viewer",
            "title": "Viewer",
            "elements": [{"id": "theme_toggle", "label": "Light mode", "role": "button"}],
        },
        {"path": "/undo", "title": "Redo history", "description": "Review a change and its details"},
    ],
}


def _sent(client, call):
    return client.chat.completions.create.call_args_list[call].kwargs["messages"]


@pytest.mark.asyncio
async def test_the_model_can_search_the_whole_map_and_gives_up_after_two_searches():
    client = fake_client({"type": "search", "query": "light mode"})
    request = AgentInput(query="ligth mdoe", url="https://app.com/undo")
    answer = await answer_message(client, parse_graph(_THEME_GRAPH), request)
    assert "theme_toggle" not in _sent(client, 0)[0]["content"]
    assert '"id":"theme_toggle"' in _sent(client, 1)[-1]["content"]
    assert "Search limit reached" in _sent(client, 2)[-1]["content"]
    assert client.chat.completions.create.call_count == 3
    assert answer["response"] == {"type": "answer", "message": NOT_FOUND}


@pytest.mark.asyncio
async def test_a_follow_up_still_sees_the_control_asked_for_earlier():
    client = fake_client({"type": "off_topic"})
    history = [Turn(role="user", text="light mode"), Turn(role="assistant", text="Here it is.")]
    request = AgentInput(query="redo it, its not done", url="https://app.com/viewer", history=history)
    await answer_message(client, parse_graph(_THEME_GRAPH), request)
    assert '"id":"theme_toggle"' in _sent(client, 0)[0]["content"]
    assert client.chat.completions.create.call_count == 1


def test_site_map_outlines_pages_surfaces_and_actions_without_controls():
    graph = parse_graph(read_conformance_json("graph.json"))
    view = build_view(graph, "https://app.com/projects", lambda p: not p.path.startswith("/settings"))
    site_map = build_site_map(view, runnable_actions(view))
    assert {"- /projects: Projects", "- app_shell: Sidebar", "Actions: log_out"} <= set(site_map.split("\n"))
    assert "billing" not in site_map and "projects_link" not in site_map
