"""The text the agent reads: what the user can reach. Mirrors ``src/agent/summary.ts``."""

import re

from .graph import GraphAction, GraphElement, Page, Param, Surface
from .js_json import js_stringify
from .lookup import surfaces_on, title_of
from .text import inline
from .view import GraphView, page_context, path_of_pattern

_MAX_CONTROLS = 20
_MAX_LISTED_PAGES = 5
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


def _controls_line(elements: list[GraphElement], page_paths: set[str]) -> list[str]:
    if not elements:
        return []
    shown = [_control_text(e, page_paths) for e in elements[:_MAX_CONTROLS]]
    more = [f"+{len(elements) - _MAX_CONTROLS} more"] if len(elements) > _MAX_CONTROLS else []
    return [f"      controls: {'; '.join([*shown, *more])}"]


def _keywords_note(keywords: list[str] | None) -> str:
    cleaned = [w for w in (inline(k) for k in keywords or []) if w]
    return f" (also: {', '.join(cleaned)})" if cleaned else ""


def _page_lines(page: Page, page_paths: set[str]) -> list[str]:
    text = " ".join(t for t in [_quoted(title_of(page)), inline(page.description or "")] if t)
    parent = f" [in: {page.parent}]" if page.parent else ""
    head = f"  - {page.path}: {text}{_keywords_note(page.keywords)}{parent}"
    return [head, *_controls_line(page.elements or [], page_paths)]


def _presence(surface: Surface, view: GraphView, present_on: list[str]) -> str:
    if surface.on is None and surface.id in view.opened:
        return ""
    if len(present_on) == len(view.graph.pages):
        return " (every page)"
    if len(present_on) > _MAX_LISTED_PAGES:
        return f" (on {len(present_on)} pages)"
    return f" (on {', '.join(present_on)})"


def _surface_lines(surface: Surface, note: str, page_paths: set[str]) -> list[str]:
    description = inline(surface.description or "")
    head = f"  {surface.id}{note}:{f' {description}' if description else ''}"
    return [head, *_controls_line(surface.elements, page_paths)]


def _shared_lines(view: GraphView, page_paths: set[str]) -> list[str]:
    present_in: dict[str, list[str]] = {}
    for page in view.graph.pages:
        for surface in surfaces_on(page_context(view, page)):
            present_in.setdefault(surface.id, []).append(page.path)
    lines: list[str] = []
    for surface in view.graph.surfaces:
        if surface.elements and surface.id in present_in:
            note = _presence(surface, view, present_in[surface.id])
            lines.extend(_surface_lines(surface, note, page_paths))
    return lines


def _param_text(name: str, param: Param, required: set[str]) -> str:
    kind = " | ".join(js_stringify(v) for v in param.enum) if param.enum else param.type or "string"
    return f"{name}{'' if name in required else '?'}: {kind}"


def _action_line(action: GraphAction, view: GraphView) -> str:
    required = set(action.required or [])
    params_by_name = action.params or {}
    params = [_param_text(n, params_by_name[n], required) for n in _js_entry_order(list(params_by_name))]
    signature = f"({', '.join(params)})" if params else ""
    path = path_of_pattern(view, action.page) if action.page else None
    ui = f" [in the UI: {path}]" if path else ""
    confirm = " [asks first]" if action.confirm else ""
    return f"  - {action.name}{signature}: {inline(action.description)}{_keywords_note(action.keywords)}{ui}{confirm}"


def _app_line(view: GraphView) -> str:
    app = view.graph.app
    name = inline(app.name or "") if app else ""
    if not name:
        return ""
    description = inline(app.description or "") if app else ""
    return f"App: {name}{f'. {description}' if description else ''}\n\n"


def _user_line(view: GraphView) -> str:
    path = view.current.page.path
    if not path:
        return ""
    page = next((p for p in view.graph.pages if p.path == path), None)
    title = f" {_quoted(title_of(page))}" if page else ""
    return f"User is on: {path}{title}\n\n"


def summarize_view(view: GraphView, actions: list[GraphAction]) -> str:
    page_paths = {p.path for p in view.graph.pages}
    page_text = "\n".join(line for p in view.graph.pages for line in _page_lines(p, page_paths)) or "  (none)"
    surface_text = _shared_lines(view, page_paths)
    shared = f"Shared controls:\n{chr(10).join(surface_text)}\n\n" if surface_text else ""
    action_text = "\n".join(_action_line(a, view) for a in actions) or "  (none)"
    return f"{_app_line(view)}{_user_line(view)}Pages:\n{page_text}\n\n{shared}Actions:\n{action_text}"
