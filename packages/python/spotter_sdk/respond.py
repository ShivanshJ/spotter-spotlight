"""From decision to response. Mirrors ``src/agent/respond.ts``; ``conformance/respond-cases.json`` pins it.
Spec: "Responses" in docs/superpowers/specs/2026-12-01-application-graph-design.md.
"""

import math
import re
from dataclasses import dataclass, field, replace
from typing import Any

from .actions import press_target
from .decide import NOT_FOUND, Decision
from .graph import GraphAction, GraphElement, Page, Param, presses_element
from .js_json import js_number, js_stringify
from .lookup import Located, PageContext, find_by_selector, find_element, selector_of, title_of
from .steps import Fill, PressTarget, navigate_reply, press_context, press_reply
from .view import GraphView, current_context, current_page, page_context, page_of_pattern

OFF_TOPIC = "I can help you find your way around this app and get things done in it."
MODEL_FAILED = "I can't answer right now. Please try again in a moment."
# Capped after unknown choices are dropped, so a made-up page can't push out a real one.
_MAX_CHOICES = 4
# Not \d: Python's matches every Unicode digit, and $ would allow a trailing newline.
_NUMBER_TEXT = re.compile(r"-?[0-9]+(\.[0-9]+)?")
_MAX_SAFE_INTEGER = 2**53 - 1
# JavaScript writes whole numbers below 1e21 in plain digits, as Python writes an int.
_PLAIN_INTEGER_LIMIT = 1e21

Responded = dict[str, Any]


@dataclass
class RespondContext:
    view: GraphView
    query: str
    actions: list[GraphAction]
    file_actions: list[GraphAction]


@dataclass
class _Resolved:
    reply: dict[str, Any]
    label: str
    route_path: str | None = None
    action: GraphAction | None = None
    element: str | None = None


@dataclass
class _Ask:
    message: str


_Outcome = _Resolved | _Ask | None


@dataclass
class _Target:
    page: Page
    element: GraphElement | None = None


@dataclass
class _Checked:
    args: dict[str, Any] = field(default_factory=dict)
    missing: str | None = None


def _js_string(value: Any) -> str:
    """JavaScript's ``String(value)`` for the scalars JSON holds."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        number = _js_double(value)
        if math.isnan(number):
            return "NaN"
        return js_number(number) if math.isfinite(number) else ("Infinity" if number > 0 else "-Infinity")
    return str(value)


def _js_double(value: int | float) -> float:
    try:
        return float(value)
    except OverflowError:
        return math.inf if value > 0 else -math.inf


def _js_value(value: Any) -> Any:
    """A number as JavaScript holds it, so it prints the same: a whole float is an int (``1.0`` → ``1``)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return value
    number = _js_double(value)
    if isinstance(value, int) and abs(value) <= _MAX_SAFE_INTEGER:
        return value
    return int(number) if number.is_integer() and abs(number) < _PLAIN_INTEGER_LIMIT else number


def _as_double(value: int | float) -> int | float | None:
    """The number JavaScript would hold; one that is not finite there is no number."""
    return _js_value(value) if math.isfinite(_js_double(value)) else None


def _coerce_number(value: Any) -> int | float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return _as_double(value)
    if isinstance(value, str) and _NUMBER_TEXT.fullmatch(value):
        return _as_double(float(value))
    return None


def _coerce_boolean(value: Any) -> bool | None:
    if value is True or value == "true":
        return True
    return False if value is False or value == "false" else None


def _coerce(param: Param, value: Any) -> Any:
    if value is None or value == "" or isinstance(value, (dict, list)):
        return None
    if param.enum is not None:
        wanted = _js_string(value).lower()
        option = next((option for option in param.enum if _js_string(option).lower() == wanted), None)
        return _js_value(option)
    if param.type == "number":
        return _coerce_number(value)
    if param.type == "boolean":
        return _coerce_boolean(value)
    return _js_string(value)


def check_args(action: GraphAction, raw: dict[str, Any]) -> _Checked:
    args: dict[str, Any] = {}
    for name, param in (action.params or {}).items():
        value = _coerce(param, raw.get(name))
        if value is not None:
            args[name] = value
    missing = next((name for name in action.required or [] if name not in args), None)
    return _Checked(missing=missing) if missing else _Checked(args=args)


