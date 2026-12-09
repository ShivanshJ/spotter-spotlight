"""Wire types. Mirrors ``src/agent/types.ts``."""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from typing_extensions import NotRequired, TypedDict

from .graph import HttpMethod, Identifier, Param, StrictModel

MAX_TURNS = 6
MAX_TOOL_ROUNDS = 5
MAX_DOM_STEPS = 6

FieldValue = str | int | float | bool
ActMode = Literal["do", "locate"]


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


class CallRequest(TypedDict):
    id: str
    action: str
    args: dict[str, FieldValue]
    method: HttpMethod
    url: str
    body: NotRequired[dict[str, Any]]
    headers: NotRequired[dict[str, str]]
    readOnly: bool
    after: NotRequired[str]
    message: NotRequired[str]


class CallReply(TypedDict):
    type: Literal["call"]
    calls: list[CallRequest]
    message: NotRequired[str]


class ActReply(TypedDict):
    type: Literal["act"]
    path: str
    goal: str
    mode: ActMode
    message: str
    breadcrumb: list[str]


class ToolObservation(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, strict=True)

    call_id: str
    action: str
    args: dict[str, Any] = Field(default_factory=dict)
    ok: bool
    status: int | float = 0
    data: Any = None
    error: str | None = None


class AgentQuery(StrictModel):
    """``history``, ``actions`` and ``observations`` stay raw: the endpoint drops a bad entry instead of failing."""

    query: str
    url: str
    session_token: str | None = None
    role: str | None = None
    history: list[Any] = Field(default_factory=list)
    actions: list[Any] = Field(default_factory=list)
    observations: list[Any] = Field(default_factory=list)


class DomSnapshot(TypedDict):
    title: str
    header: str
    content: str
    footer: str


DomStepRecordOp = Literal["click", "input", "select", "scroll"]


class DomStepRecord(TypedDict):
    op: DomStepRecordOp
    index: NotRequired[int]
    text: NotRequired[str]
    option: NotRequired[str]
    down: NotRequired[bool]
    reason: NotRequired[str]
    result: str


class DomStepRequest(TypedDict):
    type: Literal["dom_step"]
    goal: str
    mode: ActMode
    url: str
    state: DomSnapshot
    history: NotRequired[list[DomStepRecord]]


class DomStepClickReply(TypedDict):
    op: Literal["click"]
    index: int
    reason: NotRequired[str]
    doneAfter: NotRequired[bool]
    message: NotRequired[str]


class DomStepInputReply(TypedDict):
    op: Literal["input"]
    index: int
    text: str
    reason: NotRequired[str]
    doneAfter: NotRequired[bool]
    message: NotRequired[str]


class DomStepSelectReply(TypedDict):
    op: Literal["select"]
    index: int
    option: str
    reason: NotRequired[str]
    doneAfter: NotRequired[bool]
    message: NotRequired[str]


class DomStepScrollReply(TypedDict):
    op: Literal["scroll"]
    down: bool
    reason: NotRequired[str]


class DomStepHighlightReply(TypedDict):
    op: Literal["highlight"]
    index: int
    message: str


class DomStepDoneReply(TypedDict):
    op: Literal["done"]
    message: str


class DomStepFailReply(TypedDict):
    op: Literal["fail"]
    message: str


DomStepReply = (
    DomStepClickReply
    | DomStepInputReply
    | DomStepSelectReply
    | DomStepScrollReply
    | DomStepHighlightReply
    | DomStepDoneReply
    | DomStepFailReply
)
