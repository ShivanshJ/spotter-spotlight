"""The per-request view of the graph: routes the host's filter allows, with params filled from
the current page. Mirrors ``src/proxy/view.ts``; ``conformance/context-cases.json`` keeps them in step.
"""

from collections.abc import Callable
from dataclasses import dataclass, field

from .paths import FillOptions, current_pathname, fill_pattern, is_dynamic, params_from_path
from .types import Route, SpotterConfig

@dataclass
class View:
    config: SpotterConfig
    pattern_of: dict[str, str] = field(default_factory=dict)


def build_view(config: SpotterConfig, url: str | None = None, allow: Callable[[Route], bool] | None = None) -> View:
    pathname = current_pathname(url)
    known = params_from_path([r.path for r in config.routes], pathname) if pathname else {}
    static_paths = {r.path for r in config.routes if not is_dynamic(r.path)}

    def concrete(path: str) -> str | None:
        if not is_dynamic(path):
            return path
        return fill_pattern(path, pathname, FillOptions(known, static_paths)) if pathname else None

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
