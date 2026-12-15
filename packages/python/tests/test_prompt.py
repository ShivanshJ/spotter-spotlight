from spotter_sdk.prompt import build_agent_prompt
from tests.helpers import read_conformance_text


def test_prompt_matches_conformance():
    assert build_agent_prompt("- /a: A", "{}") == read_conformance_text("agent-prompt.txt")


def test_prompt_states_current_page_between_site_map_and_app_map():
    prompt = build_agent_prompt("- /rules: Rules", "{}", {"path": "/rules", "title": "Rules"})
    assert 'Site map:\n- /rules: Rules\n\nUser is on: /rules ("Rules")\n\nApp map:\n{}' in prompt
