import asyncio
import inspect
import json
import logging
import os
import threading
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Literal

from typing_extensions import NotRequired, TypedDict

_logger = logging.getLogger("spotter_sdk")


class Offered(TypedDict, total=False):
    routePath: str
    actionName: str


class ToolResultSummary(TypedDict):
    action: str
    ok: bool
    status: int
    error: NotRequired[str]


class SpotterEvent(TypedDict):
    """One line of the event log. Fields are only ever added."""

    type: Literal["query"]
    query: str
    responseType: Literal["navigate", "run", "call", "offer", "answer", "unhandled", "error"]
    url: str
    role: NotRequired[str]
    ts: NotRequired[str]
    latencyMs: NotRequired[int]
    message: NotRequired[str]
    notFound: NotRequired[bool]
    round: NotRequired[int]
    toolResults: NotRequired[list[ToolResultSummary]]
    routePath: NotRequired[str]
    actionName: NotRequired[str]
    element: NotRequired[str]
    offered: NotRequired[list[Offered]]
    error: NotRequired[str]


AnalyticsHandler = Callable[[SpotterEvent], Awaitable[None] | None]


def noop_analytics(event: SpotterEvent) -> None:
    return None


async def emit_event(handler: AnalyticsHandler, event: SpotterEvent) -> None:
    try:
        if inspect.iscoroutinefunction(handler):
            await handler(event)
            return
        outcome = await asyncio.to_thread(handler, event)
        if inspect.isawaitable(outcome):
            await outcome
    except Exception:
        _logger.exception("spotter analytics handler failed")


def ndjson_logger(path: str | os.PathLike[str]) -> AnalyticsHandler:
    target = Path(path)
    lock = threading.Lock()

    def write(event: SpotterEvent) -> None:
        line = json.dumps(event, ensure_ascii=False) + "\n"
        with lock:
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("a", encoding="utf-8") as f:
                f.write(line)

    return write
