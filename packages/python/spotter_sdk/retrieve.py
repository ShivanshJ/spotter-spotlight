"""Targeted lexical retrieval over the per-request view. Mirrors ``src/agent/retrieve.ts``."""

import re
from collections import deque
from dataclasses import dataclass
from typing import Any

from .graph import GraphAction, GraphElement, Page, Param, Surface, is_read_only_action, is_request_action
from .js_json import js_stringify
from .lookup import Located, PageContext, find_control_to, selector_of, surfaces_on, title_of
from .steps import located_chain
from .text import inline
from .view import GraphView, current_context, current_page, page_context, path_of_pattern

_MAX_MATCHED_PAGES = 4
_MAX_MATCHED_CONTROLS = 6
_MAX_MATCHED_ACTIONS = 6
_MAX_ROUTE_DEPTH = 3
_PREFIX_MIN_LENGTH = 4
_PREFIX_STRENGTH = 0.6

_WEIGHT_PAGE_TITLE = 5
_WEIGHT_PAGE_KEYWORDS = 4
_WEIGHT_PAGE_PATH = 3
_WEIGHT_PAGE_DESCRIPTION = 2
_WEIGHT_CONTROL_LABEL = 4
_WEIGHT_CONTROL_ID = 3
_WEIGHT_CONTROL_DESCRIPTION = 2
_WEIGHT_ACTION_NAME = 5
_WEIGHT_ACTION_KEYWORDS = 4
_WEIGHT_ACTION_DESCRIPTION = 3
_WEIGHT_ACTION_PARAMS = 2
_WEIGHT_ACTION_RETURNS = 1

_CAMEL_BOUNDARY = re.compile(r"([a-z0-9])([A-Z])")
_WORD_RUN = re.compile(r"[^\W_]+")
_SIBILANT_ES = re.compile(r"(?:sh|ch|x|z)es$")

_STOP_WORDS = frozenset(
    {
        "a", "an", "the", "to", "in", "on", "of", "for", "is", "it", "my", "me", "do", "go",
        "be", "am", "are", "was", "at", "by", "as", "or", "and", "if", "so", "we", "you",
        "your", "our", "can", "could", "would", "should", "will", "how", "where", "what",
        "which", "who", "please", "want", "need", "this", "that", "these", "those", "with",
        "from", "into", "about", "here", "there", "some", "any", "turn", "get", "let",
    }
)


@dataclass(frozen=True)
class _ScoredControl:
    element: GraphElement
    score: float
    index: int


@dataclass(frozen=True)
class _SurfaceEntry:
    surface: Surface
    controls: list[GraphElement]


@dataclass(frozen=True)
class _SurfaceHit:
    surface: Surface
    controls: list[GraphElement]
    score: float


@dataclass(frozen=True)
class _RouteInfo:
    steps: list[dict[str, Any]]
    surfaces: list[_SurfaceEntry]


@dataclass(frozen=True)
class _PageCandidate:
    page: Page
    index: int
    score: float
    controls: list[GraphElement]
    surface_hits: list[_SurfaceEntry]


@dataclass(frozen=True)
class _BfsNode:
    context: PageContext
    depth: int
    steps: list[dict[str, Any]]
    surfaces: list[_SurfaceEntry]


def retrieve_graph_slice(view: GraphView, actions: list[GraphAction], query: str) -> dict[str, Any]:
    """Return a compact, grounded slice of matching pages, controls, route edges, and runnable actions."""
    terms = _query_terms(query)
    if not terms:
        return {"matches": [], "actions": []}
    page_paths = {p.path for p in view.graph.pages}
    surface_hits_by_page = _collect_surface_hits(view, terms, page_paths)
    candidates = _rank_pages(view, terms, surface_hits_by_page)
    matches = [_build_match(view, candidate, page_paths) for candidate in candidates]
    matched_control_ids = {
        *(c["id"] for m in matches for c in m["controls"]),
        *(c["id"] for m in matches for s in m["surfaces"] for c in s["controls"]),
    }
    retrieved_actions = [
        _to_retrieved_action(action, view)
        for action in _rank_actions(actions, terms, matched_control_ids)
    ]
    return {"matches": matches, "actions": retrieved_actions}


