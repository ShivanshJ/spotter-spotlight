from spotter_sdk.prompt import build_agent_prompt
from tests.helpers import read_conformance_text


def test_prompt_matches_conformance():
    assert build_agent_prompt("- /a: A", "{}") == read_conformance_text("agent-prompt.txt")
