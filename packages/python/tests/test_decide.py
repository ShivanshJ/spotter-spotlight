import pytest

from spotter_sdk.decide import parse_decision
from tests.helpers import read_conformance_json


@pytest.mark.parametrize("case", read_conformance_json("decide-cases.json"), ids=lambda c: c["name"])
def test_decide_cases(case):
    assert parse_decision(case["raw"]) == case["expected"]


def test_missing_args_are_a_fresh_dict_each_time():
    first = parse_decision({"type": "do", "action": "a"})
    first["args"]["x"] = 1
    assert parse_decision({"type": "do", "action": "a"})["args"] == {}
