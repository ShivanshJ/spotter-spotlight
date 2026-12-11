"""From decision to response. Mirrors ``src/agent/respond.ts``; ``conformance/respond-cases.json`` pins it.
Spec: "Responses" in docs/superpowers/specs/2026-12-01-application-graph-design.md.
"""

import math
import re
from dataclasses import dataclass, field, replace
from typing import Any
from urllib.parse import quote, urlencode

from .actions import press_target
from .decide import NOT_FOUND, Decision
from .graph import (
    GraphAction,
    GraphElement,
    Page,
    Param,
    is_read_only_action,
    is_request_action,
    presses_element,
    without,
)
from .ids import PATH
from .js_json import js_number, js_stringify
from .lookup import Located, PageContext, find_by_selector, find_element, selector_of, surfaces_on, title_of
from .model import ModelFailure
from .paths import best_match
from .steps import Fill, PressTarget, breadcrumb, navigate_reply, press_context, press_reply
from .text import cut_text, inline
from .types import MAX_TOOL_ROUNDS, ToolObservation
from .view import GraphView, current_context, current_page, page_context, page_of_pattern

OFF_TOPIC = "I can help you find your way around this app and get things done in it."
MODEL_FAILED = "I can't answer right now. Please try again in a moment."
MODEL_TIMED_OUT = "The AI request timed out. Please try again."
_TOOL_LIMIT = "I reached the maximum number of lookups for one question. Please try a more specific request."
_MAX_ERROR_MESSAGE_CHARS = 200
_SECRET_PATTERN = re.compile(r"\b(?:sk-[A-Za-z0-9_-]{8,}|Bearer\s+\S+)\b", re.IGNORECASE)
# Capped after unknown choices are dropped, so a made-up page can't push out a real one.
_MAX_CHOICES = 4
_URL_PARAM = re.compile(r"\{([^}]+)\}")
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
    observations: list[ToolObservation] = field(default_factory=list)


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
    lookup_id: str | None = None


@dataclass
class _Checked:
    args: dict[str, Any] = field(default_factory=dict)
    missing: str | None = None


@dataclass
class _BuiltUrl:
    url: str | None = None
    used: set[str] = field(default_factory=set)
    missing: str | None = None
    invalid: bool = False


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


def _surface_fallback(context: PageContext, element_id: str) -> Located | None:
    """When a model returns a surface id instead of a control id, resolve it if that surface holds
    a single locatable control."""
    surface = next((s for s in surfaces_on(context) if s.id == element_id), None)
    if surface is None:
        return None
    locatable = [e for e in surface.elements if selector_of(e) is not None]
    return Located(locatable[0], surface) if len(locatable) == 1 else None


def _target_of(view: GraphView, page: Page, element_id: str | None) -> _Target:
    context = page_context(view, page)
    located = (find_element(context, element_id) or _surface_fallback(context, element_id)) if element_id else None
    if located is None:
        return _Target(page)
    qualified = element_id is not None and "." in element_id
    if qualified and page.path == view.current.page.path:
        return _Target(page, located.element, element_id)
    return _in_place(view, located) or _Target(page, located.element, element_id if qualified else None)