def _answer(message: str) -> Responded:
    return {"response": {"type": "answer", "message": message}}


def _find_page(context: RespondContext, path: str) -> Page | None:
    return next((p for p in context.view.graph.pages if p.path == path), None)


def _in_place(view: GraphView, located: Located) -> _Target | None:
    """The same control (by selector) on the user's own page is shown there instead of on another copy.
    Not a control that leads to another page, nor one its id would not find again on the page.
    """
    current = current_page(view)
    selector = selector_of(located.element)
    if current is None or located.element.to or selector is None:
        return None
    context = current_context(view)
    here = find_by_selector(context, selector)
    again = find_element(context, here.element.id) if here else None
    if here is None or here.element.to or again is None or again.element is not here.element:
        return None
    return _Target(current, here.element)


def _target_of(view: GraphView, page: Page, element_id: str | None) -> _Target:
    located = find_element(page_context(view, page), element_id) if element_id else None
    if located is None:
        return _Target(page)
    return _in_place(view, located) or _Target(page, located.element)


def _go_to(context: RespondContext, page: Page, element_id: str | None) -> _Resolved:
    target = _target_of(context.view, page, element_id)
    element = target.element
    on_page = target.page.path == context.view.current.page.path
    return _Resolved(
        reply=navigate_reply(context.view, target.page, element.id if element else None),
        label=element.label if on_page and element else f"Open {title_of(target.page)}",
        route_path=context.view.pattern_of.get(target.page.path, target.page.path),
        element=element.id if element else None,
    )


def _with_label(resolved: _Resolved, label: str | None) -> _Resolved:
    return replace(resolved, label=label) if label else resolved


def _with_message(resolved: _Resolved, decision: Decision) -> _Resolved:
    """Replace the fixed navigate message with the model's sentence unless its control isn't in the map."""
    unknown_control = decision["type"] == "go" and decision.get("element") is not None and resolved.element is None
    message = decision.get("message")
    if not message or unknown_control or resolved.reply.get("type") != "navigate":
        return resolved
    return replace(resolved, reply={**resolved.reply, "message": message})


def _resolve_go(decision: Decision, context: RespondContext) -> _Outcome:
    page = _find_page(context, decision["page"])
    if not page:
        return None
    return _with_message(_with_label(_go_to(context, page, decision.get("element")), decision.get("label")), decision)


def _resolve_where_it_lives(decision: Decision, context: RespondContext) -> _Outcome:
    """An action the app has not implemented is shown where the graph says it lives."""
    file = next((a for a in context.file_actions if a.name == decision["action"]), None)
    page = page_of_pattern(context.view, file.page) if file and file.page else None
    if page is None or file is None:
        return None
    return _with_message(_with_label(_go_to(context, page, file.element), decision.get("label")), decision)


def _sentence(text: str) -> str:
    return text if text.endswith((".", "!", "?")) else f"{text}."


def _press_route(view: GraphView, target: PressTarget) -> str | None:
    """The page the press ends on, as written in the graph. None in place on a page outside the view."""
    if target.page is not None:
        return view.pattern_of.get(target.page.path, target.page.path)
    return view.current.pattern if current_page(view) is not None else None


def _fills_of(context: PageContext, action: GraphAction, args: dict[str, Any]) -> list[Fill] | None:
    """A form action fills one field per checked arg, in params order, in the place its submit control is
    pressed from. A click action has no params, so it fills nothing. None when a field is not there."""
    fills = []
    for name, value in args.items():
        param = (action.params or {}).get(name)
        found = find_element(context, param.element) if param and param.element else None
        if found is None:
            return None
        fills.append(Fill(found.element, value))
    return fills


def _resolve_press(action: GraphAction, args: dict[str, Any], context: RespondContext) -> _Resolved | None:
    """Pressing the control is the whole action, after filling a form's fields with the checked args."""
    view = context.view
    target = press_target(view, action)
    fills = _fills_of(press_context(view, target), action, args) if target else None
    if target is None or fills is None:
        return None
    return _Resolved(
        reply=press_reply(view, replace(target, fills=fills), _sentence(action.description)),
        label=action.description,
        route_path=_press_route(view, target),
        action=action,
        element=target.located.element.id,
    )


