"""Wire types. Mirrors ``src/agent/types.ts``."""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

from .graph import Identifier, Param, StrictModel

MAX_TURNS = 6


class ActionManifest(StrictModel):
    """An action the page registered. Only these fields are read; anything else the browser sends is dropped."""

    model_config = ConfigDict(extra="ignore")

    name: Identifier
    description: str
    params: dict[Identifier, Param] | None = None
    required: list[Identifier] | None = None
    confirm: bool | None = None


class Turn(BaseModel):
    model_config = ConfigDict(strict=True)

    role: Literal["user", "assistant"]
    text: str


class AgentQuery(BaseModel):
    """``history`` and ``actions`` stay raw: the endpoint drops a bad turn or entry instead of failing the query."""

    model_config = ConfigDict(alias_generator=to_camel)

    @model_validator(mode="before")
    @classmethod
    def _reject_python_names(cls, raw: Any) -> Any:
        if isinstance(raw, dict):
            for name, info in cls.model_fields.items():
                if info.alias and info.alias != name and name in raw:
                    raise ValueError(f"{name}: use {info.alias}")
        return raw

    query: str
    url: str
    session_token: str | None = None
    role: str | None = None
    history: list[Any] = Field(default_factory=list)
    actions: list[Any] = Field(default_factory=list)
