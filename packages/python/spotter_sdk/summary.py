"""The text the agent reads: what the user can reach. Mirrors ``src/agent/summary.ts``."""

import re
from dataclasses import dataclass

from .actions import press_target
from .graph import GraphAction, GraphElement, Page, Param, Surface, is_read_only_action, is_request_action
from .js_json import js_stringify
from .lookup import surfaces_on, title_of
from .text import inline
from .view import GraphView, current_context, current_page, page_context, path_of_pattern

_MAX_CONTROLS = 40
_MAX_LISTED_PAGES = 5
COMPACT_PAGE_THRESHOLD = 25
COMPACT_CONTROL_THRESHOLD = 150
_ARRAY_INDEX = re.compile(r"0|[1-9][0-9]*")
_MAX_ARRAY_INDEX = 2**32 - 2


def _quoted(text: str) -> str:
    return js_stringify(inline(text))


def _is_array_index(key: str) -> bool:
    return bool(_ARRAY_INDEX.fullmatch(key)) and int(key) <= _MAX_ARRAY_INDEX


def _js_entry_order(keys: list[str]) -> list[str]:
    """``Object.entries`` lists integer-like keys first, ascending, then the rest in insertion order."""
    indexes = sorted((k for k in keys if _is_array_index(k)), key=int)
    return indexes + [k for k in keys if not _is_array_index(k)]


def _control_text(element: GraphElement, page_paths: set[str]) -> str:
    target = f" → {element.to}" if element.to and element.to in page_paths else ""
    opens = f", opens {element.opens}" if element.opens else ""
    description = inline(element.description or "")
    tail = f": {description}" if description else ""
    return f"{element.id} {_quoted(element.label)} ({element.role or 'element'}{target}{opens}){tail}"


@dataclass
class _Listing:
    """What the control lists need: the pages in the view (an arrow only points at one), the ids of
    the controls click actions press, and whether inline controls are rendered."""

    page_paths: set[str]
    pressed: dict[str, set[str]]
    include_controls: bool = True


def _pressed_controls(view: GraphView, actions: list[GraphAction]) -> dict[str, set[str]]:
    """Where each runnable click action's control is pressed for this request: in a surface, on the page
    it goes to first, or on the user's page."""
    pressed: dict[str, set[str]] = {}
    for action in actions:
        target = press_target(view, action)
        if target is None:
            continue
        surface = target.located.surface
        holder = surface.id if surface is not None else (target.page or view.current.page).path
        pressed.setdefault(holder, set()).add(target.located.element.id)
    return pressed


def _listed_controls(elements: list[GraphElement], pressed: set[str]) -> list[GraphElement]:
    """A cut list keeps every control a click action presses, first, so the agent can still find the
    control the action works through. The rest follow in file order."""
    if len(elements) <= _MAX_CONTROLS:
        return elements
    kept = [e for e in elements if e.id in pressed]
    rest = [e for e in elements if e.id not in pressed]
    return [*kept, *rest[: max(0, _MAX_CONTROLS - len(kept))]]


def _controls_line(elements: list[GraphElement], holder: str, listing: _Listing) -> list[str]:
    """``holder`` is the page path or surface id the elements belong to."""
    if not listing.include_controls or not elements:
        return []
    listed = _listed_controls(elements, listing.pressed.get(holder, set()))
    shown = [_control_text(e, listing.page_paths) for e in listed]
    more = [f"+{len(elements) - len(listed)} more"] if len(elements) > len(listed) else []
    return [f"      controls: {'; '.join([*shown, *more])}"]


def _keywords_note(keywords: list[str] | None) -> str:
    cleaned = [w for w in (inline(k) for k in keywords or []) if w]
    return f" (also: {', '.join(cleaned)})" if cleaned else ""


def _page_lines(page: Page, listing: _Listing) -> list[str]:
    text = " ".join(t for t in [_quoted(title_of(page)), inline(page.description or "")] if t)
    parent = f" [in: {page.parent}]" if page.parent else ""
    head = f"  - {page.path}: {text}{_keywords_note(page.keywords)}{parent}"
    return [head, *_controls_line(page.elements or [], page.path, listing)]


def _presence(surface: Surface, view: GraphView, present_on: list[str]) -> str:
    if surface.on is None and surface.id in view.opened:
        return ""
    if len(present_on) == len(view.graph.pages):
        return " (every page)"
    if len(present_on) > _MAX_LISTED_PAGES:
        return f" (on {len(present_on)} pages)"
    return f" (on {', '.join(present_on)})"


def _surface_lines(surface: Surface, note: str, listing: _Listing) -> list[str]:
    description = inline(surface.description or "")
    head = f"  surface {surface.id}{note}:{f' {description}' if description else ''}"
    return [head, *_controls_line(surface.elements, surface.id, listing)]


