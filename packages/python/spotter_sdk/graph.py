"""The graph format. Mirrors ``src/graph/schema.ts`` and ``src/graph/load.ts``.

Models keep fields this version doesn't know (``extra='allow'``), as the TypeScript passthrough schemas do.
"""

import json
import re
from pathlib import Path
from typing import Annotated, Any, Literal, TypeVar

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictFloat, StrictInt, StrictStr, model_validator
from pydantic.alias_generators import to_camel

from .ids import IDENTIFIER, PATH, ROLE
from .js_json import js_stringify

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


class StrictModel(BaseModel):
    """Fields are read by their camelCase name only, and a Python name like ``hidden_reason`` is an error.
    A declared optional field may be left out but not set to null, as zod's ``.optional()`` rejects null.
    Unknown fields keep whatever they hold."""

    model_config = ConfigDict(alias_generator=to_camel, extra="allow", strict=True)

    @model_validator(mode="before")
    @classmethod
    def _reject_null_and_python_names(cls, raw: Any) -> Any:
        if isinstance(raw, dict):
            for name, info in cls.model_fields.items():
                if info.alias and info.alias != name and name in raw:
                    raise ValueError(f"{name}: use {info.alias}")
            nulls = [f.alias for f in cls.model_fields.values() if f.alias in raw and raw[f.alias] is None]
            if nulls:
                raise ValueError(f"{', '.join(nulls)} may be left out but not null")
        return raw


StrictModelT = TypeVar("StrictModelT", bound=StrictModel)


class Param(StrictModel):
    type: Literal["string", "number", "boolean"] | None = None
    enum: list[StrictStr | StrictInt | StrictFloat] | None = Field(default=None, min_length=1)
    description: str | None = None
    # The field a form action fills with this param.
    element: Identifier | None = None


class GraphElement(StrictModel):
    id: Identifier
    label: str
    role: Role | None = None
    selector: str | None = None
    description: str | None = None
    to: PathPattern | None = None
    opens: Identifier | None = None
    reveals: bool | None = None


class Source(StrictModel):
    file: str


class Page(StrictModel):
    path: PathPattern
    title: str | None = None
    description: str | None = None
    keywords: list[str] | None = None
    parent: PathPattern | None = None
    hidden: bool | None = None
    hidden_reason: str | None = None
    source: Source | None = None
    elements: list[GraphElement] | None = None


class Surface(StrictModel):
    id: Identifier
    description: str | None = None
    on: list[PathPattern] | None = None
    source: Source | None = None
    elements: list[GraphElement]


class GraphAction(StrictModel):
    name: Identifier
    description: str
    keywords: list[str] | None = None
    params: dict[Identifier, Param] | None = None
    required: list[Identifier] | None = None
    page: PathPattern | None = None
    element: Identifier | None = None
    confirm: bool | None = None
    # Kept as any string so a newer file still parses; only "click" and "form" are run.
    run: str | None = None


def presses_element(action: GraphAction) -> bool:
    """A click action presses its element; a form action fills its params' elements first, then presses it."""
    return action.run in ("click", "form")


class App(StrictModel):
    name: str | None = None
    description: str | None = None


class Graph(StrictModel):
    version: Literal["1"]
    app: App | None = None
    pages: list[Page]
    surfaces: list[Surface] = Field(default_factory=list)
    actions: list[GraphAction] = Field(default_factory=list)


def without(model: StrictModelT, field: str) -> StrictModelT:
    """A copy with the field left out, as if it was never set (setting it to None would print null)."""
    alias = type(model).model_fields[field].alias or field
    kept = {k: v for k, v in model.model_dump(by_alias=True, exclude_unset=True).items() if k != alias}
    return type(model).model_validate(kept)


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


def _reject_missing_elements(actions: list[GraphAction]) -> None:
    """A click or form action presses its element, and a form action fills each param's element."""
    for action in actions:
        if presses_element(action) and not action.element:
            raise ValueError(f'Action {action.name}: run "{action.run}" needs an element')
        params = (action.params or {}).items() if action.run == "form" else []
        fieldless = next((name for name, param in params if not param.element), None)
        if fieldless:
            raise ValueError(f"Action {action.name}: param {fieldless} needs an element")


def _version_text(raw: dict[str, Any] | list[Any]) -> str:
    """A JavaScript array is an object with no ``version``, so a list reads as ``(none)``."""
    if isinstance(raw, list) or "version" not in raw:
        return "(none)"
    return js_stringify(raw["version"])


def parse_graph(raw: Any) -> Graph:
    if isinstance(raw, dict) and "routes" in raw:
        raise ValueError(_OUTDATED)
    if isinstance(raw, list) or (isinstance(raw, dict) and raw.get("version") != "1"):
        raise ValueError(f"Unsupported graph version {_version_text(raw)}")
    if isinstance(raw, dict):
        # TypeScript's defaults count as set, so a parsed graph dumps them.
        raw = {**raw, "surfaces": raw.get("surfaces", []), "actions": raw.get("actions", [])}
    graph = Graph.model_validate(raw)
    _reject_parent_cycle(graph.pages)
    _reject_missing_elements(graph.actions)
    return graph


def load_graph(path: str | Path) -> Graph:
    return parse_graph(json.loads(Path(path).read_text(encoding="utf-8")))
