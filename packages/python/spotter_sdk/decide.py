"""Reading the model's decision. Mirrors ``src/agent/decide.ts``; ``conformance/decide-cases.json`` pins it.

Only the shape is checked here, never the view. A decision is a dict with the TypeScript ``Decision`` keys,
and optional keys are left out rather than set to ``None``.
"""

from typing import Any

from .text import cut_text, trim_text

NOT_FOUND = "I couldn't find that in my map of this app, so I can't take you there."

_MAX_LABEL = 60
_MAX_MESSAGE = 240
_MAX_GOAL = 240
_MAX_SEARCH = 240

Decision = dict[str, Any]


def _text(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    return trim_text(value) or None


def _label_of(raw: dict[str, Any]) -> dict[str, str]:
    label = _text(raw.get("label"))
    return {"label": cut_text(label, _MAX_LABEL)} if label else {}


def _message_of(raw: dict[str, Any]) -> dict[str, str]:
    message = _text(raw.get("message"))
    return {"message": cut_text(message, _MAX_MESSAGE)} if message else {}


def _go_of(raw: dict[str, Any]) -> Decision | None:
    page = _text(raw.get("page"))
    if not page:
        return None
    element = _text(raw.get("element"))
    return {
        "type": "go",
        "page": page,
        **({"element": element} if element else {}),
        **_label_of(raw),
        **_message_of(raw),
    }


def _do_of(raw: dict[str, Any]) -> Decision | None:
    action = _text(raw.get("action"))
    if not action:
        return None
    args = raw.get("args")
    return {
        "type": "do",
        "action": action,
        "args": args if isinstance(args, dict) else {},
        **_label_of(raw),
        **_message_of(raw),
    }


def _act_of(raw: dict[str, Any]) -> Decision | None:
    page = _text(raw.get("page"))
    goal = _text(raw.get("goal"))
    if not page or not goal:
        return None
    mode = "locate" if _text(raw.get("mode")) == "locate" else "do"
    return {
        "type": "act",
        "page": page,
        "goal": cut_text(goal, _MAX_GOAL),
        "mode": mode,
        **_label_of(raw),
        **_message_of(raw),
    }


def _say_of(raw: dict[str, Any]) -> Decision | None:
    message = _text(raw.get("message"))
    return {"type": "say", "message": message} if message else None


def _search_of(raw: dict[str, Any]) -> Decision | None:
    query = _text(raw.get("query"))
    return {"type": "search", "query": cut_text(query, _MAX_SEARCH)} if query else None


def _choice_kind_of(raw: dict[str, Any]) -> Any:
    if raw.get("type"):
        return raw["type"]
    if raw.get("action"):
        return "do"
    return "act" if raw.get("goal") else "go"


def _choice_of(raw: Any) -> Decision | None:
    if not isinstance(raw, dict):
        return None
    kind = _choice_kind_of(raw)
    if kind == "go":
        return _go_of(raw)
    if kind == "do":
        return _do_of(raw)
    return _act_of(raw) if kind == "act" else None


def _choose_of(raw: dict[str, Any]) -> Decision:
    listed = raw.get("choices")
    choices = [c for c in (_choice_of(item) for item in (listed if isinstance(listed, list) else [])) if c is not None]
    return {"type": "choose", "message": _text(raw.get("message")) or "Which one?", "choices": choices}


def _inferred_decision_of(raw: dict[str, Any]) -> Decision | None:
    if isinstance(raw.get("choices"), list):
        message = _text(raw.get("message")) or _text(raw.get("choose"))
        return _choose_of({**raw, "message": message})
    say = _text(raw.get("say"))
    return {"type": "say", "message": say} if say else None


def _decision_of(raw: dict[str, Any]) -> Decision | None:
    kind = raw.get("type")
    if kind == "go":
        return _go_of(raw)
    if kind == "do":
        return _do_of(raw)
    if kind == "act":
        return _act_of(raw)
    if kind == "choose":
        return _choose_of(raw)
    if kind == "search":
        return _search_of(raw)
    if kind == "say":
        return _say_of(raw)
    if kind == "off_topic":
        return {"type": "off_topic"}
    return _inferred_decision_of(raw)


def parse_decision(raw: Any) -> Decision:
    record = raw if isinstance(raw, dict) else {}
    return _decision_of(record) or {"type": "say", "message": NOT_FOUND}
