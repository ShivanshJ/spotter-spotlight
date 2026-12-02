"""The graph format. Mirrors ``src/graph/schema.ts`` and ``src/graph/load.ts``.

Models keep fields this version doesn't know (``extra='allow'``), as the TypeScript passthrough schemas do.
"""

import json
import re
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictFloat, StrictInt, StrictStr
from pydantic.alias_generators import to_camel

from .ids import IDENTIFIER, PATH, ROLE

_OUTDATED = "This config was written by a pre-release of spotter-sdk. Re-run `spotter-sdk analyze` to regenerate it."


def _matching(pattern: re.Pattern[str]) -> AfterValidator:
    def check(value: str) -> str:
        if not pattern.fullmatch(value):
            raise ValueError(f"must match {pattern.pattern}")
        return value

    return AfterValidator(check)


Identifier = Annotated[str, _matching(IDENTIFIER)]
Role = Annotated[str, _matching(ROLE)]
PathPattern = Annotated[str, _matching(PATH)]


class _Model(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="allow", strict=True)


class Param(_Model):
    type: Literal["string", "number", "boolean"] | None = None
    enum: list[StrictStr | StrictInt | StrictFloat] | None = Field(default=None, min_length=1)
    description: str | None = None


class GraphElement(_Model):
    id: Identifier
    label: str
    role: Role | None = None
    selector: str | None = None
    description: str | None = None
    to: PathPattern | None = None
    opens: Identifier | None = None
    reveals: bool | None = None


class Source(_Model):
    file: str


class Page(_Model):
    path: PathPattern
    title: str | None = None
    description: str | None = None
    keywords: list[str] | None = None
    parent: PathPattern | None = None
    hidden: bool | None = None
    hidden_reason: str | None = None
    source: Source | None = None
    elements: list[GraphElement] | None = None


class Surface(_Model):
    id: Identifier
    description: str | None = None
    on: list[PathPattern] | None = None
    elements: list[GraphElement]


class GraphAction(_Model):
    name: Identifier
    description: str
    keywords: list[str] | None = None
    params: dict[Identifier, Param] | None = None
    required: list[Identifier] | None = None
    page: PathPattern | None = None
    element: Identifier | None = None
    confirm: bool | None = None


class App(_Model):
    name: str | None = None
    description: str | None = None


class Graph(_Model):
    version: Literal["1"]
    app: App | None = None
    pages: list[Page]
    surfaces: list[Surface] = Field(default_factory=list)
    actions: list[GraphAction] = Field(default_factory=list)


def _cycle_from(start: str, parent_of: dict[str, str]) -> list[str] | None:
    """Parents name pages by pattern path. A parent that names no page ends the chain."""
    walk = [start]
    nxt = parent_of.get(start)
    while nxt is not None and nxt != start and nxt not in walk:
        walk.append(nxt)
        nxt = parent_of.get(nxt)
    return [*walk, start] if nxt == start else None


def _reject_parent_cycle(pages: list[Page]) -> None:
    parent_of: dict[str, str] = {}
    for page in pages:
        if page.parent and page.path not in parent_of:
            parent_of[page.path] = page.parent
    for page in pages:
        cycle = _cycle_from(page.path, parent_of)
        if cycle:
            raise ValueError(f"Parent cycle: {' → '.join(cycle)}")


def _version_text(raw: dict[str, Any]) -> str:
    if "version" not in raw:
        return "(none)"
    return json.dumps(raw["version"], separators=(",", ":"), ensure_ascii=False)


def parse_graph(raw: Any) -> Graph:
    if isinstance(raw, dict) and "routes" in raw:
        raise ValueError(_OUTDATED)
    if isinstance(raw, dict) and raw.get("version") != "1":
        raise ValueError(f"Unsupported graph version {_version_text(raw)}")
    graph = Graph.model_validate(raw)
    _reject_parent_cycle(graph.pages)
    return graph


def load_graph(path: str | Path) -> Graph:
    return parse_graph(json.loads(Path(path).read_text(encoding="utf-8")))
