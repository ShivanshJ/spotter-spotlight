"""A FastAPI route for the handler. The body is read as plain JSON, bounded, and checked by the handler,
so a malformed field is dropped the way the TypeScript endpoint drops it."""

import json
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from .proxy import Handler

MAX_BODY_BYTES = 64 * 1024


class _BadBody(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def _reject_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


async def _read_body(request: Request) -> Any:
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY_BYTES:
            raise _BadBody(413, "request too large")
        chunks.append(chunk)
    try:
        return json.loads(b"".join(chunks), parse_constant=_reject_constant)
    except ValueError as err:
        raise _BadBody(400, "request body is not JSON") from err


def create_spotter_router(handle: Handler, path: str = "/api/spotter") -> APIRouter:
    router = APIRouter()

    @router.post(path, response_model=None)
    async def spotter(request: Request) -> dict[str, Any] | JSONResponse:
        try:
            body = await _read_body(request)
        except _BadBody as err:
            return JSONResponse({"type": "error", "message": str(err)}, status_code=err.status)
        return await handle(body, request)

    return router
