"""The endpoint handler. Mirrors ``src/proxy/index.ts``."""

import asyncio
import hashlib
import inspect
import json
import logging
import math
import os
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from opentelemetry import trace

from .analytics import (
    AnalyticsHandler,
    DomStepLogEvent,
    FlowLogEvent,
    QueryEvent,
    SpotterEvent,
    ToolResultSummary,
    emit_event,
    noop_analytics,
)
from .answer import AgentInput, answer_message, parse_history, parse_manifest, parse_observations
from .decide import NOT_FOUND
from .dom_step import DomStepAnswer, DomStepInput, decide_dom_step, parse_dom_step_request
from .graph import Graph, Page, load_graph, parse_graph
from .llm_client import LLMConfig, create_llm_client
from .telemetry import record_exchange, tracer
from .text import cut_text, trim_text
from .types import AgentQuery, DomStepRequest

ConfigSource = str | os.PathLike[str] | dict[str, Any] | Graph
Handler = Callable[..., Awaitable[dict[str, Any]]]
RouteFilter = Callable[[Page, Any], bool | Awaitable[bool]]

PROCESSING_FAILED = "Something went wrong. Please try again."
EMPTY_QUERY = "Ask me where to go or what to do."
_MAX_FIELD_CHARS = 2000
_MAX_ROLE_CHARS = 100
_MAX_LOG_MESSAGE_CHARS = 500
_MAX_SELECTOR_CHARS = 500
_MAX_REASON_CHARS = 100
_MAX_PATH_CHARS = 500
_MAX_TURN_ID_CHARS = 64
_MAX_TOOL_DATA_PREVIEW_CHARS = 500
_MAX_TOOL_ARGS_CHARS = 500
_MAX_TOOL_ARG_VALUE_CHARS = 200
_FLOW_EVENTS = frozenset({"flow_started", "flow_completed", "flow_step_failed", "flow_abandoned"})


def _response_message(response: dict[str, Any]) -> str | None:
    msg = response.get("message")
    return cut_text(msg, _MAX_LOG_MESSAGE_CHARS) if isinstance(msg, str) and msg else None


def _action_args_of(response: dict[str, Any]) -> dict[str, Any] | None:
    if response.get("type") == "run":
        args = response.get("args")
        return args if isinstance(args, dict) else None
    if response.get("type") == "call":
        calls = response.get("calls")
        if isinstance(calls, list) and calls and isinstance(calls[0], dict):
            args = calls[0].get("args")
            return args if isinstance(args, dict) else None
    return None


def _request_url_of(response: dict[str, Any]) -> str | None:
    if response.get("type") != "call":
        return None
    calls = response.get("calls")
    if isinstance(calls, list) and calls and isinstance(calls[0], dict):
        method = calls[0].get("method")
        url = calls[0].get("url")
        if isinstance(method, str) and isinstance(url, str):
            return f"{method} {url}"
    return None


def _safe_json(value: Any) -> str | None:
    try:
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    except (TypeError, ValueError):
        return None


def _cap_tool_args(args: Any) -> dict[str, Any] | None:
    if not isinstance(args, dict) or not args:
        return None
    encoded = _safe_json(args)
    if encoded is None:
        return None
    if len(encoded) <= _MAX_TOOL_ARGS_CHARS:
        return args
    out: dict[str, Any] = {}
    used = 2
    for key, raw in args.items():
        value = cut_text(raw, _MAX_TOOL_ARG_VALUE_CHARS) if isinstance(raw, str) else raw
        piece = _safe_json({key: value})
        if piece is None or used + len(piece) > _MAX_TOOL_ARGS_CHARS:
            break
        out[key] = value
        used += len(piece)
    return out or None


def _summarize_tool_data(data: Any) -> tuple[int, str] | None:
    if data is None:
        return None
    encoded = data if isinstance(data, str) else _safe_json(data)
    if encoded is None:
        return None
    return len(encoded.encode("utf-8")), cut_text(encoded, _MAX_TOOL_DATA_PREVIEW_CHARS)


def _summarize_tool_results(observations: list[Any]) -> list[ToolResultSummary]:
    out: list[ToolResultSummary] = []
    for obs in observations:
        summary: ToolResultSummary = {"action": obs.action, "ok": obs.ok, "status": obs.status}
        capped_args = _cap_tool_args(obs.args)
        if capped_args is not None:
            summary["args"] = capped_args
        data_summary = _summarize_tool_data(obs.data)
        if data_summary is not None:
            summary["bytes"], summary["dataPreview"] = data_summary
        if obs.error:
            summary["error"] = cut_text(obs.error, _MAX_LOG_MESSAGE_CHARS)
        out.append(summary)
    return out


