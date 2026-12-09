"""A FastAPI route for the handler. The body is read as plain JSON, bounded, and checked by the handler,
so a malformed field is dropped the way the TypeScript endpoint drops it."""

import codecs
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from .js_json import parse_js_json
from .proxy import Handler

MAX_BODY_BYTES = 64 * 1024
_NOT_JSON = "request body is not JSON"


class _BadBody(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


async def _read_body(request: Request) -> Any:
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            raise _BadBody(413, "request too large")
        chunks.append(chunk)
    raw = b"".join(chunks)
    # json.loads would skip a BOM on bytes; JSON.parse in the TypeScript endpoint rejects it.
    if raw.startswith(codecs.BOM_UTF8):
        raise _BadBody(400, _NOT_JSON)
    try:
        return parse_js_json(raw.decode("utf-8"))
    except ValueError as err:
        raise _BadBody(400, _NOT_JSON) from err


def _status_for(reply: dict[str, Any]) -> int:
    if reply == {"ok": False, "error": "Invalid flow event"}:
        return 400
    if reply == {"op": "fail", "message": "Invalid dom_step request"}:
        return 400
    return 200


def create_spotter_router(handle: Handler, path: str = "/api/spotter") -> APIRouter:
    router = APIRouter()

    @router.post(path, response_model=None)
    async def spotter(request: Request) -> dict[str, Any] | JSONResponse:
        try:
            body = await _read_body(request)
        except _BadBody as err:
            return JSONResponse({"type": "error", "message": str(err)}, status_code=err.status)
        reply = await handle(body, request)
        status = _status_for(reply)
        if status != 200:
            return JSONResponse(reply, status_code=status)
        return reply

    return router
