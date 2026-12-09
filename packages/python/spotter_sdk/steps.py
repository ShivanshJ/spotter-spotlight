"""Navigation steps. Mirrors ``src/agent/steps.ts``.
Spec: "Navigation steps" in docs/superpowers/specs/2026-12-01-application-graph-design.md.
"""

from dataclasses import dataclass, field
from typing import Any

from .graph import GraphElement, Page
from .lookup import (
    Located,
    PageContext,
    find_control_to,
    find_element,
    is_clickable,
    opener_located,
    selector_of,
    title_of,
)
from .view import GraphView, current_context, page_context

_MAX_PARENTS = 3
_MAX_CRUMB_PARENTS = 2

Step = dict[str, Any]


@dataclass
class Fill:
    element: GraphElement
    value: str | int | float | bool


@dataclass
class PressTarget:
    """A control to press. ``page`` is the page to go to first; none when the control is reached from
    the user's page. ``fills`` are the fields a form action fills, in order, before its submit control
    is pressed."""

    located: Located
    page: Page | None = None
    fills: list[Fill] = field(default_factory=list)


def _link_step(page: Page) -> Step:
    return {
        "selector": f'a[href="{page.path}"]',
        "description": f"Go to {title_of(page)}",
        "interactionType": "click",
        "path": page.path,
    }


def _step_for(element: GraphElement, path: str | None) -> Step:
    step: Step = {
        "selector": selector_of(element),
        "description": element.description if element.description is not None else element.label,
        "interactionType": "click" if is_clickable(element) else "none",
    }
    if path:
        step["path"] = path
    return step


def located_chain(context: PageContext, located: Located) -> list[Located]:
    """The located controls to press to reach ``located``, outermost opener first. A surface that is not
    found opened, or is opened from itself, ends the chain."""
    chain = [located]
    seen: set[str] = set()
    surface = located.surface
    while surface is not None and surface.id not in seen:
        seen.add(surface.id)
        opener = opener_located(context, surface.id)
        if opener is None:
            break
        chain.insert(0, opener)
        surface = opener.surface
    return chain


def _controls_to(context: PageContext, located: Located) -> list[GraphElement]:
    return [item.element for item in located_chain(context, located)]


def _steps_through(context: PageContext, located: Located, path: str | None = None) -> list[Step]:
    """Every step that leads to a page carries that page's path, so the widget can jump there when a
    control is missing. Steps that reveal a control carry none."""
    return [_step_for(element, path) for element in _controls_to(context, located)]


def _parent_of(view: GraphView, page: Page) -> Page | None:
    if not page.parent:
        return None
    return next((p for p in view.graph.pages if p.path == page.parent), None)


def _steps_to_page(view: GraphView, target: Page) -> list[Step]:
    """Steps from the page the user is on (``view.current``, which may be hidden) to the target."""
    context = current_context(view)

    def walk(page: Page, depth: int) -> list[Step]:
        if page.path == context.page.path:
            return []
        direct = find_control_to(context, page.path)
        if direct is not None:
            return _steps_through(context, direct, page.path)
        parent = _parent_of(view, page) if depth < _MAX_PARENTS else None
        return [*(walk(parent, depth + 1) if parent else []), _link_step(page)]

    return walk(target, 0)


def breadcrumb(view: GraphView, page: Page) -> list[str]:
    crumbs = [title_of(page)]
    parent = _parent_of(view, page)
    while parent is not None and len(crumbs) <= _MAX_CRUMB_PARENTS:
        crumbs.insert(0, title_of(parent))
        parent = _parent_of(view, parent)
    return crumbs


def _message_on_page(crumbs: list[str], located: Located | None) -> str:
    return f"Here it is: {located.element.label}." if located else f"You're already on {crumbs[-1]}."


def _join_steps(page_steps: list[Step], goal_steps: list[Step]) -> list[Step]:
    """The goal can be the very control that leads to its page: a link to the page, or a click action's
    control that navigates. The page steps already clicked it, so its own chain (openers, then the
    control again) is dropped. The last page step stays for its path, and becomes a press when the
    goal is one, because the user asked for the action."""
    if not page_steps or not goal_steps or page_steps[-1]["selector"] != goal_steps[-1]["selector"]:
        return [*page_steps, *goal_steps]
    last = page_steps[-1]
    reached = {**last, "interactionType": "press"} if goal_steps[-1]["interactionType"] == "press" else last
    return [*page_steps[:-1], reached]


def _fill_step(fill: Fill) -> Step:
    return {**_step_for(fill.element, None), "interactionType": "fill", "value": fill.value}


def _press_through(context: PageContext, target: PressTarget) -> list[Step]:
    """The user asked for what the click does, so the control itself is pressed. The openers come first,
    so a form's fields are open when they are filled."""
    steps = _steps_through(context, target.located)
    fills = [_fill_step(fill) for fill in target.fills]
    return [*steps[:-1], *fills, {**steps[-1], "interactionType": "press"}]


def press_context(view: GraphView, target: PressTarget) -> PageContext:
    """Where the control is looked up: on the page the press goes to first, else on the user's page."""
    return page_context(view, target.page) if target.page else current_context(view)


def press_reply(view: GraphView, target: PressTarget, message: str) -> dict[str, Any]:
    page = target.page or view.current.page
    to_page = _steps_to_page(view, target.page) if target.page else []
    return {
        "type": "navigate",
        "message": message,
        "steps": _join_steps(to_page, _press_through(press_context(view, target), target)),
        "path": page.path,
        "breadcrumb": breadcrumb(view, page),
    }


def navigate_reply(view: GraphView, page: Page, element_id: str | None = None) -> dict[str, Any]:
    context = page_context(view, page)
    located = find_element(context, element_id) if element_id else None
    crumbs = breadcrumb(view, page)
    on_page = view.current.page.path == page.path
    return {
        "type": "navigate",
        "message": _message_on_page(crumbs, located) if on_page else f"Taking you to {' → '.join(crumbs)}.",
        "steps": _join_steps(_steps_to_page(view, page), _steps_through(context, located) if located else []),
        "path": page.path,
        "breadcrumb": crumbs,
    }
