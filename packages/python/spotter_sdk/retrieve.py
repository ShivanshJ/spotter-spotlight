"""Targeted lexical retrieval over the per-request view: prunes the graph into a minimal JSON sub-graph
(same pages/surfaces/actions shape) keeping matched elements inside their real parent and opener chains.
Mirrors ``src/agent/retrieve.ts``."""

import re
from collections import deque
from dataclasses import dataclass, field
from typing import Any

from .graph import GraphAction, GraphElement, Page, Param, Surface, is_read_only_action, is_request_action
from .js_json import js_stringify
from .lookup import Located, PageContext, find_control_to, find_element, selector_of, surfaces_on, title_of
from .steps import located_chain
from .text import inline
from .types import ToolObservation, Turn
from .view import GraphView, current_context, current_page, page_context, page_of_pattern, path_of_pattern

_MAX_MATCHED_PAGES = 5
_MAX_MATCHED_SURFACES = 4
_MAX_MATCHED_CONTROLS = 6
_MAX_MATCHED_ACTIONS = 6
_MAX_LISTED_PAGES = 5
_MAX_OWNING_PAGES = 2
_MAX_ROUTE_DEPTH = 3
_MAX_RECENT_MESSAGES = 2
_PREFIX_MIN_LENGTH = 4
_PREFIX_STRENGTH = 0.6
_STRONG_MATCH_SCORE = 4.0
_STRONG_PAGE_SCORE = 8.0
_MIN_RELATIVE_SCORE = 0.5
_MIN_RELATIVE_PAGE_SCORE = 0.4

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
        "from", "into", "about", "here", "there", "some", "any", "turn", "switch", "get", "let",
        "its", "not", "no", "yes", "ok", "okay", "again", "still", "just", "did", "does", "has", "have", "but",
        "now", "then", "they", "them", "didn", "doesn", "isn",
    }
)


@dataclass(frozen=True)
class MapSliceOptions:
    query: str
    history: list[Turn] = field(default_factory=list)
    observations: list[ToolObservation] = field(default_factory=list)


@dataclass(frozen=True)
class _ScoredControl:
    element: GraphElement
    score: float
    index: int


@dataclass
class _PageBucket:
    page: Page
    controls: list[GraphElement] = field(default_factory=list)
    seen: set[str] = field(default_factory=set)


@dataclass
class _SurfaceBucket:
    surface: Surface
    controls: list[GraphElement] = field(default_factory=list)
    seen: set[str] = field(default_factory=set)


@dataclass
class _Collector:
    pages: dict[str, _PageBucket]
    surfaces: dict[str, _SurfaceBucket]
    presence: dict[str, list[str]]
    page_paths: set[str]


@dataclass(frozen=True)
class _BfsEntry:
    context: PageContext
    depth: int
    first_link: Located | None = None


def build_map_slice(view: GraphView, actions: list[GraphAction], options: MapSliceOptions) -> dict[str, Any]:
    """Return the pruned JSON sub-graph for this turn, falling back to a compact index on 0 hits."""
    queries = [options.query, *_recent_user_texts(options.history)]
    if options.observations:
        return _observation_slice(view, actions, queries)
    direct = retrieve_graph_slice(view, actions, queries)
    return direct if direct is not None else _fallback_index_slice(view, actions)


def build_site_map(view: GraphView, actions: list[GraphAction]) -> str:
    """Everything the agent can search for, without details, so it knows which words the app uses."""
    presence = _surface_presence(view)
    pages = [_outline_line(p.path, title_of(p)) for p in [*view.graph.pages, *view.dynamic_pages]]
    surfaces = [
        _outline_line(s.id, s.description or "") for s in view.graph.surfaces if s.elements and s.id in presence
    ]
    lines = ["Pages:", *pages]
    if surfaces:
        lines += ["Shared surfaces:", *surfaces]
    if actions:
        lines.append(f"Actions: {', '.join(a.name for a in actions)}")
    return "\n".join(lines)