def _resolve_do(decision: Decision, context: RespondContext) -> _Outcome:
    action = next((a for a in context.actions if a.name == decision["action"]), None)
    if action is None:
        return _resolve_where_it_lives(decision, context)
    checked = check_args(action, decision["args"])
    if checked.missing:
        return _Ask(f"What {checked.missing} should I use?")
    if presses_element(action):
        pressed = _resolve_press(action, checked.args, context)
        return _with_message(_with_label(pressed, decision.get("label")), decision) if pressed else None
    reply = {"type": "run", "action": action.name, "args": checked.args}
    return _Resolved(reply=reply, label=decision.get("label") or action.description, action=action)


def _resolve(decision: Decision, context: RespondContext) -> _Outcome:
    return _resolve_go(decision, context) if decision["type"] == "go" else _resolve_do(decision, context)


def _meta_of(resolved: _Resolved) -> dict[str, str]:
    meta = {
        "routePath": resolved.route_path,
        "actionName": resolved.action.name if resolved.action else None,
        "element": resolved.element,
    }
    return {k: v for k, v in meta.items() if v is not None}


def _offered_of(resolved: _Resolved) -> dict[str, str]:
    offered = {}
    if resolved.route_path:
        offered["routePath"] = resolved.route_path
    if resolved.action:
        offered["actionName"] = resolved.action.name
    return offered


def _confirm_offer(action: GraphAction, reply: dict[str, Any]) -> Responded:
    choices = [{"label": "Yes", "reply": reply}]
    return {
        "response": {"type": "offer", "message": f"{action.description}?", "choices": choices},
        "offered": [{"actionName": action.name}],
    }


def _single(decision: Decision, context: RespondContext) -> Responded:
    """Picking a labelled choice is the consent, so only a lone decision asks first."""
    outcome = _resolve(decision, context)
    if outcome is None:
        return _answer(NOT_FOUND)
    if isinstance(outcome, _Ask):
        return _answer(outcome.message)
    if outcome.action and outcome.action.confirm:
        return _confirm_offer(outcome.action, outcome.reply)
    return {"response": outcome.reply, **_meta_of(outcome)}


def _reply_key(resolved: _Resolved) -> str:
    """Two choices that do the same thing: the same page and control (pressed by the same action, or
    only reached), or the same action with the same args."""
    reply = resolved.reply
    if reply["type"] == "navigate":
        action = resolved.action.name if resolved.action else None
        return js_stringify(["navigate", reply["path"], resolved.element, action])
    return js_stringify(["run", reply["action"], reply["args"]])


def _without_repeats(resolved: list[_Resolved]) -> list[_Resolved]:
    seen: set[str] = set()
    kept = []
    for outcome in resolved:
        key = _reply_key(outcome)
        if key not in seen:
            seen.add(key)
            kept.append(outcome)
    return kept


def _choose(decision: Decision, context: RespondContext) -> Responded:
    outcomes = (_resolve(choice, context) for choice in decision["choices"])
    resolved = _without_repeats([o for o in outcomes if isinstance(o, _Resolved)])[:_MAX_CHOICES]
    if not resolved:
        return _answer(NOT_FOUND)
    choices = [{"label": r.label, "reply": r.reply} for r in resolved]
    return {
        "response": {"type": "offer", "message": decision["message"], "choices": choices},
        "offered": [_offered_of(r) for r in resolved],
    }


def respond(decision: Decision, context: RespondContext) -> Responded:
    """``decision`` is a parsed decision or a model failure (``{"type": "failed", "error": ...}``)."""
    kind = decision["type"]
    if kind in ("go", "do"):
        return _single(decision, context)
    if kind == "choose":
        return _choose(decision, context)
    if kind == "say":
        return _answer(decision["message"])
    if kind == "off_topic":
        return {"response": {"type": "unhandled", "query": context.query, "message": OFF_TOPIC}}
    return {"response": {"type": "error", "message": MODEL_FAILED}, "error": decision["error"]}
