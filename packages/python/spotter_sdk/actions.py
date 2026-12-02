"""The actions the agent may run this request. Mirrors ``src/agent/actions.ts``."""

from .graph import GraphAction
from .lookup import find_element
from .steps import PressTarget
from .types import ActionManifest
from .view import GraphView, current_context, page_context, path_of_pattern


def _merge(manifest: ActionManifest, file: GraphAction | None) -> GraphAction:
    params = manifest.params if manifest.params is not None else (file.params if file else None)
    required = manifest.required if manifest.required is not None else (file.required if file else None)
    fields = dict(
        name=manifest.name,
        description=file.description if file else manifest.description,
        params=params,
        required=required,
        keywords=file.keywords if file else None,
        page=file.page if file else None,
        element=file.element if file else None,
        confirm=True if manifest.confirm is True or (file is not None and file.confirm is True) else None,
    )
    return GraphAction.model_validate({k: v for k, v in fields.items() if v is not None})


def click_target(view: GraphView, action: GraphAction) -> PressTarget | None:
    """Where a click action's control can be pressed for this request: from the user's page (its own
    controls or the surfaces present there), else on its ``page`` when that page is in the view."""
    if action.run != "click" or not action.element:
        return None
    here = find_element(current_context(view), action.element)
    if here is not None:
        return PressTarget(here)
    path = path_of_pattern(view, action.page) if action.page else None
    page = next((p for p in view.graph.pages if p.path == path), None) if path else None
    located = find_element(page_context(view, page), action.element) if page else None
    return PressTarget(located, page) if page and located else None


def runnable_actions(view: GraphView, manifest: list[ActionManifest] | None = None) -> list[GraphAction]:
    """Only the manifest's declared fields are read, so nothing else a page registers can leak through.
    A browser action takes its wording and UI location from the file action of the same name.
    A repeated name replaces the earlier registration, which keeps its position.
    Click actions the user can reach follow, in file order; a registered action of the same name wins."""
    file_actions = view.graph.actions
    by_name = {m.name: m for m in manifest or []}
    registered = [_merge(m, next((a for a in file_actions if a.name == m.name), None)) for m in by_name.values()]
    clicks = [a for a in file_actions if a.name not in by_name and click_target(view, a) is not None]
    return [*registered, *clicks]
