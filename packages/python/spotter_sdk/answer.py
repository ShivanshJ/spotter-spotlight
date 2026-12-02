"""The whole agent turn: view, summary, prompt, model call and response. Mirrors ``src/agent/answer.ts``."""

import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError

from .actions import runnable_actions
from .graph import Graph, Page, Param
from .llm_client import DEFAULT_MODEL
from .model import AgentRequest, ask_agent
from .prompt import build_agent_prompt
from .respond import RespondContext, Responded, respond
from .summary import summarize_view
from .text import cut_text
from .types import MAX_TURNS, ActionManifest, Turn
from .view import build_view

_MAX_TURN_CHARS = 2000
# A page can register anything; these keep its manifest from crowding the prompt.
_MAX_ACTIONS = 50
_MAX_ACTION_DESCRIPTION = 300
_MAX_PARAM_DESCRIPTION = 200
_ROLES = ("user", "assistant")


@dataclass
class AgentInput:
    query: str
    url: str | None = None
    history: list[Turn] = field(default_factory=list)
    actions: list[ActionManifest] = field(default_factory=list)
    allow: Callable[[Page], bool] | None = None
    model: str | None = None


def _is_turn(value: Any) -> bool:
    return isinstance(value, dict) and value.get("role") in _ROLES and isinstance(value.get("text"), str)


def parse_history(raw: Any) -> list[Turn]:
    """The server can't trust the client's history, so it trims again (same ``MAX_TURNS`` as the widget).
    It keeps the last turns before cutting text, and the kept turns start with a user turn."""
    if not isinstance(raw, list):
        return []
    kept = [t for t in raw if _is_turn(t)][-MAX_TURNS:]
    turns = [Turn(role=t["role"], text=cut_text(t["text"], _MAX_TURN_CHARS)) for t in kept]
    first_user = next((i for i, turn in enumerate(turns) if turn.role == "user"), None)
    return [] if first_user is None else turns[first_user:]


def _manifest_item(item: Any) -> ActionManifest | None:
    if not isinstance(item, dict):
        return None
    try:
        return ActionManifest.model_validate(item)
    except ValidationError:
        return None


def _capped_param(param: Param) -> Param:
    if param.description is None:
        return param
    return param.model_copy(update={"description": cut_text(param.description, _MAX_PARAM_DESCRIPTION)})


def _capped(action: ActionManifest) -> ActionManifest:
    update: dict[str, Any] = {"description": cut_text(action.description, _MAX_ACTION_DESCRIPTION)}
    if action.params is not None:
        update["params"] = {name: _capped_param(param) for name, param in action.params.items()}
    return action.model_copy(update=update)


def parse_manifest(raw: Any) -> list[ActionManifest]:
    """Each entry stands alone: a bad one is dropped and the rest are kept. Then the first 50 valid
    entries are kept, with their descriptions cut."""
    if not isinstance(raw, list):
        return []
    valid = [action for action in (_manifest_item(item) for item in raw) if action is not None]
    return [_capped(action) for action in valid[:_MAX_ACTIONS]]


async def answer_message(client: Any, graph: Graph, request: AgentInput) -> Responded:
    """The ``Responded`` dict plus ``latencyMs``, and ``path`` when the answer navigates."""
    started = time.monotonic()
    view = build_view(graph, request.url, request.allow)
    actions = runnable_actions(graph, request.actions)
    agent_request = AgentRequest(
        model=request.model or DEFAULT_MODEL,
        system=build_agent_prompt(summarize_view(view, actions)),
        history=request.history,
        message=request.query,
    )
    decision = await ask_agent(client, agent_request)
    context = RespondContext(view=view, query=request.query, actions=actions, file_actions=graph.actions)
    result = respond(decision, context)
    path = {"path": result["response"]["path"]} if result["response"]["type"] == "navigate" else {}
    return {**result, **path, "latencyMs": round((time.monotonic() - started) * 1000)}
