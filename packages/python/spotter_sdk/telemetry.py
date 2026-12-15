"""Tracing helpers. Spans are no-ops until the host app registers an OpenTelemetry SDK. Mirrors ``src/telemetry.ts``."""

import json
import os
from typing import Any

from opentelemetry import trace

tracer = trace.get_tracer("spotter-sdk")


def trace_content() -> bool:
    """Prompts and replies carry the user's page content, so they are only recorded on request."""
    return os.environ.get("SPOTTER_TRACE_CONTENT") == "1"


def record_exchange(input_text: str, output: Any) -> None:
    """The request's input and the reply the widget got, on the active request span."""
    if trace_content():
        trace.get_current_span().set_attributes({"spotter.input": input_text, "spotter.output": json.dumps(output)})
