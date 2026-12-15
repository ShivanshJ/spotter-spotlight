"""The whole agent turn: view, map slice, prompt, model call and response. Mirrors ``src/agent/answer.ts``."""

import math
import time
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from typing import Any

from pydantic import ValidationError

from .actions import runnable_actions
from .graph import Graph, Page, Param
from .js_json import js_stringify
from .llm_client import DEFAULT_MODEL, TokenUsage
from .model import AgentCallResult, AgentRequest, MapSearch, ask_agent_detailed
from .prompt import build_agent_prompt
from .respond import RespondContext, respond
from .retrieve import MapSliceOptions, build_map_slice, build_site_map, retrieve_graph_slice, serialize_map_slice
from .telemetry import tracer
from .text import cut_text
from .types import MAX_MAP_SEARCHES, MAX_TOOL_ROUNDS, MAX_TURNS, ActionManifest, ToolObservation, Turn
from .view import build_view

_MAX_TURN_CHARS = 2000
_MAX_OBSERVATION_CHARS = 16_000
_MAX_CALL_ID_CHARS = 64
_MAX_ACTION_NAME_CHARS = 100
_MAX_ERROR_CHARS = 500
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
    observations: list[ToolObservation] = field(default_factory=list)
    allow: Callable[[Page], bool] | None = None
    model: str | None = None
    timeout_ms: int | None = None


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


def _is_finite_number(value: Any) -> bool:
    return not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)


def _cap_data(data: Any) -> Any:
    if data is None:
        return None
    try:
        encoded = js_stringify(data)
    except TypeError:
        return None
    if len(encoded) <= _MAX_OBSERVATION_CHARS:
        return data
    return cut_text(encoded, _MAX_OBSERVATION_CHARS) + "...(truncated)"


def _parse_observation(raw: Any) -> ToolObservation | None:
    if not isinstance(raw, dict):
        return None
    call_id = raw.get("callId")
    action = raw.get("action")
    ok = raw.get("ok")
    if not isinstance(call_id, str) or not isinstance(action, str) or not isinstance(ok, bool):
        return None
    raw_status = raw.get("status")
    status = raw_status if _is_finite_number(raw_status) else 0
    raw_args = raw.get("args")
    args = raw_args if isinstance(raw_args, dict) else {}
    data = _cap_data(raw.get("data")) if "data" in raw else None
    raw_error = raw.get("error")
    error = cut_text(raw_error, _MAX_ERROR_CHARS) if isinstance(raw_error, str) and raw_error else None
    return ToolObservation(
        call_id=cut_text(call_id, _MAX_CALL_ID_CHARS),
        action=cut_text(action, _MAX_ACTION_NAME_CHARS),
        args=args,
        ok=ok,
        status=status,
        data=data,
        error=error,
    )


def parse_observations(raw: Any) -> list[ToolObservation]:
    if not isinstance(raw, list):
        return []
    valid = [obs for obs in (_parse_observation(item) for item in raw) if obs is not None]
    return valid[:MAX_TOOL_ROUNDS]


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


def _add_usage(total: TokenUsage | None, more: TokenUsage | None) -> TokenUsage | None:
    if total is None or more is None:
        return total or more
    summed: Any = {key: total.get(key, 0) + more.get(key, 0) for key in {**total, **more}}
    return summed


async def _ask_agent_with_search(
    client: Any, request: AgentRequest, search_map: Callable[[str], str | None]
) -> AgentCallResult:
    """Lets the model search the map in its own words before it decides."""
    searches: list[MapSearch] = []
    usage: TokenUsage | None = None
    while True:
        result = await ask_agent_detailed(client, replace(request, searches=searches))
        usage = _add_usage(usage, result.usage)
        decision: Any = result.decision
        if decision["type"] != "search" or len(searches) >= MAX_MAP_SEARCHES:
            return AgentCallResult(decision=decision, usage=usage)
        searches = [*searches, MapSearch(decision["query"], search_map(decision["query"]))]


async def answer_message(client: Any, graph: Graph, request: AgentInput) -> dict[str, Any]:
    """The ``Responded`` dict plus ``latencyMs``, ``model``, optional ``usage``/``decision``, and ``path``."""
    started = time.monotonic()
    model = request.model or DEFAULT_MODEL
    view = build_view(graph, request.url, request.allow)
    actions = runnable_actions(view, request.actions)
    with tracer.start_as_current_span("spotter.retrieve") as span:
        graph_slice = build_map_slice(
            view,
            actions,
            MapSliceOptions(query=request.query, history=request.history, observations=request.observations),
        )
        system = build_agent_prompt(
            build_site_map(view, actions),
            serialize_map_slice(graph_slice),
            graph_slice.get("current"),
        )
        span.set_attributes(
            {
                "spotter.map.pages": len(graph_slice["pages"]),
                "spotter.map.pages_total": len(view.graph.pages),
                "spotter.map.surfaces": len(graph_slice["surfaces"]),
                "spotter.map.actions": len(graph_slice["actions"]),
                "spotter.map.actions_total": len(actions),
                "spotter.prompt.chars": len(system),
            }
        )
    agent_request = AgentRequest(
        model=model,
        system=system,
        history=request.history,
        message=request.query,
        observations=request.observations,
        timeout_ms=request.timeout_ms,
    )

    def search_map(query: str) -> str | None:
        found = retrieve_graph_slice(view, actions, [query])
        return None if found is None else serialize_map_slice(found)

    call_result = await _ask_agent_with_search(client, agent_request, search_map)
    decision = call_result.decision
    context = RespondContext(
        view=view,
        query=request.query,
        actions=actions,
        file_actions=graph.actions,
        observations=request.observations,
    )
    result = respond(decision, context)
    extra: dict[str, Any] = {"model": model, "latencyMs": round((time.monotonic() - started) * 1000)}
    if result["response"]["type"] in ("navigate", "act"):
        extra["path"] = result["response"]["path"]
    if call_result.usage is not None:
        extra["usage"] = call_result.usage
    if decision["type"] != "failed":
        extra["decision"] = decision
    return {**result, **extra}