def retrieve_graph_slice(view: GraphView, actions: list[GraphAction], queries: list[str]) -> dict[str, Any] | None:
    """Prune the per-request view into matching pages, parent/opener surfaces, and runnable actions.
    Each query is searched on its own and results merge in order, so the first query's matches lead."""
    collector = _create_collector(view)
    matched: dict[str, GraphAction] = {}
    for terms in map(_query_terms, queries):
        if not terms:
            continue
        top_page_score = _collect_matched_pages(view, terms, collector)
        _collect_matched_surfaces(view, (terms, top_page_score), collector)
        for action in _collect_matched_actions(view, actions, (terms, collector)):
            matched.setdefault(action.name, action)
    matched_actions = list(matched.values())
    if not collector.pages and not collector.surfaces and not matched_actions:
        return None
    return _assemble_slice(view, collector, matched_actions)


def serialize_map_slice(graph_slice: dict[str, Any]) -> str:
    return js_stringify(graph_slice)


def _recent_user_texts(history: list[Turn]) -> list[str]:
    """A follow-up like "redo it" names nothing, so the messages before it are searched too, newest first."""
    texts = [turn.text for turn in history if turn.role == "user"]
    return texts[-_MAX_RECENT_MESSAGES:][::-1]


def _outline_line(name: str, detail: str) -> str:
    text = inline(detail)
    return f"- {name}: {text}" if text else f"- {name}"


def _observation_slice(view: GraphView, actions: list[GraphAction], queries: list[str]) -> dict[str, Any]:
    index = _fallback_index_slice(view, actions)
    direct = retrieve_graph_slice(view, actions, queries)
    if direct is None:
        return index
    pages_by_path = {p["path"]: p for p in direct["pages"]}
    surfaces_by_id = {s["id"]: s for s in direct["surfaces"]}
    result: dict[str, Any] = {}
    if "app" in index:
        result["app"] = index["app"]
    result["pages"] = [pages_by_path.get(p["path"], p) for p in index["pages"]]
    if "record_pages" in index:
        result["record_pages"] = index["record_pages"]
    result["surfaces"] = [surfaces_by_id.get(s["id"], s) for s in index["surfaces"]]
    result["actions"] = index["actions"]
    if "current" in index:
        result["current"] = index["current"]
    return result


def _fallback_index_slice(view: GraphView, actions: list[GraphAction]) -> dict[str, Any]:
    presence = _surface_presence(view)
    result: dict[str, Any] = {}
    app = _app_section(view)
    if app:
        result["app"] = app
    result["pages"] = [_to_pruned_page(page, [], set()) for page in view.graph.pages]
    if _has_read_api(actions):
        record_pages = _record_pages_section(view)
        if record_pages:
            result["record_pages"] = record_pages
    result["surfaces"] = [
        _to_pruned_surface(s, view, (presence[s.id], [], set()))
        for s in view.graph.surfaces
        if s.elements and s.id in presence
    ]
    result["actions"] = [_to_pruned_action(action, view) for action in actions]
    current = _current_section(view, presence)
    if current:
        result["current"] = current
    return result


def _create_collector(view: GraphView) -> _Collector:
    return _Collector(
        pages={},
        surfaces={},
        presence=_surface_presence(view),
        page_paths={p.path for p in view.graph.pages},
    )


def _add_page(collector: _Collector, page: Page, controls: list[GraphElement] | None = None) -> None:
    bucket = collector.pages.setdefault(page.path, _PageBucket(page))
    for control in controls or []:
        if control.id in bucket.seen:
            continue
        bucket.seen.add(control.id)
        bucket.controls.append(control)


def _add_surface(collector: _Collector, surface: Surface, controls: list[GraphElement]) -> None:
    bucket = collector.surfaces.setdefault(surface.id, _SurfaceBucket(surface))
    for control in controls:
        if control.id in bucket.seen:
            continue
        bucket.seen.add(control.id)
        bucket.controls.append(control)


def _add_located_with_openers(context: PageContext, located: Located, collector: _Collector) -> None:
    for item in located_chain(context, located):
        if item.surface is not None:
            _add_surface(collector, item.surface, [item.element])
        else:
            _add_page(collector, context.page, [item.element])


