# spotter-sdk (Python)

A chat assistant for your web app, served from a Python backend. Users ask to go somewhere or get something done; the agent answers with navigation steps, an action to run, choices, or a short answer.

## 1. Generate your app graph

Run once in your frontend repo (Node is only needed for this step):

```bash
npx spotter-sdk analyze
```

This writes `spotter.config.json`, the app graph. Commit it. A page with elements looks like this:

```json
{
  "version": "1",
  "app": { "name": "Acme" },
  "pages": [
    {
      "path": "/settings/billing", "title": "Billing", "description": "Manage subscription and payment",
      "parent": "/settings",
      "elements": [
        { "id": "change_plan", "label": "Change plan", "role": "button", "description": "Upgrade or downgrade the plan" }
      ]
    }
  ],
  "surfaces": [],
  "actions": []
}
```

A config written by a pre-release of spotter-sdk is rejected with a message to re-run `spotter-sdk analyze`.

## 2. Add the endpoint (FastAPI)

```bash
pip install "spotter-sdk[fastapi]"
```

```python
import os
from pathlib import Path

from fastapi import FastAPI
from spotter_sdk import LLMConfig, SpotterProxyOptions, create_spotter_proxy
from spotter_sdk.fastapi_router import create_spotter_router

app = FastAPI()

handle = create_spotter_proxy(SpotterProxyOptions(
    config=Path(__file__).parent / "spotter.config.json",
    llm=LLMConfig(api_key=os.environ["OPENAI_API_KEY"]),
))
app.include_router(create_spotter_router(handle))
```

Failures are logged under the `spotter_sdk` logger; the response only carries a generic error message.

The router serves `POST /api/spotter`, which is what the Spotter widget calls by default. Bodies over 64 KB are rejected with 413, and a body that is not JSON (including one starting with a BOM) with 400.

## Requests and responses

The widget sends `{query, url, role?, sessionToken?, history?, actions?}`:

- `history`: the conversation so far, as `[{role: "user" | "assistant", text}]`. The server keeps the last 40 valid turns, cuts each to 2000 characters, and drops assistant turns before the first user turn.
- `actions`: the actions the page has registered, as `[{name, description, params?, required?, confirm?}]`. Invalid entries are dropped one by one; other fields are ignored. The first 50 valid entries are kept, with `description` cut to 300 characters and each param `description` to 200.

The response is one of:

| `type` | Shape | Meaning |
| --- | --- | --- |
| `navigate` | `{message, steps, path, breadcrumb}` | Steps the widget clicks to reach a page or reveal a control |
| `run` | `{action, args}` | Run a registered action with checked args |
| `offer` | `{message, choices: [{label, reply}]}` | Choices for the user; each `reply` is a `navigate` or `run` |
| `answer` | `{message}` | A short answer, such as a question for a missing detail |
| `unhandled` | `{query, message}` | The question is not about using this app |
| `error` | `{message}` | The model or the request failed; the detail is only logged |


## 3. Add the widget

Use the widget from the `spotter-sdk` npm package in your frontend, exactly as in the main README.

- Replies to an offer ("1", a label, "yes", "no") are resolved in the browser and never reach this endpoint.
- A `run` reply executes an action the page registered with `Spotter.action`. Actions run in the browser as the user; the endpoint only picks one and checks its args. See [Let it act](../../README.md#let-it-act-spotteraction).
- The widget clicks the steps itself by default (`mode: 'auto'`), follows hash routing, and matches controls by exact accessible name.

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
from spotter_sdk import SpotterProxyOptions, ndjson_logger

handle = create_spotter_proxy(SpotterProxyOptions(
    config=Path(__file__).parent / "spotter.config.json",
    llm=llm,
    on_analytics=ndjson_logger("logs/spotter-events.ndjson"),
))
```

`npx spotter-sdk report logs/spotter-events.ndjson` turns the log into a static HTML summary, and `npx spotter-sdk eval logs/spotter-events.ndjson` turns its questions into an accuracy check.

Any callable works as a handler, sync or async:

- Sync handlers run in a worker thread, so they never block the event loop. Async handlers are awaited on the loop.
- A failing handler is logged under the `spotter_sdk` logger and never breaks the response.

Events have the shape `{type, query, responseType, url, role?, ts, latencyMs?, routePath?, actionName?, element?, offered?, error?}`. Absent keys are left out. `element` is the control a navigate reveals, and `offered` lists the choices of an offer as `{routePath?, actionName?}`. A `responseType` of `unhandled` marks a question outside your app. `error` says why a model call or the request failed.

## Limit pages per user

```python
def route_filter(page, request):
    return not page.path.startswith("/admin") or request.state.user.is_admin

handle = create_spotter_proxy(SpotterProxyOptions(config=..., llm=llm, route_filter=route_filter))
```

`route_filter(page, request)` gets each `Page` as written in the config (`page.path` is `/projects/:projectId`) and the request. The FastAPI router passes its `Request`. It can be sync or async. Only a return value of exactly `True` allows a page. Rejected pages never reach the model, nor do controls whose link resolves, by exact path or most specific match, to them. If the filter raises, the request returns an error. It isn't a security boundary: your app still guards its pages.

Pages with params are filled from the page the user is on. On `/projects/42`, "settings for this project" goes to `/projects/42/settings`.

## Other frameworks

`config` may be a path (read once, then reused), a dict or a `Graph` from `load_graph`/`parse_graph`. `create_spotter_proxy(SpotterProxyOptions(...))` returns `async handle(query: dict | AgentQuery, request=None) -> dict`, with no web-framework dependency. Call it from any async handler (Starlette, FastAPI, Django async views) with the JSON body of the widget request, and pass whatever your `route_filter` needs as `request`. Call it from a single long-lived event loop, because the underlying OpenAI client is bound to the loop it first runs on.

## Format

The config format is language-neutral: see [docs/graph-format.md](../../docs/graph-format.md). Both the TypeScript and Python SDKs are tested against the shared fixtures in `/conformance`.