def _parse_turn_id(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    trimmed = trim_text(value)
    return cut_text(trimmed, _MAX_TURN_ID_CHARS) if trimmed else None


_logger = logging.getLogger("spotter_sdk")


class _GraphSource:
    """Reads the config once and reuses the graph. A failed read is not kept, so the next request retries."""

    def __init__(self, source: ConfigSource) -> None:
        self._source = source
        self._graph = source if isinstance(source, Graph) else None

    async def get(self) -> Graph:
        if self._graph is None:
            source = self._source
            if isinstance(source, dict):
                self._graph = parse_graph(source)
            else:
                self._graph = await asyncio.to_thread(load_graph, source)
        return self._graph


def _text(value: Any, limit: int) -> str:
    return cut_text(value, limit) if isinstance(value, str) else ""


def _optional_text(value: Any, limit: int) -> str | None:
    return cut_text(value, limit) if isinstance(value, str) and value else None


def _non_negative_int(value: Any) -> int:
    if not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value) and value >= 0:
        return int(value)
    return 0


def _body_of(query: Any) -> dict[str, Any]:
    if isinstance(query, AgentQuery):
        return query.model_dump(by_alias=True, exclude_unset=True)
    return query if isinstance(query, dict) else {}


def _parse_flow_event(body: dict[str, Any]) -> FlowLogEvent | None:
    event_name = body.get("event")
    if not isinstance(event_name, str) or event_name not in _FLOW_EVENTS:
        return None
    event: FlowLogEvent = {
        "type": "flow",
        "event": event_name,  # type: ignore[typeddict-item]
        "url": _text(body.get("url"), _MAX_FIELD_CHARS),
        "stepIndex": _non_negative_int(body.get("stepIndex")),
        "totalSteps": _non_negative_int(body.get("totalSteps")),
        "ts": _now(),
    }
    optional_fields = (
        ("selector", _MAX_SELECTOR_CHARS),
        ("reason", _MAX_REASON_CHARS),
        ("message", _MAX_LOG_MESSAGE_CHARS),
        ("query", _MAX_FIELD_CHARS),
        ("path", _MAX_PATH_CHARS),
    )
    for key, limit in optional_fields:
        value = _optional_text(body.get(key), limit)
        if value is not None:
            event[key] = value  # type: ignore[literal-required]
    turn_id = _parse_turn_id(body.get("turnId"))
    if turn_id is not None:
        event["turnId"] = turn_id
    return event


def _base_event(body: dict[str, Any]) -> QueryEvent:
    event: QueryEvent = {
        "type": "query",
        "query": _text(body.get("query"), _MAX_FIELD_CHARS),
        "responseType": "error",
        "url": _text(body.get("url"), _MAX_FIELD_CHARS),
        "traceId": str(uuid.uuid4()),
    }
    turn_id = _parse_turn_id(body.get("turnId"))
    if turn_id is not None:
        event["turnId"] = turn_id
    role = body.get("role")
    if isinstance(role, str):
        event["role"] = cut_text(role, _MAX_ROLE_CHARS)
    return event


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _graph_fingerprint(graph: Graph) -> str:
    payload = graph.model_dump_json(exclude_none=True).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:12]


def _with_graph_version(response: dict[str, Any], version: str) -> dict[str, Any]:
    if response.get("type") == "act":
        return {**response, "graphVersion": version}
    if response.get("type") == "offer":
        choices = [
            {**c, "reply": {**c["reply"], "graphVersion": version}} if c.get("reply", {}).get("type") == "act" else c
            for c in response.get("choices", [])
        ]
        return {**response, "choices": choices}
    return response


def _finished(event: QueryEvent, fields: dict[str, Any]) -> SpotterEvent:
    present = {k: v for k, v in fields.items() if v is not None}
    return {**event, "ts": _now(), **present}  # type: ignore[typeddict-item]


async def _allowed_pages(
    graph: Graph, route_filter: RouteFilter | None, request: Any
) -> Callable[[Page], bool] | None:
    """Only a literal ``True`` allows a page. A filter that raises fails the request closed."""
    if route_filter is None:
        return None
    allowed: set[str] = set()
    for page in graph.pages:
        verdict = route_filter(page, request)
        if inspect.isawaitable(verdict):
            verdict = await verdict
        if verdict is True:
            allowed.add(page.path)
    return lambda page: page.path in allowed


@dataclass(frozen=True)
class _DomStepRuntime:
    client: Any
    llm: LLMConfig
    analytics: AnalyticsHandler