def _collect_matched_pages(view: GraphView, terms: list[str], collector: _Collector) -> float:
    scored: list[tuple[float, int, Page, list[GraphElement]]] = []
    for index, page in enumerate(view.graph.pages):
        matched_controls = _rank_controls(page.elements or [], terms)
        control_score = matched_controls[0].score if matched_controls else 0.0
        control_floor = control_score * _MIN_RELATIVE_SCORE if control_score >= _STRONG_MATCH_SCORE else 0.0
        controls = [c.element for c in matched_controls if c.score >= control_floor][:_MAX_MATCHED_CONTROLS]
        score = _score_page_fields(page, terms) + control_score
        if score > 0:
            scored.append((score, index, page, controls))
    if not scored:
        return 0.0
    scored.sort(key=lambda item: (-item[0], item[1]))
    top_score = scored[0][0]
    page_floor = top_score * _MIN_RELATIVE_PAGE_SCORE if top_score >= _STRONG_PAGE_SCORE else 0.0
    top = [item for item in scored if item[0] >= page_floor][:_MAX_MATCHED_PAGES]
    for _, _, page, controls in top:
        _add_page(collector, page, controls)
        _collect_route_surfaces(view, page, collector)
    return top_score


def _collect_matched_surfaces(
    view: GraphView, match: tuple[list[str], float], collector: _Collector
) -> None:
    terms, top_page_score = match
    candidates: list[tuple[float, int, Surface, list[str], list[_ScoredControl]]] = []
    for index, surface in enumerate(view.graph.surfaces):
        present_on = collector.presence.get(surface.id)
        if not present_on:
            continue
        non_nav = [e for e in surface.elements if not e.to or e.to not in collector.page_paths]
        matched = _rank_controls(non_nav, terms)
        if not matched:
            continue
        candidates.append((matched[0].score, index, surface, present_on, matched))
    if not candidates:
        return
    max_score = max(top_page_score, *(c[0] for c in candidates))
    floor = max_score * _MIN_RELATIVE_SCORE if max_score >= _STRONG_MATCH_SCORE else 0.0
    kept = [c for c in candidates if c[0] >= floor]
    kept.sort(key=lambda item: (-item[0], item[1]))
    current = current_page(view)
    for _, _, surface, present_on, matched in kept[:_MAX_MATCHED_SURFACES]:
        controls = [c.element for c in matched if c.score >= floor][:_MAX_MATCHED_CONTROLS]
        on_current = current is not None and current.path in present_on
        if not on_current:
            _ensure_owning_pages(view, present_on, collector)
        host_path = current.path if on_current and current is not None else present_on[0]
        host_page = next((p for p in view.graph.pages if p.path == host_path), None)
        if host_page is not None:
            _add_surface_with_openers(page_context(view, host_page), (surface, controls), collector)


def _add_surface_with_openers(
    context: PageContext, entry: tuple[Surface, list[GraphElement]], collector: _Collector
) -> None:
    surface, controls = entry
    if controls:
        for item in located_chain(context, Located(controls[0], surface)):
            if item.surface is not None and item.surface.id != surface.id:
                _add_surface(collector, item.surface, [item.element])
            elif item.surface is None:
                _add_page(collector, context.page, [item.element])
    _add_surface(collector, surface, controls)


def _ensure_owning_pages(view: GraphView, present_on: list[str], collector: _Collector) -> None:
    added = 0
    for path in present_on:
        if added >= _MAX_OWNING_PAGES:
            break
        page = next((p for p in view.graph.pages if p.path == path), None)
        if page is None:
            continue
        _add_page(collector, page)
        if added == 0:
            _collect_route_surfaces(view, page, collector)
        added += 1


