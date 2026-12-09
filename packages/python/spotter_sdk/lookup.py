"""Finding pages, surfaces and elements. Mirrors ``src/graph/lookup.ts``."""

import re
from collections.abc import Callable
from dataclasses import dataclass

from .graph import Graph, GraphElement, Page, Surface
from .paths import match_pattern
from .selector import role_selector

_CLICKABLE_ROLES = {"tab", "link"}
_LAST_BMP = 0xFFFF


@dataclass
class PageContext:
    graph: Graph
    page: Page
    pattern: str | None = None
    opened: set[str] | None = None


@dataclass
class Located:
    element: GraphElement
    surface: Surface | None = None


def title_of(page: Page) -> str:
    if page.title:
        return page.title
    segments = [s for s in page.path.split("/") if s and not re.match(r"[:*]", s)]
    if not segments:
        return "Home"
    spaced = re.sub(r"[-_]+", " ", segments[-1])
    return _upper_first(spaced)


def _upper_first(text: str) -> str:
    """JavaScript's ``charAt(0).toUpperCase()`` sees half of an astral character and leaves it alone."""
    if not text or ord(text[0]) > _LAST_BMP:
        return text
    return text[0].upper() + text[1:]


def selector_of(element: GraphElement) -> str | None:
    if element.selector:
        return element.selector
    if not element.role:
        return None
    return role_selector(element.role, element.label)


def is_clickable(element: GraphElement) -> bool:
    clicks_by_role = (element.role or "") in _CLICKABLE_ROLES
    return clicks_by_role or bool(element.to) or bool(element.opens) or element.reveals is True


def _all_elements(graph: Graph) -> list[GraphElement]:
    return [e for p in graph.pages for e in (p.elements or [])] + [e for s in graph.surfaces for e in s.elements]


def opened_surfaces(graph: Graph) -> set[str]:
    return {e.opens for e in _all_elements(graph) if e.opens}


def _is_on(surface: Surface, pattern: str) -> bool:
    """A param entry names a page, not a family of pages, so only entries with a wildcard match by pattern."""
    entries = surface.on or []
    return any(entry == pattern or ("*" in entry and match_pattern(entry, pattern) is not None) for entry in entries)


def surfaces_on(context: PageContext) -> list[Surface]:
    graph, page = context.graph, context.page
    pattern = context.pattern if context.pattern is not None else page.path
    opened = context.opened if context.opened is not None else opened_surfaces(graph)
    present = [s for s in graph.surfaces if (_is_on(s, pattern) if s.on is not None else s.id not in opened)]
    ids = {s.id for s in present}
    grew = True
    while grew:
        grew = False
        for element in [*(page.elements or []), *(e for s in present for e in s.elements)]:
            if not element.opens or element.opens in ids:
                continue
            surface = next((s for s in graph.surfaces if s.id == element.opens), None)
            if surface is None or surface.on is not None:
                continue
            present.append(surface)
            ids.add(surface.id)
            grew = True
    return present


def _locate(
    context: PageContext, match: Callable[[GraphElement], bool], except_id: str | None = None
) -> Located | None:
    own = next((e for e in context.page.elements or [] if match(e)), None)
    if own is not None:
        return Located(own)
    for surface in surfaces_on(context):
        if surface.id == except_id:
            continue
        element = next((e for e in surface.elements if match(e)), None)
        if element is not None:
            return Located(element, surface)
    return None


def find_element(context: PageContext, element_id: str) -> Located | None:
    dot = element_id.find(".")
    if 0 < dot < len(element_id) - 1:
        surface_id, bare_id = element_id[:dot], element_id[dot + 1 :]
        surface = next((s for s in surfaces_on(context) if s.id == surface_id), None)
        element = (
            next((e for e in surface.elements if e.id == bare_id and selector_of(e) is not None), None)
            if surface is not None
            else None
        )
        if surface is not None and element is not None:
            return Located(element, surface)
    return _locate(context, lambda e: e.id == element_id and selector_of(e) is not None)


def find_by_selector(context: PageContext, selector: str) -> Located | None:
    return _locate(context, lambda e: selector_of(e) == selector)


def find_control_to(context: PageContext, path: str) -> Located | None:
    return _locate(context, lambda e: e.to == path and selector_of(e) is not None)


def opener_located(context: PageContext, surface_id: str) -> Located | None:
    """The element that opens the surface, with the surface it sits in (none when it is on the page)."""
    return _locate(context, lambda e: e.opens == surface_id and selector_of(e) is not None, surface_id)