def format_graph_slice(graph_slice: dict[str, Any]) -> str:
    if not graph_slice.get("matches") and not graph_slice.get("actions"):
        return ""
    header = (
        "Retrieved graph slice for this request "
        "(exact entries from the app map; controls[].id, page.path, and actions[].name are valid):"
    )
    return f"{header}\n{js_stringify(graph_slice)}"


def _rank_pages(
    view: GraphView, terms: list[str], surface_hits_by_page: dict[str, dict[str, _SurfaceHit]]
) -> list[_PageCandidate]:
    candidates: list[_PageCandidate] = []
    for index, page in enumerate(view.graph.pages):
        matched_controls = _rank_controls(page.elements or [], terms)
        own_control_score = matched_controls[0].score if matched_controls else 0.0
        page_hits = surface_hits_by_page.get(page.path)
        surface_score = max((h.score for h in page_hits.values()), default=0.0) if page_hits else 0.0
        score = _score_page_fields(page, terms) + own_control_score + surface_score
        if score <= 0:
            continue
        candidates.append(
            _PageCandidate(
                page=page,
                index=index,
                score=score,
                controls=[c.element for c in matched_controls[:_MAX_MATCHED_CONTROLS]],
                surface_hits=(
                    [_SurfaceEntry(h.surface, h.controls) for h in page_hits.values()]
                    if page_hits
                    else []
                ),
            )
        )
    candidates.sort(key=lambda item: (-item.score, item.index))
    return candidates[:_MAX_MATCHED_PAGES]


def _build_match(view: GraphView, candidate: _PageCandidate, page_paths: set[str]) -> dict[str, Any]:
    route = _route_from_current(view, candidate.page)
    page_openers, matched_surfaces = _resolve_surface_openers(
        page_context(view, candidate.page), candidate.surface_hits
    )
    controls = _deduplicate_controls([*candidate.controls, *page_openers])
    surfaces = _merge_surfaces([*route.surfaces, *matched_surfaces], page_paths)
    return {
        "page": _to_retrieved_page(candidate.page),
        "controls": [_to_retrieved_control(c, page_paths) for c in controls],
        "surfaces": surfaces,
        "route_from_current": route.steps,
    }


def _collect_surface_hits(
    view: GraphView, terms: list[str], page_paths: set[str]
) -> dict[str, dict[str, _SurfaceHit]]:
    by_page: dict[str, dict[str, _SurfaceHit]] = {}
    presence = _surface_presence(view)
    current = current_page(view)
    for surface in view.graph.surfaces:
        pages = presence.get(surface.id)
        if not pages:
            continue
        non_nav = [e for e in surface.elements if not e.to or e.to not in page_paths]
        matched = _rank_controls(non_nav, terms)
        if not matched:
            continue
        controls = [c.element for c in matched[:_MAX_MATCHED_CONTROLS]]
        for target_path in _target_pages_for_surface(surface, pages, current):
            by_page.setdefault(target_path, {})[surface.id] = _SurfaceHit(surface, controls, matched[0].score)
    return by_page


def _target_pages_for_surface(surface: Surface, pages: list[str], current: Page | None) -> list[str]:
    """Shared surfaces present on the current page attach there so they don't fan out to every page."""
    if surface.on is not None and len(pages) <= 2:
        return pages
    if current is not None and current.path in pages:
        return [current.path]
    return [pages[0]]


def _surface_presence(view: GraphView) -> dict[str, list[str]]:
    presence: dict[str, list[str]] = {}
    for page in view.graph.pages:
        for surface in surfaces_on(page_context(view, page)):
            presence.setdefault(surface.id, []).append(page.path)
    return presence


def _deduplicate_controls(controls: list[GraphElement]) -> list[GraphElement]:
    seen: set[str] = set()
    kept: list[GraphElement] = []
    for control in controls:
        if control.id in seen:
            continue
        seen.add(control.id)
        kept.append(control)
    return kept