def _collect_matched_actions(
    view: GraphView, actions: list[GraphAction], query_state: tuple[list[str], _Collector]
) -> list[GraphAction]:
    terms, collector = query_state
    matched_ids = _matched_control_ids(collector)
    scored: list[tuple[float, int, GraphAction]] = []
    for index, action in enumerate(actions):
        field_score = _score_action_fields(action, terms)
        control_boost = 1.0 if action.element and action.element in matched_ids else 0.0
        score = field_score + control_boost
        if score > 0:
            scored.append((score, index, action))
    scored.sort(key=lambda item: (-item[0], item[1]))
    kept = [action for _, _, action in scored[:_MAX_MATCHED_ACTIONS]]
    dynamic_hit = any(_score_page_fields(page, terms) > 0 for page in view.dynamic_pages)
    if dynamic_hit and not _has_read_api(kept):
        reads = [a for a in actions if is_request_action(a) and is_read_only_action(a)]
        kept = [*kept, *reads[: _MAX_MATCHED_ACTIONS - len(kept)]]
    for action in kept:
        _attach_action_location(view, action, collector)
    return kept


def _attach_action_location(view: GraphView, action: GraphAction, collector: _Collector) -> None:
    if not action.page:
        return
    page = page_of_pattern(view, action.page)
    if page is None:
        return
    ctx = page_context(view, page)
    located = find_element(ctx, action.element) if action.element else None
    if located is not None:
        _add_located_with_openers(ctx, located, collector)
    else:
        _add_page(collector, page)
    _collect_route_surfaces(view, page, collector)


def _matched_control_ids(collector: _Collector) -> set[str]:
    return {
        *(c.id for bucket in collector.pages.values() for c in bucket.controls),
        *(c.id for bucket in collector.surfaces.values() for c in bucket.controls),
    }


def _collect_route_surfaces(view: GraphView, target: Page, collector: _Collector) -> None:
    current_path = view.current.page.path
    if not current_path or current_path == target.path:
        return
    current_ctx = current_context(view)
    direct = find_control_to(current_ctx, target.path)
    if direct is not None:
        _add_route_chain(current_ctx, direct, collector)
        return
    parent_hit = _first_reachable_ancestor(view, target)
    if parent_hit is not None:
        _add_route_chain(current_ctx, parent_hit, collector)
        return
    bfs_first = _first_bfs_link(view, target)
    if bfs_first is not None:
        _add_route_chain(current_ctx, bfs_first, collector)


def _add_route_chain(context: PageContext, located: Located, collector: _Collector) -> None:
    for item in located_chain(context, located):
        if item.surface is not None:
            _add_surface(collector, item.surface, [item.element])


def _first_reachable_ancestor(view: GraphView, target: Page) -> Located | None:
    current_ctx = current_context(view)
    seen = {target.path}
    cursor = target
    while len(seen) <= _MAX_ROUTE_DEPTH and cursor.parent:
        parent = next((p for p in view.graph.pages if p.path == cursor.parent), None)
        if parent is None or parent.path in seen:
            break
        seen.add(parent.path)
        if parent.path == current_ctx.page.path:
            return None
        direct = find_control_to(current_ctx, parent.path)
        if direct is not None:
            return direct
        cursor = parent
    return None


def _first_bfs_link(view: GraphView, target: Page) -> Located | None:
    pages_by_path = {p.path: p for p in view.graph.pages}
    current_ctx = current_context(view)
    visited = {current_ctx.page.path}
    queue = deque([_BfsEntry(current_ctx, 0, None)])
    while queue:
        node = queue.popleft()
        if node.depth >= _MAX_ROUTE_DEPTH:
            continue
        for target_path, located in _outgoing_links(node.context, pages_by_path):
            if target_path in visited:
                continue
            visited.add(target_path)
            first_link = node.first_link if node.first_link is not None else located
            if target_path == target.path:
                return first_link
            next_page = pages_by_path.get(target_path)
            if next_page is not None:
                queue.append(_BfsEntry(page_context(view, next_page), node.depth + 1, first_link))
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


