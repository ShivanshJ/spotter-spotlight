import asyncio
import inspect
import json
import logging
import os
import threading
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, Literal

from typing_extensions import NotRequired, TypedDict

from .llm_client import TokenUsage
from .types import ActMode, DomStepReply

_logger = logging.getLogger("spotter_sdk")


class Offered(TypedDict, total=False):
    routePath: str
    actionName: str


class ToolResultSummary(TypedDict):
    action: str
    args: NotRequired[dict[str, Any]]
    ok: bool
    status: int
    bytes: NotRequired[int]
    dataPreview: NotRequired[str]
    error: NotRequired[str]


class QueryEvent(TypedDict):
    """One query line of the event log. Fields are only ever added."""

    type: Literal["query"]
    query: str
    responseType: Literal["navigate", "run", "call", "act", "offer", "answer", "unhandled", "error"]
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
    traceId: NotRequired[str]
    turnId: NotRequired[str]
    model: NotRequired[str]
    usage: NotRequired[TokenUsage]
    decision: NotRequired[Any]
    actionArgs: NotRequired[dict[str, Any]]
    requestUrl: NotRequired[str]


FlowLogEventName = Literal["flow_started", "flow_completed", "flow_step_failed", "flow_abandoned"]


class FlowLogEvent(TypedDict):
    """One widget flow event line of the event log."""

    type: Literal["flow"]
    event: FlowLogEventName
    url: str
    stepIndex: int
    totalSteps: int
    selector: NotRequired[str]
    reason: NotRequired[str]
    message: NotRequired[str]
    query: NotRequired[str]
    path: NotRequired[str]
    turnId: NotRequired[str]
    ts: NotRequired[str]


DomStepOp = Literal["click", "input", "select", "scroll", "find", "highlight", "done", "fail"]


class DomStepLogEvent(TypedDict):
    """One live DOM step line of the event log."""

    type: Literal["dom_step"]
    url: str
    goal: str
    mode: ActMode
    step: int
    op: DomStepOp
    index: NotRequired[int]
    reason: NotRequired[str]
    lastResult: NotRequired[str]
    message: NotRequired[str]
    reply: NotRequired[DomStepReply]
    traceId: NotRequired[str]
    turnId: NotRequired[str]
    latencyMs: int
    model: NotRequired[str]
    usage: NotRequired[TokenUsage]
    error: NotRequired[str]
    ts: NotRequired[str]


SpotterEvent = QueryEvent | FlowLogEvent | DomStepLogEvent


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