def _shared_section(view: GraphView, listing: _Listing) -> tuple[list[str], set[str]]:
    present_in: dict[str, list[str]] = {}
    for page in view.graph.pages:
        for surface in surfaces_on(page_context(view, page)):
            present_in.setdefault(surface.id, []).append(page.path)
    shown = [s for s in view.graph.surfaces if s.elements and s.id in present_in]
    lines: list[str] = []
    for surface in shown:
        note = _presence(surface, view, present_in[surface.id])
        lines.extend(_surface_lines(surface, note, listing))
    return lines, {s.id for s in shown}


def _direct_surfaces_here(view: GraphView, shown_ids: set[str]) -> list[str]:
    if not view.current.page.path or not shown_ids:
        return []
    return [
        s.id
        for s in surfaces_on(current_context(view))
        if s.id in shown_ids and (s.on is not None or s.id not in view.opened)
    ]


def _param_text(name: str, param: Param, required: set[str]) -> str:
    kind = " | ".join(js_stringify(v) for v in param.enum) if param.enum else param.type or "string"
    return f"{name}{'' if name in required else '?'}: {kind}"


def _action_line(action: GraphAction, view: GraphView) -> str:
    required = set(action.required or [])
    params_by_name = action.params or {}
    params = [_param_text(n, params_by_name[n], required) for n in _js_entry_order(list(params_by_name))]
    signature = f"({', '.join(params)})" if params else ""
    kind = (" [read]" if is_read_only_action(action) else " [write]") if is_request_action(action) else ""
    path = path_of_pattern(view, action.page) if action.page else None
    ui = f" [in the UI: {path}]" if path else ""
    confirm = " [asks first]" if action.confirm else ""
    returns = f" → returns: {inline(action.returns)}" if is_request_action(action) and action.returns else ""
    return (
        f"  - {action.name}{signature}{kind}: {inline(action.description)}"
        f"{_keywords_note(action.keywords)}{ui}{confirm}{returns}"
    )


def _record_pages_section(view: GraphView, actions: list[GraphAction]) -> str:
    has_read_api = any(is_request_action(a) and is_read_only_action(a) for a in actions)
    if not has_read_api or not view.dynamic_pages:
        return ""
    lines = []
    for page in view.dynamic_pages:
        text = " ".join(t for t in [_quoted(title_of(page)), inline(page.description or "")] if t)
        lines.append(f"  - {page.path}: {text}{_keywords_note(page.keywords)}")
    return f"Record pages (fill :param with an id from a [read] action):\n{chr(10).join(lines)}\n\n"


def _app_line(view: GraphView) -> str:
    app = view.graph.app
    name = inline(app.name or "") if app else ""
    if not name:
        return ""
    description = inline(app.description or "") if app else ""
    return f"App: {name}{f'. {description}' if description else ''}\n\n"


def _user_line(view: GraphView, here_surfaces: list[str]) -> str:
    path = view.current.page.path
    if not path:
        return ""
    page = current_page(view)
    title = f" {_quoted(title_of(page))}" if page else ""
    here = f" (shared here: {', '.join(here_surfaces)})" if here_surfaces else ""
    return f"\n\nUser is on: {path}{title}{here}"


def _visible_surfaces(view: GraphView) -> list[Surface]:
    seen = {surface.id for page in view.graph.pages for surface in surfaces_on(page_context(view, page))}
    return [surface for surface in view.graph.surfaces if surface.id in seen]


def _total_visible_controls(view: GraphView) -> int:
    page_controls = sum(len(page.elements or []) for page in view.graph.pages)
    surface_controls = sum(len(surface.elements) for surface in _visible_surfaces(view))
    return page_controls + surface_controls


def has_truncated_controls(view: GraphView) -> bool:
    return any(len(page.elements or []) > _MAX_CONTROLS for page in view.graph.pages) or any(
        len(surface.elements) > _MAX_CONTROLS for surface in _visible_surfaces(view)
    )


def should_use_compact_summary(view: GraphView) -> bool:
    return len(view.graph.pages) > COMPACT_PAGE_THRESHOLD or _total_visible_controls(view) > COMPACT_CONTROL_THRESHOLD


def _render_summary(view: GraphView, actions: list[GraphAction], include_controls: bool) -> str:
    pressed = _pressed_controls(view, actions) if include_controls else {}
    listing = _Listing({p.path for p in view.graph.pages}, pressed, include_controls)
    page_text = "\n".join(line for p in view.graph.pages for line in _page_lines(p, listing)) or "  (none)"
    record_pages = _record_pages_section(view, actions)
    surface_text, shown_ids = _shared_section(view, listing)
    shared = f"Shared controls:\n{chr(10).join(surface_text)}\n\n" if surface_text else ""
    action_text = "\n".join(_action_line(a, view) for a in actions) or "  (none)"
    here_surfaces = _direct_surfaces_here(view, shown_ids)
    user = _user_line(view, here_surfaces)
    return f"{_app_line(view)}Pages:\n{page_text}\n\n{record_pages}{shared}Actions:\n{action_text}{user}"


def summarize_view(view: GraphView, actions: list[GraphAction]) -> str:
    return _render_summary(view, actions, True)


def summarize_compact_view(view: GraphView, actions: list[GraphAction]) -> str:
    return _render_summary(view, actions, False)