def _resolve_surface_openers(
    context: PageContext, entries: list[_SurfaceEntry]
) -> tuple[list[GraphElement], list[_SurfaceEntry]]:
    page_openers: list[GraphElement] = []
    surfaces: list[_SurfaceEntry] = []
    for entry in entries:
        if entry.controls:
            for item in located_chain(context, Located(entry.controls[0], entry.surface)):
                if item.surface is None:
                    page_openers.append(item.element)
                elif item.surface.id != entry.surface.id:
                    surfaces.append(_SurfaceEntry(item.surface, [item.element]))
        surfaces.append(entry)
    return page_openers, surfaces


def _merge_surfaces(entries: list[_SurfaceEntry], page_paths: set[str]) -> list[dict[str, Any]]:
    by_id: dict[str, tuple[Surface, list[GraphElement], set[str]]] = {}
    for entry in entries:
        surface, controls, seen = by_id.setdefault(entry.surface.id, (entry.surface, [], set()))
        for control in entry.controls:
            if control.id in seen:
                continue
            seen.add(control.id)
            controls.append(control)
    merged: list[dict[str, Any]] = []
    for surface, controls, _ in by_id.values():
        item: dict[str, Any] = {"id": surface.id}
        description = inline(surface.description or "")
        if description:
            item["description"] = description
        item["controls"] = [_to_retrieved_control(c, page_paths) for c in controls]
        merged.append(item)
    return merged


def _route_from_current(view: GraphView, target: Page) -> _RouteInfo:
    current_path = view.current.page.path
    if not current_path or current_path == target.path:
        return _RouteInfo([], [])
    current_ctx = current_context(view)
    direct = find_control_to(current_ctx, target.path)
    if direct is not None:
        return _route_from_located(current_ctx, direct)
    by_parents = _route_by_parents(view, target)
    if by_parents is not None:
        return by_parents
    by_bfs = _route_by_bfs(view, target)
    if by_bfs is not None:
        return by_bfs
    return _RouteInfo([{"label": title_of(target), "to": target.path}], [])


def _route_by_parents(view: GraphView, target: Page) -> _RouteInfo | None:
    current_ctx = current_context(view)
    chain = [target]
    cursor = target
    while len(chain) <= _MAX_ROUTE_DEPTH and cursor.parent:
        parent = next((p for p in view.graph.pages if p.path == cursor.parent), None)
        if parent is None or any(p.path == parent.path for p in chain):
            break
        chain.insert(0, parent)
        if parent.path == current_ctx.page.path or find_control_to(current_ctx, parent.path) is not None:
            return _assemble_chain_route(view, chain)
        cursor = parent
    return None


def _assemble_chain_route(view: GraphView, chain: list[Page]) -> _RouteInfo:
    current_ctx = current_context(view)
    steps: list[dict[str, Any]] = []
    surfaces: list[_SurfaceEntry] = []
    if chain[0].path != current_ctx.page.path:
        first = find_control_to(current_ctx, chain[0].path)
        if first is not None:
            part = _route_from_located(current_ctx, first)
            steps.extend(part.steps)
            surfaces.extend(part.surfaces)
        else:
            steps.append({"label": title_of(chain[0]), "to": chain[0].path})
    for index in range(len(chain) - 1):
        from_page = chain[index]
        next_page = chain[index + 1]
        is_current = from_page.path == current_ctx.page.path
        ctx = current_ctx if is_current else page_context(view, from_page)
        link = find_control_to(ctx, next_page.path)
        if link is not None:
            part = _route_from_located(ctx, link)
            steps.extend(part.steps)
            if is_current:
                surfaces.extend(part.surfaces)
        else:
            steps.append({"label": title_of(next_page), "to": next_page.path})
    return _RouteInfo(steps, surfaces)


def _route_by_bfs(view: GraphView, target: Page) -> _RouteInfo | None:
    pages_by_path = {p.path: p for p in view.graph.pages}
    current_ctx = current_context(view)
    visited = {current_ctx.page.path}
    queue = deque([_BfsNode(current_ctx, 0, [], [])])
    while queue:
        node = queue.popleft()
        if node.depth >= _MAX_ROUTE_DEPTH:
            continue
        for target_path, located in _outgoing_links(node.context, pages_by_path):
            if target_path in visited:
                continue
            visited.add(target_path)
            hop = _route_from_located(node.context, located)
            steps = [*node.steps, *hop.steps]
            surfaces = [*node.surfaces, *hop.surfaces] if node.depth == 0 else list(node.surfaces)
            if target_path == target.path:
                return _RouteInfo(steps, surfaces)
            next_page = pages_by_path.get(target_path)
            if next_page is not None:
                queue.append(_BfsNode(page_context(view, next_page), node.depth + 1, steps, surfaces))
    return None


