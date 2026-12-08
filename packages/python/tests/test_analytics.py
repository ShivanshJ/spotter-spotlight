import json
import logging
import threading

from spotter_sdk.analytics import emit_event

EVENT = {"type": "query", "query": "q", "responseType": "unhandled", "url": "https://app.com"}


async def test_runs_sync_handlers_off_the_event_loop():
    loop_thread = threading.get_ident()
    seen = []

    def handler(event):
        seen.append(threading.get_ident())

    await emit_event(handler, EVENT)
    assert len(seen) == 1
    assert seen[0] != loop_thread


async def test_awaits_async_handlers_inline():
    loop_thread = threading.get_ident()
    seen = []

    async def handler(event):
        seen.append((threading.get_ident(), event))

    await emit_event(handler, EVENT)
    assert seen == [(loop_thread, EVENT)]


async def test_awaits_awaitables_returned_by_sync_handlers():
    done = []

    async def inner():
        done.append(True)

    def handler(event):
        return inner()

    await emit_event(handler, EVENT)
    assert done == [True]


async def test_logs_and_swallows_sync_handler_failures(caplog):
    def handler(event):
        raise RuntimeError("disk full")

    with caplog.at_level(logging.ERROR, logger="spotter_sdk"):
        await emit_event(handler, EVENT)
    assert any(r.getMessage() == "spotter analytics handler failed" for r in caplog.records)


async def test_logs_and_swallows_async_handler_failures(caplog):
    async def handler(event):
        raise RuntimeError("disk full")

    with caplog.at_level(logging.ERROR, logger="spotter_sdk"):
        await emit_event(handler, EVENT)
    assert any(r.getMessage() == "spotter analytics handler failed" for r in caplog.records)


def test_ndjson_logger_appends_one_line_per_event(tmp_path):
    from spotter_sdk.analytics import ndjson_logger

    log = tmp_path / "logs" / "events.ndjson"
    write = ndjson_logger(log)
    write({"type": "query", "query": "café", "responseType": "unhandled", "url": "/"})
    write({"type": "query", "query": "b", "responseType": "navigate", "url": "/", "routePath": "/x"})
    write(
        {
            "type": "flow",
            "event": "flow_step_failed",
            "url": "https://app.com/x",
            "stepIndex": 0,
            "totalSteps": 1,
            "selector": "#missing",
        }
    )
    lines = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
    assert [line.get("query") for line in lines[:2]] == ["café", "b"]
    assert lines[2]["type"] == "flow"
    assert lines[2]["event"] == "flow_step_failed"
