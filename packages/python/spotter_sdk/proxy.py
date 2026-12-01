import asyncio
import inspect
import logging
import os
import time
from collections.abc import Awaitable, Callable
from datetime import datetime, timezone
from typing import Any

from .analytics import AnalyticsHandler, SpotterEvent, emit_event, noop_analytics
from .llm_client import DEFAULT_MODEL, LLMConfig, create_llm_client, route_query
from .navigate_steps import build_navigate_steps
from .site_map import find_action_by_intent, find_route_by_path, load_config, summarize_config
from .types import Route, SpotterConfig, SpotterQuery
from .view import View, build_view

ConfigSource = str | os.PathLike[str] | dict[str, Any] | SpotterConfig
Handler = Callable[..., Awaitable[dict[str, Any]]]

RouteFilter = Callable[[Route, Any], bool | Awaitable[bool]]

_logger = logging.getLogger("spotter_sdk")


async def _resolve_config(source: ConfigSource) -> SpotterConfig:
    if isinstance(source, SpotterConfig):
        return source
    if isinstance(source, dict):
        return SpotterConfig.model_validate(source)
    return await asyncio.to_thread(load_config, source)


def _unhandled(query: str) -> dict[str, Any]:
    return {"type": "unhandled", "query": query}


def _navigate_response(view: View, query: str, result: dict[str, Any], decided: dict[str, Any]) -> dict[str, Any]:
    route = find_route_by_path(view.config, result.get("routePath"))
    if route is None:
        return _unhandled(query)
    action_name = result.get("actionName")
    decided["routePath"] = view.pattern_of.get(route.path, route.path)
    if any(action.name == action_name for action in route.actions or []):
        decided["actionName"] = action_name
    return {"type": "navigate", "steps": build_navigate_steps(view.config, route, action_name)}


def _action_response(config: SpotterConfig, query: str, result: dict[str, Any]) -> dict[str, Any]:
    action = find_action_by_intent(config, result.get("actionIntent"))
    if action is None:
        return _unhandled(query)
    return {"type": "answer", "content": f"Action available but not enabled on this plan: {action.endpoint}"}


def _build_response(
    config: SpotterConfig, view: View, query: str, result: dict[str, Any], decided: dict[str, Any]
) -> dict[str, Any]:
    kind = result.get("type")
    if kind == "navigate":
        return _navigate_response(view, query, result, decided)
    if kind == "action":
        return _action_response(config, query, result)
    return _unhandled(query)


def _base_event(query: str, url: str, role: str | None) -> SpotterEvent:
    event: SpotterEvent = {"type": "query", "query": query, "responseType": "error", "url": url}
    if role is not None:
        event["role"] = role
    return event


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


async def _allowed(
    config: SpotterConfig, route_filter: RouteFilter | None, request: Any
) -> Callable[[Route], bool] | None:
    if route_filter is None:
        return None
    allowed: set[int] = set()
    for route in config.routes:
        verdict = route_filter(route, request)
        if inspect.isawaitable(verdict):
            verdict = await verdict
        if verdict is True:
            allowed.add(id(route))
    return lambda route: id(route) in allowed


def create_spotter_proxy(
    *,
    config: ConfigSource,
    llm: LLMConfig,
    on_analytics: AnalyticsHandler | None = None,
    route_filter: RouteFilter | None = None,
) -> Handler:
    client = create_llm_client(llm)
    analytics = on_analytics or noop_analytics
    model = llm.model or DEFAULT_MODEL

    async def handle(query: dict[str, Any] | SpotterQuery, request: Any = None) -> dict[str, Any]:
        raw = query.model_dump(by_alias=True) if isinstance(query, SpotterQuery) else query
        event = _base_event(str(raw.get("query", "")), str(raw.get("url", "")), raw.get("role"))
        try:
            parsed = SpotterQuery.model_validate(query)
            resolved = await _resolve_config(config)
            allow = await _allowed(resolved, route_filter, request)
            started = time.monotonic()
            view = build_view(resolved, parsed.url, allow)
            result = await route_query(client, parsed.query, summarize_config(view.config), model)
            decided: dict[str, Any] = {}
            response = _build_response(resolved, view, parsed.query, result, decided)
            event["responseType"] = response["type"]
            event["ts"] = _now()
            event["latencyMs"] = round((time.monotonic() - started) * 1000)
            event.update(decided)  # type: ignore[typeddict-item]
            if result.get("error"):
                event["error"] = str(result["error"])
            await emit_event(analytics, event)
            return response
        except Exception as err:
            _logger.exception("spotter request failed")
            event["ts"] = _now()
            event["error"] = str(err) or type(err).__name__
            await emit_event(analytics, event)
            return {"type": "error", "message": "Spotter could not process this request"}

    return handle
