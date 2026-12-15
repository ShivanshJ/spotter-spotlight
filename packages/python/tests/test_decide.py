import pytest

from spotter_sdk.decide import NOT_FOUND, parse_decision
from tests.helpers import read_conformance_json


@pytest.mark.parametrize("case", read_conformance_json("decide-cases.json"), ids=lambda c: c["name"])
def test_decide_cases(case):
    assert parse_decision(case["raw"]) == case["expected"]


def test_missing_args_are_a_fresh_dict_each_time():
    first = parse_decision({"type": "do", "action": "a"})
    first["args"]["x"] = 1
    assert parse_decision({"type": "do", "action": "a"})["args"] == {}


def test_parses_act_decision():
    parsed = parse_decision(
        {
            "type": "act",
            "page": "/rules",
            "goal": "Switch to dark mode",
            "mode": "do",
            "message": "Switching to dark mode.",
            "label": "Dark mode",
        }
    )
    assert parsed == {
        "type": "act",
        "page": "/rules",
        "goal": "Switch to dark mode",
        "mode": "do",
        "message": "Switching to dark mode.",
        "label": "Dark mode",
    }


def test_act_defaults_mode_caps_goal_and_validates_fields():
    assert parse_decision({"type": "act", "page": "/rules", "goal": f"  {'a' * 300}  "}) == {
        "type": "act",
        "page": "/rules",
        "goal": "a" * 240,
        "mode": "do",
    }
    assert parse_decision({"type": "act", "page": "/rules", "goal": "Find toggle", "mode": "locate"}) == {
        "type": "act",
        "page": "/rules",
        "goal": "Find toggle",
        "mode": "locate",
    }
    assert parse_decision({"type": "act", "page": "/rules"}) == {"type": "say", "message": NOT_FOUND}
    assert parse_decision({"type": "act", "goal": "Click button"}) == {"type": "say", "message": NOT_FOUND}
    choose = parse_decision(
        {
            "type": "choose",
            "message": "Which one?",
            "choices": [{"type": "act", "page": "/rules", "goal": "Toggle theme", "label": "Toggle theme"}],
        }
    )
    assert choose["choices"] == [
        {"type": "act", "page": "/rules", "goal": "Toggle theme", "mode": "do", "label": "Toggle theme"}
    ]


def test_choices_without_type_are_inferred_from_their_fields():
    choose = parse_decision(
        {
            "type": "choose",
            "message": "Which page?",
            "choices": [
                {"label": "Metrics", "page": "/metrics"},
                {"label": "Run", "action": "run_it"},
                {"label": "Toggle", "page": "/rules", "goal": "Toggle theme"},
            ],
        }
    )
    assert [c["type"] for c in choose["choices"]] == ["go", "do", "act"]