def _outgoing_links(context: PageContext, pages_by_path: dict[str, Page]) -> list[tuple[str, Located]]:
    seen: set[str] = set()
    links: list[tuple[str, Located]] = []

    def collect(elements: list[GraphElement], surface: Surface | None = None) -> None:
        for element in elements:
            if not element.to or element.to not in pages_by_path or element.to in seen or selector_of(element) is None:
                continue
            seen.add(element.to)
            links.append((element.to, Located(element, surface)))

    collect(context.page.elements or [])
    for surface in surfaces_on(context):
        collect(surface.elements, surface)
    return links


def _route_from_located(context: PageContext, located: Located) -> _RouteInfo:
    chain = located_chain(context, located)
    steps: list[dict[str, Any]] = []
    surfaces: list[_SurfaceEntry] = []
    for index, item in enumerate(chain):
        is_last = index == len(chain) - 1
        label = inline(item.element.label)
        if is_last and item.element.to:
            steps.append({"label": label, "to": item.element.to})
        elif item.element.opens:
            steps.append({"label": label, "opens": item.element.opens})
        elif item.element.to:
            steps.append({"label": label, "to": item.element.to})
        if item.surface is not None:
            surfaces.append(_SurfaceEntry(item.surface, [item.element]))
    return _RouteInfo(steps, surfaces)


def _rank_actions(
    actions: list[GraphAction], terms: list[str], matched_control_ids: set[str]
) -> list[GraphAction]:
    scored: list[tuple[float, int, GraphAction]] = []
    for index, action in enumerate(actions):
        field_score = _score_action_fields(action, terms)
        control_boost = 1.0 if action.element and action.element in matched_control_ids else 0.0
        score = field_score + control_boost
        if score > 0:
            scored.append((score, index, action))
    scored.sort(key=lambda item: (-item[0], item[1]))
    return [action for _, _, action in scored[:_MAX_MATCHED_ACTIONS]]


def _rank_controls(elements: list[GraphElement], terms: list[str]) -> list[_ScoredControl]:
    scored = [
        _ScoredControl(element, _score_control_fields(element, terms), index)
        for index, element in enumerate(elements)
    ]
    kept = [item for item in scored if item.score > 0]
    kept.sort(key=lambda item: (-item.score, item.index))
    return kept


def _score_page_fields(page: Page, terms: list[str]) -> float:
    keywords = " ".join(page.keywords or [])
    return (
        _score_field(title_of(page), terms, _WEIGHT_PAGE_TITLE)
        + _score_field(keywords, terms, _WEIGHT_PAGE_KEYWORDS)
        + _score_field(page.path, terms, _WEIGHT_PAGE_PATH)
        + _score_field(page.description or "", terms, _WEIGHT_PAGE_DESCRIPTION)
    )


def _score_control_fields(element: GraphElement, terms: list[str]) -> float:
    return (
        _score_field(element.label, terms, _WEIGHT_CONTROL_LABEL)
        + _score_field(element.id, terms, _WEIGHT_CONTROL_ID)
        + _score_field(element.description or "", terms, _WEIGHT_CONTROL_DESCRIPTION)
    )


def _score_action_fields(action: GraphAction, terms: list[str]) -> float:
    keywords = " ".join(action.keywords or [])
    param_parts: list[str] = []
    for name, param in (action.params or {}).items():
        param_parts.append(name)
        if param.description:
            param_parts.append(param.description)
        if param.enum:
            param_parts.extend(str(value) for value in param.enum)
    return (
        _score_field(action.name, terms, _WEIGHT_ACTION_NAME)
        + _score_field(keywords, terms, _WEIGHT_ACTION_KEYWORDS)
        + _score_field(action.description, terms, _WEIGHT_ACTION_DESCRIPTION)
        + _score_field(" ".join(param_parts), terms, _WEIGHT_ACTION_PARAMS)
        + _score_field(action.returns or "", terms, _WEIGHT_ACTION_RETURNS)
    )