def _go_to(context: RespondContext, page: Page, element_id: str | None) -> _Resolved:
    target = _target_of(context.view, page, element_id)
    element = target.element
    on_page = target.page.path == context.view.current.page.path
    lookup_id = target.lookup_id if target.lookup_id is not None else (element.id if element else None)
    return _Resolved(
        reply=navigate_reply(context.view, target.page, lookup_id),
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


def _with_next(resolved: _Resolved, next_goal: str | None) -> _Resolved:
    if not next_goal or resolved.reply.get("type") != "navigate":
        return resolved
    return replace(resolved, reply={**resolved.reply, "next": next_goal})


def _dynamic_target(view: GraphView, path: str) -> tuple[Page, str] | None:
    """A concrete path like /projects/proj_99 discovered via a read API can match an allowed dynamic route."""
    if not PATH.fullmatch(path) or path in view.static_paths or not view.dynamic_pages:
        return None
    match = best_match([p.path for p in view.dynamic_pages], path)
    matched = next((p for p in view.dynamic_pages if p.path == match.pattern), None) if match else None
    if matched is None:
        return None
    updated = matched.model_copy(update={"path": path})
    page = without(updated, "parent") if matched.parent is not None else updated
    return page, matched.path


def _resolve_go(decision: Decision, context: RespondContext) -> _Outcome:
    page = _find_page(context, decision["page"])
    if page is not None:
        resolved = _go_to(context, page, decision.get("element"))
        return _with_next(_with_message(_with_label(resolved, decision.get("label")), decision), decision.get("next"))
    dynamic = _dynamic_target(context.view, decision["page"])
    if dynamic is None:
        return None
    dynamic_page, pattern = dynamic
    resolved = replace(_go_to(context, dynamic_page, decision.get("element")), route_path=pattern)
    return _with_next(_with_message(_with_label(resolved, decision.get("label")), decision), decision.get("next"))


def _resolve_where_it_lives(decision: Decision, context: RespondContext) -> _Outcome:
    """An action the app has not implemented is shown where the graph says it lives.
    When the model names an on-page control id as a `do` action (not in actions, no args),
    point at that control instead of returning NOT_FOUND."""
    file = next((a for a in context.file_actions if a.name == decision["action"]), None)
    if file is not None:
        page = page_of_pattern(context.view, file.page) if file.page else None
        if page is None:
            return None
        return _with_message(_with_label(_go_to(context, page, file.element), decision.get("label")), decision)
    if decision.get("args"):
        return None
    current = current_page(context.view)
    located = find_element(current_context(context.view), decision["action"]) if current is not None else None
    if current is None or located is None:
        return None
    return _with_message(_with_label(_go_to(context, current, located.element.id), decision.get("label")), decision)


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


def _build_request_url(action: GraphAction, args: dict[str, Any]) -> _BuiltUrl:
    """Builds a concrete relative URL from a template like ``/api/projects/{project_id}``, rejecting traversal."""
    req = action.request
    assert req is not None
    used: set[str] = set()
    invalid = False
    missing: str | None = None

    def substitute(match: re.Match[str]) -> str:
        nonlocal invalid, missing
        name = match.group(1)
        if name not in args:
            if missing is None:
                missing = name
            return ""
        text = _js_string(args[name])
        if text in (".", ".."):
            invalid = True
        used.add(name)
        return quote(text, safe="-_.!~*'()")

    base_path = _URL_PARAM.sub(substitute, req.url)
    if missing is not None:
        return _BuiltUrl(missing=missing)
    if invalid:
        return _BuiltUrl(invalid=True)

    query_entries: list[tuple[str, str]] = []
    for key, param in (req.query or {}).items():
        if param not in args:
            continue
        query_entries.append((key, _js_string(args[param])))
        used.add(param)
    if req.method in ("GET", "DELETE"):
        for param, value in args.items():
            if param in used:
                continue
            query_entries.append((param, _js_string(value)))
            used.add(param)
    if not query_entries:
        return _BuiltUrl(url=base_path, used=used)
    sep = "&" if "?" in base_path else "?"
    return _BuiltUrl(url=f"{base_path}{sep}{urlencode(query_entries)}", used=used)


def _build_request_body(action: GraphAction, args: dict[str, Any], used: set[str]) -> dict[str, Any] | None:
    req = action.request
    assert req is not None
    if req.method in ("GET", "DELETE"):
        return None
    body: dict[str, Any] = dict(req.static_body or {})
    if req.body is not None:
        for key, param in req.body.items():
            if param in args:
                body[key] = args[param]
    else:
        for param, value in args.items():
            if param not in used:
                body[param] = value
    return body or None


def _resolve_request(decision: Decision, action: GraphAction, context: RespondContext) -> _Outcome:
    if len(context.observations) >= MAX_TOOL_ROUNDS:
        return _Ask(_TOOL_LIMIT)
    checked = check_args(action, decision["args"])
    if checked.missing:
        return _Ask(f"What {checked.missing} should I use?")
    built = _build_request_url(action, checked.args)
    if built.missing is not None:
        return _Ask(f"What {built.missing} should I use?")
    if built.invalid or built.url is None:
        return None
    req = action.request
    assert req is not None
    body = _build_request_body(action, checked.args, built.used)
    call: dict[str, Any] = {
        "id": f"call_{len(context.observations) + 1}",
        "action": action.name,
        "args": checked.args,
        "method": req.method,
        "url": built.url,
        "readOnly": is_read_only_action(action),
    }
    if body is not None:
        call["body"] = body
    if req.headers is not None:
        call["headers"] = dict(req.headers)
    if req.after:
        call["after"] = req.after
    message = decision.get("message")
    if message:
        call["message"] = message
    reply: dict[str, Any] = {"type": "call", "calls": [call]}
    if message:
        reply["message"] = message
    return _Resolved(reply=reply, label=decision.get("label") or action.description, action=action)


def _resolve_do(decision: Decision, context: RespondContext) -> _Outcome:
    action = next((a for a in context.actions if a.name == decision["action"]), None)
    if action is None:
        return _resolve_where_it_lives(decision, context)
    if is_request_action(action):
        return _resolve_request(decision, action, context)
    checked = check_args(action, decision["args"])
    if checked.missing:
        return _Ask(f"What {checked.missing} should I use?")
    if presses_element(action):
        pressed = _resolve_press(action, checked.args, context)
        return _with_message(_with_label(pressed, decision.get("label")), decision) if pressed else None
    reply = {"type": "run", "action": action.name, "args": checked.args}
    return _Resolved(reply=reply, label=decision.get("label") or action.description, action=action)


def _resolve_act(decision: Decision, context: RespondContext) -> _Outcome:
    page = _find_page(context, decision["page"])
    dynamic = None if page is not None else _dynamic_target(context.view, decision["page"])
    target = page if page is not None else (dynamic[0] if dynamic is not None else None)
    if target is None:
        return None
    route_path = dynamic[1] if dynamic is not None else context.view.pattern_of.get(target.path, target.path)
    reply: dict[str, Any] = {
        "type": "act",
        "path": target.path,
        "goal": decision["goal"],
        "mode": decision["mode"],
        "message": decision.get("message") or _sentence(decision["goal"]),
        "breadcrumb": breadcrumb(context.view, target),
    }
    return _Resolved(reply=reply, label=decision.get("label") or decision["goal"], route_path=route_path)


def _resolve(decision: Decision, context: RespondContext) -> _Outcome:
    kind = decision["type"]
    if kind == "go":
        return _resolve_go(decision, context)
    if kind == "do":
        return _resolve_do(decision, context)
    return _resolve_act(decision, context)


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
    if reply["type"] == "call":
        return js_stringify(["call", [[c["action"], c["args"]] for c in reply["calls"]]])
    if reply["type"] == "act":
        return js_stringify(["act", reply["path"], reply["mode"], reply["goal"].lower()])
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
    outcomes = [_resolve(choice, context) for choice in decision["choices"]]
    resolved = _without_repeats([o for o in outcomes if isinstance(o, _Resolved)])[:_MAX_CHOICES]
    if resolved:
        choices = [{"label": r.label, "reply": r.reply} for r in resolved]
        return {
            "response": {"type": "offer", "message": decision["message"], "choices": choices},
            "offered": [_offered_of(r) for r in resolved],
        }
    missing = next((o for o in outcomes if isinstance(o, _Ask)), None)
    if missing is not None:
        message = decision["message"]
        return _answer(message if message and message != "Which one?" else missing.message)
    return _answer(NOT_FOUND)


def format_model_error(failure: ModelFailure | dict[str, Any]) -> str:
    if failure.get("timedOut") or failure.get("timed_out"):
        return MODEL_TIMED_OUT
    redacted = _SECRET_PATTERN.sub("[redacted]", failure.get("error", ""))
    cleaned = cut_text(inline(redacted), _MAX_ERROR_MESSAGE_CHARS)
    if not cleaned:
        return MODEL_FAILED
    status = failure.get("status")
    if status is not None:
        stripped = re.sub(rf"^{re.escape(str(status))}\s*[:\-]?\s*", "", cleaned)
        return f"AI request failed ({status}): {stripped}" if stripped else f"AI request failed ({status})."
    return f"AI request failed: {cleaned}"


def respond(decision: Decision | ModelFailure, context: RespondContext) -> Responded:
    """``decision`` is a parsed decision or a model failure (``{"type": "failed", "error": ...}``)."""
    kind = decision["type"]
    if kind in ("go", "do", "act"):
        return _single(decision, context)
    if kind == "choose":
        return _choose(decision, context)
    if kind == "say":
        return _answer(decision["message"])
    if kind == "search":
        return _answer(NOT_FOUND)
    if kind == "off_topic":
        return {"response": {"type": "unhandled", "query": context.query, "message": OFF_TOPIC}}
    return {"response": {"type": "error", "message": format_model_error(decision)}, "error": decision["error"]}