def _assemble_slice(view: GraphView, collector: _Collector, actions: list[GraphAction]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    app = _app_section(view)
    if app:
        result["app"] = app
    result["pages"] = [
        _to_pruned_page(bucket.page, bucket.controls, collector.page_paths) for bucket in collector.pages.values()
    ]
    if _has_read_api(actions):
        record_pages = _record_pages_section(view)
        if record_pages:
            result["record_pages"] = record_pages
    result["surfaces"] = [
        _to_pruned_surface(
            bucket.surface, view, (collector.presence.get(bucket.surface.id, []), bucket.controls, collector.page_paths)
        )
        for bucket in collector.surfaces.values()
    ]
    result["actions"] = [_to_pruned_action(action, view) for action in actions]
    shown_surface_ids = {s["id"] for s in result["surfaces"]}
    current = _current_section(view, collector.presence, shown_surface_ids)
    if current:
        result["current"] = current
    return result


def _app_section(view: GraphView) -> dict[str, str] | None:
    app = view.graph.app
    name = inline(app.name or "") if app else ""
    if not name:
        return None
    item: dict[str, str] = {"name": name}
    description = inline(app.description or "") if app else ""
    if description:
        item["description"] = description
    return item


def _record_pages_section(view: GraphView) -> list[dict[str, Any]] | None:
    if not view.dynamic_pages:
        return None
    return [_to_pruned_page(page, [], set()) for page in view.dynamic_pages]


def _current_section(
    view: GraphView, presence: dict[str, list[str]], shown_surface_ids: set[str] | None = None
) -> dict[str, Any] | None:
    path = view.current.page.path
    if not path:
        return None
    item: dict[str, Any] = {"path": path}
    page = current_page(view)
    if page is not None:
        item["title"] = inline(title_of(page))
    direct_surfaces = [
        s.id
        for s in surfaces_on(current_context(view))
        if s.id in presence
        and (shown_surface_ids is None or s.id in shown_surface_ids)
        and (s.on is not None or s.id not in view.opened)
    ]
    if direct_surfaces:
        item["surfaces"] = direct_surfaces
    return item


def _surface_presence(view: GraphView) -> dict[str, list[str]]:
    presence: dict[str, list[str]] = {}
    for page in view.graph.pages:
        for surface in surfaces_on(page_context(view, page)):
            presence.setdefault(surface.id, []).append(page.path)
    return presence


def _has_read_api(actions: list[GraphAction]) -> bool:
    return any(is_request_action(a) and is_read_only_action(a) for a in actions)


def _to_pruned_page(page: Page, controls: list[GraphElement], page_paths: set[str]) -> dict[str, Any]:
    item: dict[str, Any] = {"path": page.path, "title": inline(title_of(page))}
    description = inline(page.description or "")
    if description:
        item["description"] = description
    keywords = [w for w in (inline(k) for k in page.keywords or []) if w]
    if keywords:
        item["keywords"] = keywords
    if page.parent:
        item["parent"] = page.parent
    elements = [_to_pruned_element(c, page_paths) for c in controls]
    if elements:
        item["elements"] = elements
    return item


def _to_pruned_surface(
    surface: Surface,
    view: GraphView,
    detail: tuple[list[str], list[GraphElement], set[str]],
) -> dict[str, Any]:
    present_on, controls, page_paths = detail
    item: dict[str, Any] = {"id": surface.id}
    description = inline(surface.description or "")
    if description:
        item["description"] = description
    item.update(_surface_presence_fields(surface, view, present_on))
    elements = [_to_pruned_element(c, page_paths) for c in controls]
    if elements:
        item["elements"] = elements
    return item


def _surface_presence_fields(surface: Surface, view: GraphView, present_on: list[str]) -> dict[str, Any]:
    if surface.on is None and surface.id in view.opened:
        return {}
    if len(present_on) == len(view.graph.pages) and present_on:
        return {"everyPage": True}
    if len(present_on) > _MAX_LISTED_PAGES:
        return {"pageCount": len(present_on)}
    return {"on": present_on} if present_on else {}


def _to_pruned_element(element: GraphElement, page_paths: set[str]) -> dict[str, Any]:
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


def _to_pruned_params(params: dict[str, Param] | None) -> dict[str, dict[str, Any]] | None:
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


def _to_pruned_action(action: GraphAction, view: GraphView) -> dict[str, Any]:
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
    params = _to_pruned_params(action.params)
    if params:
        item["params"] = params
    if action.required:
        item["required"] = list(action.required)
    returns = inline(action.returns) if action.returns else ""
    if returns:
        item["returns"] = returns
    return item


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
