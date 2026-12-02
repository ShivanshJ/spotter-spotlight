"""The actions the agent may run this request. Mirrors ``src/agent/actions.ts``."""

from .graph import Graph, GraphAction
from .types import ActionManifest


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


def runnable_actions(graph: Graph, manifest: list[ActionManifest] | None = None) -> list[GraphAction]:
    """Only the manifest's declared fields are read, so nothing else a page registers can leak through.
    A browser action takes its wording and UI location from the file action of the same name.
    A repeated name replaces the earlier registration, which keeps its position."""
    by_name = {m.name: m for m in manifest or []}
    return [_merge(m, next((a for a in graph.actions if a.name == m.name), None)) for m in by_name.values()]