def _build_dom_step_log_event(
    request: DomStepRequest, answer: DomStepAnswer, trace_id: str
) -> DomStepLogEvent:
    reply = answer["reply"]
    history = request.get("history") or []
    event: DomStepLogEvent = {
        "type": "dom_step",
        "url": request["url"],
        "goal": request["goal"],
        "mode": request["mode"],
        "step": len(history) + 1,
        "op": reply["op"],
        "reply": reply,
        "traceId": trace_id,
        "latencyMs": answer["latencyMs"],
        "model": answer["model"],
        "ts": _now(),
    }
    turn_id = request.get("turnId")
    if turn_id:
        event["turnId"] = turn_id
    if "index" in reply:
        event["index"] = reply["index"]
    reason = reply.get("reason")
    if isinstance(reason, str) and reason:
        event["reason"] = cut_text(reason, _MAX_LOG_MESSAGE_CHARS)
    if history:
        last_result = history[-1].get("result")
        if isinstance(last_result, str) and last_result:
            event["lastResult"] = cut_text(last_result, _MAX_LOG_MESSAGE_CHARS)
    message = _response_message(reply)
    if message:
        event["message"] = message
    usage = answer.get("usage")
    if usage is not None:
        event["usage"] = usage
    error = answer.get("error")
    if error:
        event["error"] = error
    return event


async def _handle_dom_step(body: dict[str, Any], runtime: _DomStepRuntime) -> dict[str, Any]:
    request = parse_dom_step_request(body)
    if request is None:
        return {"op": "fail", "message": "Invalid dom_step request"}
    trace_id = str(uuid.uuid4())
    answer = await decide_dom_step(
        runtime.client,
        DomStepInput(request=request, model=runtime.llm.model, timeout_ms=runtime.llm.timeout_ms),
    )
    trace.get_current_span().set_attributes({"spotter.trace_id": trace_id})
    await emit_event(runtime.analytics, _build_dom_step_log_event(request, answer, trace_id))
    record_exchange(request["goal"], answer["reply"])
    return dict(answer["reply"])


@dataclass(frozen=True)
class SpotterProxyOptions:
    config: ConfigSource
    llm: LLMConfig
    on_analytics: AnalyticsHandler | None = None
    route_filter: RouteFilter | None = None


def create_spotter_proxy(options: SpotterProxyOptions) -> Handler:
    llm, route_filter = options.llm, options.route_filter
    client = create_llm_client(llm)
    analytics = options.on_analytics or noop_analytics
    graphs = _GraphSource(options.config)
    dom_step_runtime = _DomStepRuntime(client=client, llm=llm, analytics=analytics)

    async def handle(query: dict[str, Any] | AgentQuery, request: Any = None) -> dict[str, Any]:
        body = _body_of(query)
        kind = body.get("type")
        with tracer.start_as_current_span(f"spotter.{kind if isinstance(kind, str) else 'query'}"):
            return await _handle_body(body, request)

    async def _handle_body(body: dict[str, Any], request: Any) -> dict[str, Any]:
        if body.get("type") == "flow":
            flow_event = _parse_flow_event(body)
            if flow_event is None:
                return {"ok": False, "error": "Invalid flow event"}
            await emit_event(analytics, flow_event)
            return {"ok": True}
        if body.get("type") == "dom_step":
            return await _handle_dom_step(body, dom_step_runtime)
        event = _base_event(body)
        if trim_text(event["query"]) == "":
            await emit_event(analytics, _finished(event, {"responseType": "answer"}))
            return {"type": "answer", "message": EMPTY_QUERY}
        try:
            graph = await graphs.get()
            observations = parse_observations(body.get("observations"))
            request_input = AgentInput(
                query=event["query"],
                url=event["url"],
                history=parse_history(body.get("history")),
                actions=parse_manifest(body.get("actions")),
                observations=observations,
                allow=await _allowed_pages(graph, route_filter, request),
                model=llm.model,
                timeout_ms=llm.timeout_ms,
            )
            answer = await answer_message(client, graph, request_input)
            response = _with_graph_version(answer["response"], _graph_fingerprint(graph))
            trace.get_current_span().set_attributes(
                {"spotter.trace_id": event["traceId"], "spotter.response_type": response["type"]}
            )
            answer_keys = (
                "latencyMs",
                "routePath",
                "actionName",
                "element",
                "offered",
                "error",
                "model",
                "usage",
                "decision",
            )
            fields = {k: answer.get(k) for k in answer_keys}
            extra: dict[str, Any] = {}
            msg = _response_message(response)
            if msg:
                extra["message"] = msg
            action_args = _action_args_of(response)
            if action_args is not None:
                extra["actionArgs"] = action_args
            request_url = _request_url_of(response)
            if request_url is not None:
                extra["requestUrl"] = request_url
            if response["type"] == "answer" and response.get("message") == NOT_FOUND:
                extra["notFound"] = True
            if observations:
                extra["round"] = len(observations) + 1
                extra["toolResults"] = _summarize_tool_results(observations)
            await emit_event(analytics, _finished(event, {"responseType": response["type"], **fields, **extra}))
            record_exchange(event["query"], response)
            return response
        except Exception as err:
            detail = str(err) or type(err).__name__
            _logger.error("Spotter: %s", detail, exc_info=True)
            await emit_event(analytics, _finished(event, {"responseType": "error", "error": detail}))
            return {"type": "error", "message": PROCESSING_FAILED}

    return handle
