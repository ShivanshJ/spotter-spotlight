"""The actions the agent may run this request. Mirrors ``src/agent/actions.ts``."""

from .graph import GraphAction, Surface, is_request_action, presses_element
from .lookup import Located, find_element, selector_of, surfaces_on
from .steps import PressTarget
from .types import ActionManifest
from .view import GraphView, current_context, page_context, page_of_pattern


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


def _surface_id(located: Located) -> str | None:
    return located.surface.id if located.surface else None


def _same_location(here: Located, intended: Located) -> bool:
    """Compared by where they sit, not by object: the view copies elements when it fills or trims them.
    Lookup by id finds the first match, so the same surface (or the same page) and id is the same control."""
    return _surface_id(here) == _surface_id(intended)


def _same_direct_control(view: GraphView, surfaces: list[Surface], element_id: str) -> bool:
    """True when every surface in ``surfaces`` is shown directly on the page (not behind an opener)
    and resolves ``element_id`` to the exact same selector, so pressing any of them is unambiguous."""
    if any(s.on is None and s.id in view.opened for s in surfaces):
        return False
    selectors = {sel for s in surfaces for e in s.elements if e.id == element_id and (sel := selector_of(e))}
    return len(selectors) == 1


def _surface_press_target(view: GraphView, element_id: str, here: Located | None) -> PressTarget | None:
    """A control in a surface, pressed from the user's page when present there unambiguously (either
    only one holding surface is present on the page, or all present holders are directly shown and
    point at the exact same selector). A surface with no ``on`` that an element opens (a dialog) is
    shown only through its opener, so when the user's page doesn't reach it and only one surface
    holds the id, the press goes first to the first page in the view that does."""
    holders = view.surfaces_with.get(element_id, [])
    if not holders:
        return None
    if here is not None and _surface_id(here) in holders:
        present_holders = [s for s in surfaces_on(current_context(view)) if s.id in holders]
        if len(present_holders) == 1 or _same_direct_control(view, present_holders, element_id):
            return PressTarget(here)
        return None
    if len(holders) != 1:
        return None
    surface = next((s for s in view.graph.surfaces if s.id == holders[0]), None)
    if surface is None or surface.on is not None or surface.id not in view.opened:
        return None
    for page in view.graph.pages:
        located = find_element(page_context(view, page), element_id)
        if located is not None and _surface_id(located) == surface.id:
            return PressTarget(located, page)
    return None


def press_target(view: GraphView, action: GraphAction) -> PressTarget | None:
    """Where a click action's control (or a form action's submit control) can be pressed for this request.
    With no ``page`` the control is in a surface (see ``_surface_press_target``). With a ``page`` it is that
    page's control: pressed in place when the user's page finds the same control, else after going to the page.
    An id that finds another control (a page's own control shadowing a surface's, or a different
    page's control with the same id) is never pressed."""
    if not presses_element(action) or not action.element:
        return None
    here = find_element(current_context(view), action.element)
    if not action.page:
        return _surface_press_target(view, action.element, here)
    page = page_of_pattern(view, action.page)
    intended = find_element(page_context(view, page), action.element) if page else None
    if page is None or intended is None:
        return None
    on_its_page = view.current.pattern == action.page
    if here is not None and _same_location(here, intended) and (here.surface is not None or on_its_page):
        return PressTarget(here)
    return PressTarget(intended, page)


def is_request_runnable(view: GraphView, action: GraphAction) -> bool:
    """A request action is runnable from any page unless its owning page is hidden or denied by routeFilter."""
    if not is_request_action(action) or action.request is None:
        return False
    return not action.page or action.page not in view.denied_patterns


def runnable_actions(view: GraphView, manifest: list[ActionManifest] | None = None) -> list[GraphAction]:
    """Only the manifest's declared fields are read, so nothing else a page registers can leak through.
    A browser action takes its wording and UI location from the file action of the same name.
    A repeated name replaces the earlier registration, which keeps its position.
    Request, click and form actions the user can reach follow, in file order;
    a registered action of the same name wins."""
    file_actions = view.graph.actions
    by_name = {m.name: m for m in manifest or []}
    registered = [_merge(m, next((a for a in file_actions if a.name == m.name), None)) for m in by_name.values()]
    file_runnable = [
        a
        for a in file_actions
        if a.name not in by_name and (is_request_runnable(view, a) or press_target(view, a) is not None)
    ]
    return [*registered, *file_runnable]
