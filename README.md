# Spotter

An embedded AI agent for any web app. Users type what they want; Spotter navigates, highlights controls, calls your APIs, or runs actions for them.

```text
"change my plan"          → Go:     Takes you to Settings → Billing and highlights "Change plan"
"how many projects?"      → Ask:    Calls your read API and answers in chat without leaving the page
"change to dark mode"     → Do:     Runs your change_theme action → "Switched to dark mode."
"dark mode"               → Choose: "1. Change to dark mode  2. Open Appearance settings"
```

Spotter scans your frontend codebase to generate an open app map (`spotter.config.json`) — routes, controls, shared surfaces, and APIs — with no manual config. Try it locally with one command, then ship a tiny widget plus a server endpoint that keeps your LLM key private.

> **Pre-1.0.** The core pipeline works end to end; see [Known limitations](#known-limitations).

---

## Quick start

**Requirements:** Node 18+ (`Next.js`, `React Router`, or `Vue Router`). Python 3.10+ if using the Python backend.

### 1. Install

```bash
npm install spotter-sdk                  # widget, Node endpoint, and CLI
pip install "spotter-sdk[fastapi]"       # Python endpoint (optional)
```

### 2. Map your app & try it locally

From your frontend directory, generate `spotter.config.json` (and an optional visual preview):

```bash
npx spotter-sdk analyze --preview
```

Start your dev server as usual, then launch Spotter in another terminal — zero code changes required:

```bash
npx spotter-sdk dev
```

Open **`http://localhost:4400`**. Your app runs with HMR intact and **✦ Ask Spotter** in the corner.

- **Separate backend API?** Pass `--api http://localhost:8000`.
- **Inspect requests in the terminal:** Use `↑`/`↓` to browse queries and press a section number to toggle **Prompt**, **Request**, **Tool results**, **Response**, and **Widget Reply**.
- **Trace in a browser UI:** Pass `--spotlight` to view OpenTelemetry spans in local Sentry Spotlight.
- **No LLM key yet?** Pass `--no-llm` to `analyze`, or use the Claude Code plugin (`/plugin install spotter --marketplace ShivanshJ/spotter-spotlight`).

### 3. Ship it

Add the backend endpoint (keeps your LLM key off the client), then initialize the widget.

<details open>
<summary><b>Node (Express)</b></summary>

```ts
import express from 'express'
import { createSpotterProxy } from 'spotter-sdk/proxy'

const app = express()
app.use(express.json())

const spotter = createSpotterProxy({
  config: './spotter.config.json',
  llm: { apiKey: process.env.OPENAI_API_KEY! },
})

app.post('/api/spotter', (req, res) => spotter(req, res))
```

</details>

<details>
<summary><b>Python (FastAPI)</b></summary>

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

See [packages/python/README.md](packages/python/README.md) for non-FastAPI servers.

</details>

**Frontend widget:**

```ts
import { Spotter } from 'spotter-sdk'

Spotter.init({ proxyUrl: '/api/spotter' })
```

Or via script tag:

```html
<script src="https://unpkg.com/spotter-sdk/dist/index.iife.js"></script>
<script>Spotter.init({ proxyUrl: '/api/spotter' })</script>
```

> Use `mode: 'auto'` (default) to navigate and click through steps automatically, or `mode: 'guided'` to highlight each step and wait for the user.

---

## How it works

| Outcome | What Spotter does |
|---|---|
| **Go** | Navigates to the page, opens the tab/menu/dialog, and highlights the target control. Destructive buttons (e.g. **Delete**) are highlighted, never clicked. |
| **Do / Call** | Runs a registered `Spotter.action`, calls a discovered HTTP API (chaining up to 5 tool rounds), executes a `click`/`form` action, or runs bounded live-DOM steps. |
| **Choose** | Shows numbered options when intent is ambiguous. Clicking or typing a number/`yes`/`no` resolves locally without another LLM call. |
| **Say** | Answers from API data, or explains what the app doesn't have and points to the closest alternative. |
| **Off topic** | Hands off non-app questions to `onUnhandled(query)` if configured. |

---

## Actions & APIs

All actions run in the browser with the user's existing session.

### Custom browser actions (`Spotter.action`)

```ts
Spotter.action({
  name: 'change_theme',
  description: 'Change the application theme',
  params: { theme: { enum: ['light', 'dark'] } },
  required: ['theme'],
  execute: async ({ theme }) => {
    setTheme(theme as 'light' | 'dark')
    return `Switched to ${theme} mode.`
  },
})
```

- Set `confirm: true` to require a **Yes** confirmation before running.
- Arguments are validated and coerced automatically; only the manifest (never `execute`) is sent to the server.

### Discovered HTTP APIs & UI actions

- **HTTP APIs (`run: "request"`):** `analyze` discovers `fetch`/axios clients, backend routes, and OpenAPI specs (`--openapi`). Read APIs answer questions in chat or look up dynamic route IDs; write APIs run directly with optional `confirm: true` and `after: "reload" | "/path"`.
- **Click & form actions (`run: "click"` / `run: "form"`):** Presses real buttons or fills real form fields so your app's own validation and handlers run. Remove `"run"` in `spotter.config.json` to highlight instead of execute.

---

## Customizing the app map

`spotter.config.json` is plain JSON you can edit and commit — re-running `analyze` preserves your manual edits. See [docs/graph-format.md](docs/graph-format.md) for the full schema.

- **Improve matching:** Edit `description` and `keywords` using your users' vocabulary.
- **Hide routes:** Set `"hidden": true` on internal or interstitial pages.
- **Reliable selectors:** Prefer `data-testid` or `aria-label` for controls with dynamic or translated text.

---

## Access control, LLMs & observability

### Per-user page filtering (`routeFilter`)

Return exact `true` to keep a page; filtered pages and links to them are stripped before the prompt reaches the model. Always enforce real permissions on your server.

```ts
createSpotterProxy({
  config: './spotter.config.json',
  llm: { apiKey: process.env.OPENAI_API_KEY! },
  routeFilter: (page, req) => !page.path.startsWith('/admin') || req.user?.isAdmin === true,
})
```

### Bring your own LLM

Any OpenAI-compatible API works (default model: `gpt-4.1-mini`):

```ts
// OpenRouter
llm: { apiKey: process.env.OPENROUTER_API_KEY!, baseURL: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-3-haiku' }

// Local Ollama
llm: { apiKey: 'ollama', baseURL: 'http://localhost:11434/v1', model: 'llama3' }
```

CLI env vars: `SPOTTER_LLM_API_KEY` (checked first), `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `SPOTTER_LLM_BASE_URL`, `SPOTTER_LLM_MODEL`. Anthropic (`sk-ant-`) and OpenRouter (`sk-or-`) keys auto-configure their base URL and default model.

### Logging, eval & reports

Attach `createNdjsonLogger` (Node) or `ndjson_logger` (Python) to `onAnalytics` — or pass `--log spotter-events.ndjson` to `dev`:

```ts
import { createSpotterProxy, createNdjsonLogger } from 'spotter-sdk/proxy'

createSpotterProxy({
  config: './spotter.config.json',
  llm: { apiKey: process.env.OPENAI_API_KEY! },
  onAnalytics: createNdjsonLogger('logs/spotter-events.ndjson'),
})
```

Each NDJSON line records `query`, `flow`, or `dom_step` events with `traceId`, `turnId` (shared across multi-round tool calls and live-DOM steps), and capped `toolResults` (`args`, `bytes`, `dataPreview`).

- **Score accuracy before shipping:** `npx spotter-sdk eval questions.csv --min 0.85` (rows missing `expect` are prefilled into `questions.review.csv`).
- **Build an HTML dashboard:** `npx spotter-sdk report logs/spotter-events.ndjson` → `spotter-report.html`.

---

<details>
<summary><b>Troubleshooting & known limitations</b></summary>

### Troubleshooting

| Symptom | Fix |
|---|---|
| `No supported framework detected` | Run `analyze` from your frontend root, pass `--root ./path`, or specify `--routes <file>`. |
| `Found 0 routes` or missing routes | Run `analyze --dry-run`, then pass `--routes src/router.tsx --routes src/admin/routes.tsx@/admin`. |
| Placeholder descriptions (`"Billing page"`) | Set `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `SPOTTER_LLM_API_KEY` and re-run `analyze`. |
| Control missing from `elements` | Add a `data-testid` or `aria-label` for runtime-computed labels. |
| `dev`: no dev server found | Start your app first, or pass `--target http://localhost:<port>`. |
| API actions fail in `dev` | Pass `--api http://localhost:<backend-port>` or set `app.apiBaseUrl` in `spotter.config.json`. |
| Every reply is `"Something went wrong"` | Check your LLM key, `baseURL`, `model`, or config path in server logs / `dev` terminal. |

### Known limitations

- Controls with runtime-computed text need `data-testid` or `aria-label` for static discovery (live-DOM fallback can still locate them at runtime).
- `eval` scores routing and action choices offline against `spotter.config.json` without launching a browser.
- Actions currently execute in the browser; server-side backend actions are on the roadmap.
- Dynamically registered runtime routes are not discovered by static `analyze`.

</details>

<details>
<summary><b>Security & contributing</b></summary>

### Security

- **Server-side keys:** Your LLM key never leaves your backend.
- **Auth & rate limits:** Protect `/api/spotter` with your app's normal authentication and rate limiting.
- **No `innerHTML`:** The widget creates DOM nodes directly.
- **Source privacy:** `analyze` sends page source once to your configured model — use `--no-llm` or the coding-agent plugin if source cannot leave your machine.

### Contributing

```bash
# TypeScript SDK & CLI
npm install && npm run check && npm run build

# Python SDK
cd packages/python
python3 -m venv .venv && .venv/bin/pip install -e ".[dev]"
.venv/bin/ruff check . && .venv/bin/pytest
```

</details>

---

## Command & API Reference

### CLI Commands

#### `spotter-sdk analyze`
Scan your codebase and generate `spotter.config.json`.

```bash
npx spotter-sdk analyze [options]
```

| Flag | Description |
|---|---|
| `--root <dir>` | Project root (default: current directory) |
| `--output <path>` | Config file to write (default: `<root>/spotter.config.json`) |
| `--routes <file[@/mount]>` | Read routes from specific files instead of auto-discovery (repeatable; `@/mount` prefixes routes) |
| `--exclude <prefix>` | Exclude routes under this prefix, e.g. `/api` (repeatable) |
| `--openapi <file>` | Discover HTTP API actions from an OpenAPI/Swagger JSON spec |
| `--preview` | Write a static HTML visual map preview (`spotter-preview.html`) next to the config |
| `--dry-run` | Print what was found without writing files |
| `--json` | Dry run with JSON output (for scripts and coding agents) |
| `--no-llm` | Skip LLM enrichment even if an API key is set |
| `--model <name>` | Model for page descriptions and keywords (default: `gpt-4.1-mini`) |
| `--locale <code>` | Locale for translated button labels (default: `en`; `none` to skip) |

#### `spotter-sdk dev`
Proxy your running dev server with the Spotter widget injected (no code changes).

```bash
npx spotter-sdk dev [options]
```

| Flag | Description |
|---|---|
| `--root <dir>` | Project root (default: current directory) |
| `--target <url>` | Your running dev server (default: auto-detected on `5173`, `3000`, `8080`, `5174`, `4200`, `8000`) |
| `--api <url>` | Your backend API server (default: `app.apiBaseUrl` from config) |
| `--port <n>` | Port for the Spotter dev proxy (default: `4400`) |
| `--config <path>` | Config file to serve (default: `./spotter.config.json`) |
| `--model <name>` | Model that routes user questions (default: `gpt-4.1-mini`) |
| `--log <file>` | Append every event to an NDJSON file (for `eval` and `report`) |
| `--spotlight` | Trace every request in a local Sentry Spotlight viewer (requires `@sentry/node`) |

#### `spotter-sdk eval`
Score real user questions offline against `spotter.config.json`.

```bash
npx spotter-sdk eval <questions> [options]
```

| Argument / Flag | Description |
|---|---|
| `<questions>` | CSV (`query,expect,action,url`), JSONL, or an NDJSON event log |
| `--root <dir>` | Project root (default: current directory) |
| `--config <path>` | Config file to test (default: `./spotter.config.json`) |
| `--model <name>` | Model that routes questions (default: `gpt-4.1-mini`) |
| `--min <0-1>` | Exit with code `1` if overall accuracy is below this threshold (e.g. `0.85`) |
| `--json` | Print results as JSON |
| `--out <file.json>` | Also write results as JSON |
| `--concurrency <n>` | Questions in flight at once (default: `6`) |

#### `spotter-sdk report`
Generate a static HTML summary from an NDJSON event log.

```bash
npx spotter-sdk report <log> [options]
```

| Argument / Flag | Description |
|---|---|
| `<log>` | NDJSON event log (from `dev --log`, `createNdjsonLogger`, or `ndjson_logger`) |
| `--root <dir>` | Project root (default: current directory) |
| `--config <path>` | Also list unreached pages (default: `./spotter.config.json` if present) |
| `--out <file.html>` | Output HTML file (default: `spotter-report.html`) |

### SDK APIs

```ts
// Frontend widget
Spotter.init({
  proxyUrl: string,
  mode?: 'auto' | 'guided',
  apiBaseUrl?: string,
  onUnhandled?: (query: string) => void,
  onFlowEvent?: (event: FlowEvent) => void,
  sessionToken?: () => string | undefined,
  role?: string,
  fetch?: typeof fetch,
  domDriver?: DomDriver,
})
Spotter.action({ name, description, params?, required?, confirm?, execute })
Spotter.destroy()

// Node proxy
createSpotterProxy({
  config: string | Graph | Record<string, unknown>,
  llm: { apiKey: string; baseURL?: string; model?: string; timeoutMs?: number },
  onAnalytics?: (event: SpotterEvent) => void | Promise<void>,
  routeFilter?: (page: Page, req) => boolean | Promise<boolean>,
})
```

## License

ISC
