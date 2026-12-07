"""The endpoint handler. Mirrors ``src/proxy/index.ts``."""

import asyncio
import inspect
import logging
import os
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from .analytics import AnalyticsHandler, SpotterEvent, ToolResultSummary, emit_event, noop_analytics
from .answer import AgentInput, answer_message, parse_history, parse_manifest, parse_observations
from .decide import NOT_FOUND
from .graph import Graph, Page, load_graph, parse_graph
from .llm_client import LLMConfig, create_llm_client
from .text import cut_text, trim_text
from .types import AgentQuery

ConfigSource = str | os.PathLike[str] | dict[str, Any] | Graph
Handler = Callable[..., Awaitable[dict[str, Any]]]
RouteFilter = Callable[[Page, Any], bool | Awaitable[bool]]

PROCESSING_FAILED = "Something went wrong. Please try again."
EMPTY_QUERY = "Ask me where to go or what to do."
_MAX_FIELD_CHARS = 2000
_MAX_ROLE_CHARS = 100
_MAX_LOG_MESSAGE_CHARS = 500


def _response_message(response: dict[str, Any]) -> str | None:
    msg = response.get("message")
    return cut_text(msg, _MAX_LOG_MESSAGE_CHARS) if isinstance(msg, str) and msg else None


def _summarize_tool_results(observations: list[Any]) -> list[ToolResultSummary]:
    out: list[ToolResultSummary] = []
    for obs in observations:
        summary: ToolResultSummary = {"action": obs.action, "ok": obs.ok, "status": obs.status}
        if obs.error:
            summary["error"] = cut_text(obs.error, _MAX_LOG_MESSAGE_CHARS)
        out.append(summary)
    return out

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


def _body_of(query: Any) -> dict[str, Any]:
    if isinstance(query, AgentQuery):
        return query.model_dump(by_alias=True, exclude_unset=True)
    return query if isinstance(query, dict) else {}


def _base_event(body: dict[str, Any]) -> SpotterEvent:
    event: SpotterEvent = {
        "type": "query",
        "query": _text(body.get("query"), _MAX_FIELD_CHARS),
        "responseType": "error",
        "url": _text(body.get("url"), _MAX_FIELD_CHARS),
    }
    role = body.get("role")
    if isinstance(role, str):
        event["role"] = cut_text(role, _MAX_ROLE_CHARS)
    return event


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _finished(event: SpotterEvent, fields: dict[str, Any]) -> SpotterEvent:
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

    async def handle(query: dict[str, Any] | AgentQuery, request: Any = None) -> dict[str, Any]:
        body = _body_of(query)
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
            response = answer["response"]
            fields = {k: answer.get(k) for k in ("latencyMs", "routePath", "actionName", "element", "offered", "error")}
            extra: dict[str, Any] = {}
            msg = _response_message(response)
            if msg:
                extra["message"] = msg
            if response["type"] == "answer" and response.get("message") == NOT_FOUND:
                extra["notFound"] = True
            if observations:
                extra["round"] = len(observations) + 1
                extra["toolResults"] = _summarize_tool_results(observations)
            await emit_event(analytics, _finished(event, {"responseType": response["type"], **fields, **extra}))
            return response
        except Exception as err:
            detail = str(err) or type(err).__name__
            _logger.error("Spotter: %s", detail, exc_info=True)
            await emit_event(analytics, _finished(event, {"responseType": "error", "error": detail}))
            return {"type": "error", "message": PROCESSING_FAILED}

    return handle
