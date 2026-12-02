import json
from types import SimpleNamespace
from unittest.mock import AsyncMock


def fake_client(content, base_url=None):
    """An OpenAI-shaped client whose one call answers ``content`` (a dict is sent as JSON)."""
    text = json.dumps(content) if isinstance(content, dict) else content
    response = SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=text))])
    create = AsyncMock(return_value=response)
    return SimpleNamespace(base_url=base_url, chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
