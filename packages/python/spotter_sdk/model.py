"""One model call that ends in a decision. Mirrors ``src/agent/model.ts``."""

import logging
from dataclasses import dataclass
from typing import Any

from .decide import Decision, parse_decision
from .llm_client import complete_json
from .types import Turn

_logger = logging.getLogger("spotter_sdk")


@dataclass
class AgentRequest:
    model: str
    system: str
    history: list[Turn]
    message: str


async def ask_agent(client: Any, request: AgentRequest) -> Decision:
    """Sends the history it is given; the endpoint trims it. A failure comes back as ``{"type": "failed"}``."""
    messages = [
        {"role": "system", "content": request.system},
        *({"role": turn.role, "content": turn.text} for turn in request.history),
        {"role": "user", "content": request.message},
    ]
    try:
        return parse_decision(await complete_json(client, model=request.model, messages=messages))
    except Exception as err:
        _logger.warning("spotter model call failed", exc_info=True)
        return {"type": "failed", "error": str(err) or type(err).__name__}
