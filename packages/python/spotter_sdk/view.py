"""The per-request view of the graph: routes the host's filter allows, with params filled from
the current page. Mirrors ``src/proxy/view.ts``; ``conformance/context-cases.json`` keeps them in step.
"""

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from .types import Route, SpotterConfig

_DYNAMIC = re.compile(r"(^|/)[:*]")


@dataclass(frozen=True)
class _Segment:
    kind: str
    value: str = ""
    optional: bool = False


@dataclass
class View:
    config: SpotterConfig
    pattern_of: dict[str, str] = field(default_factory=dict)


def _segments(path: str) -> list[str]:
    return [s for s in path.split("/") if s]


def _parse(pattern: str) -> list[_Segment]:
    out: list[_Segment] = []
    for s in _segments(pattern):
        if s.startswith("*"):
            out.append(_Segment("splat"))
        elif s.startswith(":"):
            out.append(_Segment("param", s[1:].removesuffix("?"), s.endswith("?")))
        else:
            out.append(_Segment("static", s))
    return out


def is_dynamic(path: str) -> bool:
    return bool(_DYNAMIC.search(path))


def current_pathname(url: str | None) -> str:
    if not url:
        return ""
    try:
        parts = urlsplit(url)
    except ValueError:
        return ""
    hash_path = parts.fragment.split("?")[0] if parts.fragment.startswith("/") else ""
    pathname = hash_path or parts.path or "/"
    if not pathname.startswith("/"):
        pathname = "/" + pathname
    return pathname.rstrip("/") or "/" if len(pathname) > 1 else pathname


def _match_from(segs: list[_Segment], parts: list[str], s: int, p: int) -> dict[str, str] | None:
    if s == len(segs):
        return {} if p == len(parts) else None
    seg = segs[s]
    if seg.kind == "splat":
        return {}
    if seg.kind == "static":
        return _match_from(segs, parts, s + 1, p + 1) if p < len(parts) and parts[p] == seg.value else None
    if p < len(parts):
        rest = _match_from(segs, parts, s + 1, p + 1)
        if rest is not None:
            return {seg.value: parts[p], **rest}
    return _match_from(segs, parts, s + 1, p) if seg.optional else None


def match_pattern(pattern: str, pathname: str) -> dict[str, str] | None:
    return _match_from(_parse(pattern), _segments(pathname), 0, 0)


def _specificity(pattern: str) -> int:
    return sum(3 if s.kind == "static" else 2 if s.kind == "param" else 1 for s in _parse(pattern))


def params_from_path(routes: list[Route], pathname: str) -> dict[str, str]:
    best: tuple[int, dict[str, str]] | None = None
    for route in routes:
        params = match_pattern(route.path, pathname)
        if params is None:
            continue
        score = _specificity(route.path)
        if best is None or score > best[0]:
            best = (score, params)
    return best[1] if best else {}


def _shares_static_prefix(segs: list[_Segment], parts: list[str], index: int) -> bool:
    saw_static = False
    for j in range(index):
        seg = segs[j]
        if seg.kind == "splat" or j >= len(parts):
            return False
        if seg.kind == "static":
            if seg.value != parts[j]:
                return False
            saw_static = True
    return saw_static


def _value_by_position(segs: list[_Segment], index: int, parts: list[str], static_paths: set[str]) -> str | None:
    if index >= len(parts) or not _shares_static_prefix(segs, parts, index):
        return None
    is_static_route = "/" + "/".join(parts[: index + 1]) in static_paths
    return None if is_static_route else parts[index]


def fill_pattern(
    pattern: str, pathname: str, known: dict[str, str], static_paths: set[str] | None = None
) -> str | None:
    segs = _parse(pattern)
    parts = _segments(pathname)
    out: list[str] = []
    for i, seg in enumerate(segs):
        if seg.kind == "splat":
            return None
        if seg.kind == "static":
            out.append(seg.value)
            continue
        value = known.get(seg.value)
        if value is None:
            value = _value_by_position(segs, i, parts, static_paths or set())
        if value is not None:
            out.append(value)
        elif not seg.optional:
            return None
    return "/" + "/".join(out)


def build_view(config: SpotterConfig, url: str | None = None, allow: Callable[[Route], bool] | None = None) -> View:
    pathname = current_pathname(url)
    known = params_from_path(config.routes, pathname) if pathname else {}
    static_paths = {r.path for r in config.routes if not is_dynamic(r.path)}

    def concrete(path: str) -> str | None:
        if not is_dynamic(path):
            return path
        return fill_pattern(path, pathname, known, static_paths) if pathname else None

    pattern_of: dict[str, str] = {}
    routes: list[Route] = []
    for route in config.routes:
        if route.navigable is False or (allow is not None and not allow(route)):
            continue
        path = concrete(route.path)
        if path is None or path in pattern_of:
            continue
        pattern_of[path] = route.path
        update: dict[str, object] = {"path": path}
        if route.reachable_from is not None:
            update["reachable_from"] = [p for p in (concrete(r) for r in route.reachable_from) if p is not None]
        routes.append(route.model_copy(update=update))
    return View(config=config.model_copy(update={"routes": routes}), pattern_of=pattern_of)
