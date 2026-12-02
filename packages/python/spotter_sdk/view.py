"""The per-request view: pages the host's filter allows, with params filled from the current page.
Pages it can't fill are left out. Mirrors ``src/agent/view.ts``.
"""

from collections.abc import Callable
from dataclasses import dataclass

from .graph import Graph, GraphElement, Page, without
from .ids import PATH
from .lookup import PageContext, opened_surfaces
from .paths import FillOptions, best_match, current_pathname, fill_pattern, is_dynamic, params_from_path

Concrete = Callable[[str], str | None]


@dataclass
class _Fill:
    path: Concrete
    elements: Callable[[list[GraphElement]], list[GraphElement]]


@dataclass
class Current:
    page: Page
    pattern: str


@dataclass
class GraphView:
    """``opened`` is worked out on the full graph, so a surface whose opener sits on a page this user
    can't see is not mistaken for one shown on every page. ``current`` is the full-graph page the user
    is on, even when it is hidden or filtered out, because navigation starts from it. Its controls are
    cut like every other page's."""

    graph: Graph
    pattern_of: dict[str, str]
    opened: set[str]
    current: Current


def _concrete_for(graph: Graph, pathname: str, static_paths: set[str]) -> Concrete:
    known = params_from_path([p.path for p in graph.pages], pathname) if pathname else {}
    options = FillOptions(known, static_paths)

    def concrete(path: str) -> str | None:
        if not is_dynamic(path):
            return path
        filled = fill_pattern(path, pathname, options) if pathname else None
        return filled if filled is not None and PATH.fullmatch(filled) else None

    return concrete


def _fill_to(element: GraphElement, concrete: Concrete) -> GraphElement:
    if not element.to:
        return element
    to = concrete(element.to)
    return element.model_copy(update={"to": to}) if to is not None else without(element, "to")


def _fill_for(concrete: Concrete, unseen: set[str]) -> _Fill:
    """A control that links to a page this user can't see is left out, so the prompt never names that
    page. ``to`` is matched as written, before filling, so a link to a hidden pattern goes too."""

    def elements(raw: list[GraphElement]) -> list[GraphElement]:
        return [_fill_to(e, concrete) for e in raw if not e.to or e.to not in unseen]

    return _Fill(concrete, elements)


def _concrete_page(page: Page, path: str, fill: _Fill) -> Page:
    parent = fill.path(page.parent) if page.parent else None
    update: dict[str, object] = {"path": path}
    if parent:
        update["parent"] = parent
    if page.elements is not None:
        update["elements"] = fill.elements(page.elements)
    filled = page.model_copy(update=update)
    return filled if parent or not page.parent else without(filled, "parent")


def _without_absent_parents(pages: list[Page]) -> list[Page]:
    present = {p.path for p in pages}
    return [p if not p.parent or p.parent in present else without(p, "parent") for p in pages]


def _current_of(graph: Graph, pathname: str, fill: _Fill) -> Current:
    match = best_match([p.path for p in graph.pages], pathname) if pathname else None
    page = next((p for p in graph.pages if p.path == match.pattern), None) if match else None
    if match is None or page is None:
        return Current(Page.model_construct(path=pathname), pathname)
    return Current(_concrete_page(page, pathname, fill), match.pattern)


def build_view(graph: Graph, url: str | None = None, allow: Callable[[Page], bool] | None = None) -> GraphView:
    pathname = current_pathname(url)
    static_paths = {p.path for p in graph.pages if not is_dynamic(p.path)}
    concrete = _concrete_for(graph, pathname, static_paths)
    shown = [page.hidden is not True and (allow is None or allow(page)) for page in graph.pages]
    fill = _fill_for(concrete, {p.path for p, is_shown in zip(graph.pages, shown, strict=True) if not is_shown})
    pattern_of: dict[str, str] = {}
    collected: list[Page] = []
    for page, is_shown in zip(graph.pages, shown, strict=True):
        if not is_shown:
            continue
        path = concrete(page.path)
        if path is None or path in pattern_of:
            continue
        if is_dynamic(page.path) and path in static_paths:
            continue
        pattern_of[path] = page.path
        collected.append(_concrete_page(page, path, fill))
    surfaces = [s.model_copy(update={"elements": fill.elements(s.elements)}) for s in graph.surfaces]
    return GraphView(
        graph=graph.model_copy(update={"pages": _without_absent_parents(collected), "surfaces": surfaces}),
        pattern_of=pattern_of,
        opened=opened_surfaces(graph),
        current=_current_of(graph, pathname, fill),
    )


def page_context(view: GraphView, page: Page) -> PageContext:
    return PageContext(view.graph, page, view.pattern_of.get(page.path, page.path), view.opened)


def current_context(view: GraphView) -> PageContext:
    return PageContext(view.graph, view.current.page, view.current.pattern, view.opened)


def current_page(view: GraphView) -> Page | None:
    """The view's page at the current page's concrete path: none when it is hidden, filtered out or unknown."""
    return next((p for p in view.graph.pages if p.path == view.current.page.path), None)


def path_of_pattern(view: GraphView, pattern: str) -> str | None:
    return next((path for path, candidate in view.pattern_of.items() if candidate == pattern), None)
