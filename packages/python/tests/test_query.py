import pytest

from spotter_sdk.answer import parse_history, parse_manifest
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
