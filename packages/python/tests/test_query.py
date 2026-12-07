import pytest

from spotter_sdk.answer import parse_history, parse_manifest, parse_observations
from spotter_sdk.types import ActionManifest
from tests.helpers import read_conformance_json


@pytest.mark.parametrize("case", read_conformance_json("query-cases.json"), ids=lambda c: c["name"])
def test_query_cases(case):
    body = case["body"]
    parsed = {
        "history": [turn.model_dump() for turn in parse_history(body.get("history"))],
        "actions": [a.model_dump(by_alias=True, exclude_unset=True) for a in parse_manifest(body.get("actions"))],
    }
    assert parsed == case["expected"]


def test_a_manifest_entry_is_an_action_manifest_with_only_its_five_fields():
    (entry,) = parse_manifest([{"name": "a", "description": "A", "page": "/x", "keywords": ["k"]}])
    assert (type(entry), set(entry.model_dump(exclude_unset=True))) == (ActionManifest, {"name", "description"})


def test_parse_observations_validates_caps_at_five_and_truncates_huge_payloads():
    huge = {"payload": "x" * 20_000}
    raw = [
        {"callId": "c1", "action": "list_projects", "args": {}, "ok": True, "status": 200, "data": huge},
        {"callId": 123, "action": "bad"},
        {"callId": "c_bool_status", "action": "a", "args": "not-dict", "ok": False, "status": True, "error": "e" * 600},
        *[{"callId": f"c{i + 2}", "action": "a", "args": {}, "ok": True, "status": 200} for i in range(6)],
    ]
    parsed = parse_observations(raw)
    assert len(parsed) == 5
    assert isinstance(parsed[0].data, str) and parsed[0].data.endswith("...(truncated)")
    assert (parsed[1].args, parsed[1].status, len(parsed[1].error or "")) == ({}, 0, 500)
    assert parse_observations("not a list") == []