def _to_retrieved_page(page: Page) -> dict[str, Any]:
    item: dict[str, Any] = {"path": page.path, "title": inline(title_of(page))}
    description = inline(page.description or "")
    if description:
        item["description"] = description
    keywords = [w for w in (inline(k) for k in page.keywords or []) if w]
    if keywords:
        item["keywords"] = keywords
    if page.parent:
        item["parent"] = page.parent
    return item


def _to_retrieved_control(element: GraphElement, page_paths: set[str]) -> dict[str, Any]:
    item: dict[str, Any] = {"id": element.id, "label": inline(element.label)}
    if element.role:
        item["role"] = element.role
    description = inline(element.description or "")
    if description:
        item["description"] = description
    if element.to and element.to in page_paths:
        item["to"] = element.to
    if element.opens:
        item["opens"] = element.opens
    if element.reveals is True:
        item["reveals"] = True
    return item


def _to_retrieved_params(params: dict[str, Param] | None) -> dict[str, dict[str, Any]] | None:
    if not params:
        return None
    result: dict[str, dict[str, Any]] = {}
    for name, param in params.items():
        entry: dict[str, Any] = {}
        if param.type:
            entry["type"] = param.type
        if param.enum:
            entry["enum"] = list(param.enum)
        description = inline(param.description) if param.description else ""
        if description:
            entry["description"] = description
        result[name] = entry
    return result or None


def _to_retrieved_action(action: GraphAction, view: GraphView) -> dict[str, Any]:
    item: dict[str, Any] = {"name": action.name, "description": inline(action.description)}
    if action.run:
        item["run"] = action.run
    if is_request_action(action):
        item["readOnly"] = is_read_only_action(action)
    if action.confirm:
        item["confirm"] = True
    page = path_of_pattern(view, action.page) if action.page else None
    if page:
        item["page"] = page
    if action.element:
        item["element"] = action.element
    params = _to_retrieved_params(action.params)
    if params:
        item["params"] = params
    if action.required:
        item["required"] = list(action.required)
    returns = inline(action.returns) if action.returns else ""
    if returns:
        item["returns"] = returns
    return item


def _query_terms(query: str) -> list[str]:
    seen: set[str] = set()
    terms: list[str] = []
    for raw in _tokenize(query):
        if len(raw) < 2 or raw in _STOP_WORDS:
            continue
        normalized = _normalize_token(raw)
        if normalized in seen:
            continue
        seen.add(normalized)
        terms.append(normalized)
    return terms


def _tokenize(text: str) -> list[str]:
    if not text:
        return []
    split = _CAMEL_BOUNDARY.sub(r"\1 \2", text).lower()
    return _WORD_RUN.findall(split)


def _normalize_token(token: str) -> str:
    if len(token) > 4 and token.endswith("ies"):
        return f"{token[:-3]}y"
    if len(token) > 4 and _SIBILANT_ES.search(token):
        return token[:-2]
    if len(token) > 3 and token.endswith("s") and not token.endswith(("ss", "us", "is")):
        return token[:-1]
    return token


def _match_strength(query_term: str, field_token: str) -> float:
    if query_term == field_token:
        return 1.0
    if min(len(query_term), len(field_token)) >= _PREFIX_MIN_LENGTH and (
        query_term.startswith(field_token) or field_token.startswith(query_term)
    ):
        return _PREFIX_STRENGTH
    return 0.0


def _score_field(text: str, terms: list[str], weight: int) -> float:
    if not text:
        return 0.0
    field_tokens = [_normalize_token(t) for t in _tokenize(text)]
    if not field_tokens:
        return 0.0
    total = 0.0
    for term in terms:
        best = 0.0
        for token in field_tokens:
            strength = _match_strength(term, token)
            if strength > best:
                best = strength
            if best == 1.0:
                break
        total += best * weight
    return total
