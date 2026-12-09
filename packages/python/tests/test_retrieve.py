import pytest

from spotter_sdk.actions import runnable_actions
from spotter_sdk.answer import AgentInput, answer_message
from spotter_sdk.graph import parse_graph
from spotter_sdk.retrieve import format_graph_slice, retrieve_graph_slice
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
    assert retrieve_graph_slice(view, actions, case["query"]) == case["expected"]


def test_retrieve_rescues_controls_beyond_40_cap():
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
                            "description": "Enable dark color scheme",
                        },
                    ],
                }
            ],
        }
    )
    view = build_view(graph, "https://app.com/settings/appearance")
    result = retrieve_graph_slice(view, runnable_actions(view), "dark mode")
    assert [c["id"] for c in result["matches"][0]["controls"]] == ["dark_theme"]
    assert format_graph_slice({"matches": [], "actions": []}) == ""


@pytest.mark.asyncio
async def test_answer_message_attaches_slice_on_truncated_and_large_graphs():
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
    assert sent_messages[0]["content"].endswith('User is on: /settings/appearance "Appearance"')
    assert '"id":"dark_theme"' in sent_messages[-1]["content"]
    assert "User request:\ndark mode" in sent_messages[-1]["content"]


@pytest.mark.asyncio
async def test_answer_message_uses_compact_index_and_history_fallback_on_large_graph():
    pages = [
        {
            "path": f"/section-{i}",
            "title": "Billing" if i == 10 else f"Section {i}",
            "elements": [
                {"id": f"s{i}_btn_{j}", "label": f"Action {i}-{j}", "role": "button"} for j in range(6)
            ],
        }
        for i in range(30)
    ]
    pages[10]["elements"].append({"id": "download_invoices", "label": "Download invoices", "role": "button"})
    large_graph = parse_graph({"version": "1", "pages": pages})
    client = fake_client('{"type":"go","page":"/section-10","element":"download_invoices"}')
    await answer_message(
        client,
        large_graph,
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
    assert "s0_btn_0" not in sent_messages[0]["content"]
    assert '/section-10: "Billing"' in sent_messages[0]["content"]
    assert '"id":"download_invoices"' in sent_messages[-1]["content"]
