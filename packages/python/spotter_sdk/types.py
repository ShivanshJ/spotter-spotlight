"""Wire types. Mirrors ``src/agent/types.ts``."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from .graph import GraphAction

MAX_TURNS = 6

# The browser's manifest entry: only name, description, params, required and confirm are read.
ActionManifest = GraphAction


class Turn(BaseModel):
    model_config = ConfigDict(strict=True)

    role: Literal["user", "assistant"]
    text: str


class AgentQuery(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

    query: str
    url: str
    session_token: str | None = None
    role: str | None = None
    history: list[Turn] = Field(default_factory=list)
    actions: list[ActionManifest] = Field(default_factory=list)
