"""Path patterns. Mirrors ``src/graph/paths.ts``."""

import re
from dataclasses import dataclass, field

from .ids import PATH

_DYNAMIC = re.compile(r"(^|/)[:*]")
_ORIGIN = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*://[^/]*")


@dataclass(frozen=True)
class _Segment:
    kind: str
    value: str = ""
    optional: bool = False


@dataclass(frozen=True)
class FillOptions:
    known: dict[str, str]
    static_paths: set[str] = field(default_factory=set)


@dataclass(frozen=True)
class Match:
    pattern: str
    params: dict[str, str]


@dataclass(frozen=True)
class _Target:
    parts: list[str]
    static_paths: set[str]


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
    """One explicit rule both SDKs share (``conformance/pathname-cases.json``), not URL parsing: a ``#/``
    URL routes by its hash, otherwise the path is what follows the origin. No percent-encoding or dot
    resolution. Anything that isn't a ``PATH`` is ''."""
    if not url:
        return ""
    before_hash, _, fragment = url.partition("#")
    if fragment.startswith("/"):
        raw = fragment.split("?")[0]
    else:
        raw = _ORIGIN.sub("", before_hash.split("?")[0], count=1) or "/"
    pathname = raw.rstrip("/") if len(raw) > 1 else raw
    return pathname if PATH.fullmatch(pathname) else ""


def _match_from(segs: list[_Segment], parts: list[str]) -> dict[str, str] | None:
    if not segs:
        return {} if not parts else None
    seg, rest_segs = segs[0], segs[1:]
    if seg.kind == "splat":
        return {}
    if seg.kind == "static":
        return _match_from(rest_segs, parts[1:]) if parts and parts[0] == seg.value else None
    if parts:
        rest = _match_from(rest_segs, parts[1:])
        if rest is not None:
            return {seg.value: parts[0], **rest}
    return _match_from(rest_segs, parts) if seg.optional else None


def match_pattern(pattern: str, pathname: str) -> dict[str, str] | None:
    return _match_from(_parse(pattern), _segments(pathname))


def _specificity(pattern: str) -> int:
    return sum(3 if s.kind == "static" else 2 if s.kind == "param" else 1 for s in _parse(pattern))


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


def _value_by_position(segs: list[_Segment], index: int, target: _Target) -> str | None:
    parts = target.parts
    if index >= len(parts) or not _shares_static_prefix(segs, parts, index):
        return None
    is_static_route = "/" + "/".join(parts[: index + 1]) in target.static_paths
    return None if is_static_route else parts[index]


def fill_pattern(pattern: str, pathname: str, options: FillOptions) -> str | None:
    segs = _parse(pattern)
    target = _Target(_segments(pathname), options.static_paths)
    out: list[str] = []
    for i, seg in enumerate(segs):
        if seg.kind == "splat":
            return None
        if seg.kind == "static":
            out.append(seg.value)
            continue
        value = options.known.get(seg.value)
        if value is None:
            value = _value_by_position(segs, i, target)
        if value is not None:
            out.append(value)
        elif not seg.optional:
            return None
    return "/" + "/".join(out)


def best_match(paths: list[str], pathname: str) -> Match | None:
    best: tuple[int, Match] | None = None
    for pattern in paths:
        params = match_pattern(pattern, pathname)
        if params is None:
            continue
        score = _specificity(pattern)
        if best is None or score > best[0]:
            best = (score, Match(pattern, params))
    return best[1] if best else None


def params_from_path(paths: list[str], pathname: str) -> dict[str, str]:
    match = best_match(paths, pathname)
    return match.params if match else {}
