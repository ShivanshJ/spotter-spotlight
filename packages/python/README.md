# spotter-sdk (Python)

Natural-language navigation for your web app, served from a Python backend.

## 1. Generate your app graph

Run once in your frontend repo (Node is only needed for this step):

```bash
npx spotter-sdk analyze
```

This writes `spotter.config.json`. Commit it.

## 2. Add the endpoint (FastAPI)

```bash
pip install "spotter-sdk[fastapi]"
```

```python
import os
from pathlib import Path

from fastapi import FastAPI
from spotter_sdk import LLMConfig, create_spotter_proxy
from spotter_sdk.fastapi_router import create_spotter_router

app = FastAPI()

handle = create_spotter_proxy(
    config=Path(__file__).parent / "spotter.config.json",
    llm=LLMConfig(api_key=os.environ["OPENAI_API_KEY"]),
)
app.include_router(create_spotter_router(handle))
```

Failures are logged under the `spotter_sdk` logger; the response only carries a generic error message.

The router serves `POST /api/spotter`, which is what the Spotter widget calls by default.

## 3. Add the widget

Use the widget from the `spotter-sdk` npm package in your frontend, exactly as in the main README.

## Other LLM providers

Any OpenAI-compatible endpoint works:

```python
LLMConfig(
    api_key=os.environ["OPENROUTER_API_KEY"],
    base_url="https://openrouter.ai/api/v1",
    model="anthropic/claude-sonnet-4",
)
```

Ollama: `LLMConfig(api_key="ollama", base_url="http://localhost:11434/v1", model="llama3.2")`.

## Analytics

```python
from pathlib import Path
from spotter_sdk import ndjson_logger

handle = create_spotter_proxy(
    config=Path(__file__).parent / "spotter.config.json",
    llm=llm,
    on_analytics=ndjson_logger("logs/spotter-events.ndjson"),
)
```

`npx spotter-sdk report logs/spotter-events.ndjson` turns the log into a static HTML summary, and `npx spotter-sdk eval logs/spotter-events.ndjson` turns its questions into an accuracy check.

Any callable works as a handler, sync or async:

- Sync handlers run in a worker thread, so they never block the event loop. Async handlers are awaited on the loop.
- A failing handler is logged under the `spotter_sdk` logger and never breaks the response.

Events have the shape `{type, query, responseType, url, role?, ts, latencyMs, routePath?, actionName?, error?}`. A `responseType` of `unhandled` marks a question your graph couldn't answer. `error` says why a model call or the request failed.

## Limit routes per user

```python
def route_filter(route, request):
    return not route.path.startswith("/admin") or request.state.user.is_admin

handle = create_spotter_proxy(config=..., llm=llm, route_filter=route_filter)
```

The filter gets each route as written in the config (`/projects/:projectId`) and the request. The FastAPI router passes its `Request`. It can be sync or async. Rejected routes never reach the model. If the filter raises, the request returns an error. It isn't a security boundary: your app still guards its pages.

Routes with params are filled from the page the user is on. On `/projects/42`, "settings for this project" goes to `/projects/42/settings`.

## Other frameworks

`create_spotter_proxy(...)` returns `async handle(query: dict, request=None) -> dict`, with no web-framework dependency. Call it from any async handler (Starlette, FastAPI, Django async views) with the JSON body of the widget request, and pass whatever your `route_filter` needs as `request`. Call it from a single long-lived event loop, because the underlying OpenAI client is bound to the loop it first runs on.

## Format

The config format is language-neutral: see [docs/graph-format.md](../../docs/graph-format.md). Both the TypeScript and Python SDKs are tested against the shared fixtures in `/conformance`.
