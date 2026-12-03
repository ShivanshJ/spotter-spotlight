# Spotter

A chat agent for any web app. Users type what they want; Spotter takes them there or does it for them.

```
"change my plan"       →  Go:     "Taking you to Settings → Billing." It navigates and points at "Change plan"
"change to dark mode"  →  Do:     runs your change_theme action and says "Switched to dark mode."
"dark mode"            →  Choose: "1. Change to dark mode  2. Open Appearance settings"
```

When nothing matches, it says so and names the closest thing the app has.

Spotter reads your code to build a graph of your app, so there's no config to write: its pages, what each one is for, the controls on them, and the links between them. Try it on your running app with one command. Then ship it as a chat widget in your frontend plus an endpoint in your backend, with the LLM key on your server.

> Pre-1.0. The core flow works end to end; see [Known limitations](#known-limitations).

## Install

```bash
npm install spotter-sdk                  # the widget and Node endpoint your app ships, plus the analyze and dev CLI
pip install "spotter-sdk[fastapi]"       # Python endpoint (only if your backend is Python)
```

Requires Node 18+ (Python 3.10+ for the Python package). The app map is generated for Next.js, React Router and Vue Router frontends.

## Quick start

Three steps: map your app, try it locally with no code changes, then ship it.

### 1. Map your app

In your frontend package:

```bash
npx spotter-sdk analyze
```

```
  Using OPENAI_API_KEY in .env
✓ Detected: React Router
✓ Found 18 routes in app/routes.ts
  Reading pages with gpt-4o-mini...
✓ 12 pages, 6 hidden
    /paywall      Interstitial shown when a plan is required
    /api/health   API endpoint
    ...
✓ 58 controls on pages, 9 shared (app shell), 8 in 2 shared surfaces (left_nav, rule_dialog)
✓ 3 click actions, 1 form action (4 new): buttons Spotter presses and forms it fills when asked
✓ Written to spotter.config.json
```

This writes `spotter.config.json`, a readable graph of your pages and their controls. Commit it.

- **Route paths come from your code, never from a model.** `analyze` parses your route definitions without running the app. It follows routes across files: nested `children`, imported and spread route arrays, React Router `routes.ts` (`route`/`index`/`layout`/`prefix`/`flatRoutes`), `<Route>` trees, nested `<Routes>` under `path="x/*"`, and the Next.js `app/` and `pages/` folders (also under `src/`).
- **Controls come from your code too:** buttons, tabs, menu items and links in each page and in the components it imports, found by test id, `aria-label` or visible text. Links with a static path (`<Link to="/settings">`, `navigate('/settings')`) become navigation edges. Dialog and menu triggers are marked as revealing more UI. Components most pages import (sidebar, header) go into one shared `app_shell` surface instead of repeating on every page, and a component a few pages share (a section's side nav) becomes a surface of its own, on those pages. Labels written as `t('billing.changePlan')` are looked up in your translation files (i18next, next-intl, react-intl, vue-i18n). English is read by default; pass `--locale de` for another.
- **Pages for one record work too.** A route like `/projects/:projectId/settings` is offered when the user is already on that project, e.g. on `/projects/42`. "Settings for this project" then goes to `/projects/42/settings`.
- **A small model does the judgment calls.** It reads each page and writes a description in the words users type. It hides routes nobody asks for (paywalls, loading screens, test pages), and it describes the key controls on each page ("Upgrade or downgrade the subscription plan"). It uses your own LLM key: `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`, from your shell or a `.env` file up to the repo root. If there is none, `analyze` asks for one, works out the provider from it, and offers to save it to `.env.local` (and adds that file to `.gitignore` if it isn't already ignored). That's one small request per page.
- **Without a key** (`--no-llm`, or no terminal to ask in), you still get every route and control, and API, resource and catch-all routes are hidden by rule. Descriptions are placeholders until you add a key and re-run. In CI, `analyze` fails with a one-line error if it finds no key, unless you pass `--no-llm`.
- **Re-run it whenever routes change.** Anything you edited is kept, and placeholders get replaced.

Prefer your coding agent to do the judgment calls? Install the Claude Code plugin and ask it to "set up spotter.config.json":

```
/plugin install spotter --marketplace ShivanshJ/spotter-spotlight
```

### 2. Try it on your running app

Start your dev server as usual, then in another terminal:

```bash
npx spotter-sdk dev
```

```
Spotter dev proxy
  Open      http://localhost:4400   (your app at http://localhost:5173, with the widget added)
  Config    spotter.config.json (12 pages, reloaded on every question)
  Model     gpt-4o-mini via OPENAI_API_KEY in .env
```

Open `http://localhost:4400`. It's your app, hot reload included, with **✦ Ask Spotter** in the corner. Ask for a page or an action. Each question is logged in the terminal with its outcome (`navigate /settings/billing · change_plan`, `run change_theme`, or `offer` with its choices), and edits to `spotter.config.json` apply to the next question. Nothing in your code changes. Under each question the terminal also lists the prompt, the LLM request and the raw response (never the API key). Press `1`, `2` or `3` to open or close one. Add `--log spotter-events.ndjson` to keep the questions for [`eval` and `report`](#measure-accuracy).

`dev` looks for a dev server on ports 5173, 3000, 8080, 5174, 4200 and 8000. Pass `--target http://localhost:<port>` otherwise.

### 3. Ship it

Add an endpoint to your backend and the widget to your frontend. The LLM key stays on your server.

**Add the endpoint.**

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

Copy `spotter.config.json` next to this file. `create_spotter_proxy` has no web-framework dependency, so any async Python server can call it. More in [packages/python](packages/python/README.md).

</details>

**Add the widget.**

```ts
import { Spotter } from 'spotter-sdk'

Spotter.init({ proxyUrl: '/api/spotter' })
```

Or with a script tag:

```html
<script src="https://unpkg.com/spotter-sdk/dist/index.iife.js"></script>
<script>Spotter.init({ proxyUrl: '/api/spotter' })</script>
```

Open your app, click **✦ Ask Spotter**, and ask for a page. Spotter clicks through the steps for you and points at the goal. Pass `mode: 'guided'` to highlight each step and wait for the user's click instead; the final press of an action (like **Log out**) and the fields of a form it fills are still done for them.

Install `spotter-sdk` as a regular dependency (not `-D`) once the widget and endpoint import it.

## The chat

Each message gets one model call, given your graph and the last 6 turns. The agent answers in one of these ways:

- **Go:** "Taking you to Settings → Billing." It navigates, opens the tab, menu or dialog that holds the goal, and highlights the control. Links, tabs and controls that open menus or dialogs are clicked. Anything else, such as a "Delete" button, is only highlighted, never pressed.
- **Do:** runs an action you registered with [`Spotter.action`](#let-it-act-spotteraction) and shows its result, presses the control of a click action, or fills and submits a form action.
- **Choose:** numbered choices when the question is ambiguous. The user clicks one, or types its number or label. "yes" picks the only choice, and "no" or "cancel" drops the offer. These replies are handled in the browser, without another model call.
- **Say:** "This app doesn't have a dark mode setting." It names the closest thing it does have.
- **Off topic:** questions that aren't about using your app go to `onUnhandled` if you set it.

Good to know:

- Controls are matched by their exact accessible name. A role selector `role=button[name="Change plan"]` never matches "Change plan and billing".
- Hash-routed apps (`/#/settings`) work: the current page is read from the fragment, and direct navigation sets it.
- The conversation lives in the page, so a full page load clears it. In auto mode a multi-step flow survives the load and finishes, but the chat starts fresh.
- Errors reach the browser only as a fixed message: "I can't answer right now. Please try again in a moment." when the model call fails, and "Something went wrong. Please try again." for anything else. The widget shows the message the server sends. The detail goes to your server log and the event log.

## Let it act: `Spotter.action`

Register what your frontend can do, and the agent can run it from any page:

```ts
import { Spotter } from 'spotter-sdk'

Spotter.init({ proxyUrl: '/api/spotter' })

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

"change to dark mode" now runs it.

- **What the user sees.** If `execute` returns a non-blank string, that's the reply. Anything else replies "Done." If it throws, the reply is "That didn't work: <message>".
- **Args are checked first.** Unknown names are dropped, enum values must match, and numbers and booleans are coerced from strings. A missing required arg makes the agent ask for it.
- **`confirm: true`** makes the agent ask "Change the application theme?" with a Yes button before running. Picking it from a list of choices counts as the confirmation.
- `name` and param names use letters, digits and `_`. Registering the same name again replaces the earlier one.
- **What's sent.** With each message, the widget sends a manifest of its actions: `name`, `description`, `params`, `required`, `confirm`. Never `execute`.
- **Tune wording without code.** An action with the same name in `spotter.config.json`'s `actions` overrides `description`, `keywords`, and where it's done in the UI (`page`, `element`). If either side sets `confirm`, it asks first.
- **Trust.** The manifest only affects that user's own session. Actions run in the browser as the user, like a click would. Keep enforcing permissions on your server.

A file action with no registered implementation is never run. If it names a `page` and `element`, the agent takes the user there instead.

## Measure accuracy

Before you ship, find out how often Spotter gets it right on your app. Collect 50 to 100 real questions, from support tickets, your in-app search log, or a `dev --log` session, and run them:

```bash
npx spotter-sdk eval questions.csv
```

```
Spotter eval: 80 questions, gpt-4o-mini

  Page         61/70   87%   went to the right page
  Action       18/24   75%   picked the right action or control
  Declined      9/10   90%   said it can't help, as it should (expect: none)
  Overall      69/80   86%   right on every labeled column

Misses (11):
  "where do I update my card"   expected /settings/billing · update_card   got /settings
  ...
```

`questions.csv` has a `query` column. Everything else is optional:

| Column | Meaning |
|---|---|
| `expect` | The page it should go to: `/settings/billing`, `/projects/42/settings` or `/projects/:projectId/settings`. `none` when Spotter should say it can't help |
| `action` | The action it should run or the control it should point at, e.g. `change_plan` |
| `url` | The page the user was on, which matters for routes with ids |

You don't have to label from scratch. Questions without `expect` get Spotter's answer filled in, in `questions.review.csv`, marked `prefilled`. Check each row, fix the wrong ones, clear the `review` column, and run `eval` on that file. Prefilled rows are never scored, so the number reflects only answers a person checked. An event log (`.ndjson`) works as input too.

Misses usually mean a description doesn't use the words users type. Fix the description and run it again. `eval` uses the same code as the endpoint, and `--min 0.85` makes it exit non-zero below that accuracy, so it can gate CI. `--json` and `--out results.json` are there for sharing.

## Show each user only their pages

Pass `routeFilter(page, req)` to decide, per request, which pages Spotter may offer. It gets each page as written in the config (`page.path` is `/projects/:projectId`) and the incoming request, so it can read what your auth middleware set. Only a result of exactly `true` keeps a page:

```ts
const spotter = createSpotterProxy<express.Request & { user?: { isAdmin: boolean } }>({
  config: './spotter.config.json',
  llm: { apiKey: process.env.OPENAI_API_KEY! },
  routeFilter: (page, req) => !page.path.startsWith('/admin') || req.user?.isAdmin === true,
})
```

```python
handle = create_spotter_proxy(SpotterProxyOptions(
    config=..., llm=...,
    route_filter=lambda page, request: not page.path.startswith("/admin") or request.state.user.is_admin,
))
```

Filtered pages never reach the model, and steps never pass through them. Controls whose link resolves, by exact path or most specific match, to a page the user can't see, like an "Admin" sidebar link, are left out of the prompt too (a hidden splat page like `/*` therefore drops links that match no other page). If the filter throws, the request returns an error rather than a full map. The filter isn't a security boundary: your app still guards its pages. It keeps Spotter from offering pages a user can't open. The FastAPI router passes the `Request`. If you call `handle(query, request)` yourself, pass whatever your filter needs.

## Using other LLMs

Any OpenAI-compatible API works. The default model is `gpt-4o-mini`.

```ts
llm: {
  apiKey: process.env.OPENROUTER_API_KEY!,
  baseURL: 'https://openrouter.ai/api/v1',
  model: 'anthropic/claude-3-haiku',
}

llm: { apiKey: 'ollama', baseURL: 'http://localhost:11434/v1', model: 'llama3' }
```

Python: `LLMConfig(api_key=..., base_url=..., model=...)`. For the CLI, set `SPOTTER_LLM_API_KEY`, `SPOTTER_LLM_BASE_URL` and `SPOTTER_LLM_MODEL`, in your shell or `.env`; or paste the key when asked. Keys starting `sk-ant-` (Anthropic) and `sk-or-` (OpenRouter) get their base URL and a small default model automatically. `--model` overrides the model for one run.

## The graph

`spotter.config.json` is plain JSON you can read and edit. A page with its controls:

```json
{
  "path": "/settings/billing",
  "title": "Billing",
  "description": "Change your plan, update your card and download past invoices",
  "keywords": ["pay", "upgrade", "subscription"],
  "parent": "/settings",
  "elements": [
    { "id": "change_plan", "label": "Change plan", "role": "button", "description": "Upgrade or downgrade the subscription plan" },
    { "id": "invoices_tab", "label": "Invoices", "role": "tab" }
  ]
}
```

"Change my plan" goes Settings → Billing and highlights the button. Every element comes from a control `analyze` found in your code, so the model can't invent one. An element's `selector` is CSS (`[data-testid="change-plan"]`) or `role=<role>[name="<label>"]`; with no selector, the widget finds it by `role` and `label`.

- To hide a page, set `"hidden": true`. To show one that `analyze` hid, set `"hidden": false`.
- `description` and `keywords` are what the model matches against. Write them in your users' words.
- Shared UI (sidebar, user menu) lives under `surfaces`. The analyzer writes the `app_shell` surface, one surface per component a few pages share, and one per form dialog, which its opener `opens` (all marked by `source.file`); add menus and drawers with `opens`.
- Re-runs keep reviewed descriptions, titles, `hidden`, element descriptions and a hand-set `reveals`, and rebuild elements from the scan. Elements the scan no longer finds are kept and listed so you can delete them. The analyzer's surfaces get their pages and controls from the scan and keep your edits; one whose component is no longer shared is dropped. Surfaces you write yourself (no `source.file`) are kept as written.
- If `analyze` marks a control `reveals` by mistake, set `"reveals": false` on it. Re-runs keep it.
- `analyze` turns buttons whose click completes a change (Log out, Mark all read) into actions with `"run": "click"`, which Spotter presses when asked, and forms users fill in (a new alert rule) into actions with `"run": "form"`, whose params are the form's fields. Spotter fills them with the values the user gave and presses submit. To stop it pressing one, delete that action's `"run"`; re-runs keep the action as you left it.
- An action with `"run": "form"` fills a form and submits it: `element` is the submit button, and each param's `element` is the field it fills. "Add a rule for CPU above 80 called High CPU" types into the real fields and presses the real submit, so your validation and API calls do the work. Spotter asks for a required value the user left out.

Full format: [docs/graph-format.md](docs/graph-format.md).

## See what users ask

Log every question to a file, then turn the log into a report:

```ts
import { createSpotterProxy, createNdjsonLogger } from 'spotter-sdk/proxy'

createSpotterProxy({ config: ..., llm: ..., onAnalytics: createNdjsonLogger('logs/spotter-events.ndjson') })
```

```python
from spotter_sdk import SpotterProxyOptions, create_spotter_proxy, ndjson_logger

handle = create_spotter_proxy(SpotterProxyOptions(config=..., llm=..., on_analytics=ndjson_logger("logs/spotter-events.ndjson")))
```

```bash
npx spotter-sdk report logs/spotter-events.ndjson     # writes spotter-report.html
```

The report is one static HTML file. It shows:

- the share of questions sent to a page
- the questions Spotter couldn't help with, grouped
- where users were sent
- model errors
- with `spotter.config.json` present, the pages nobody reached

The unanswered questions are what to add to your eval file. `spotter-sdk eval logs/spotter-events.ndjson` turns them into a review file.

Each line is `{ type: 'query', query, responseType: 'navigate' | 'run' | 'offer' | 'answer' | 'unhandled' | 'error', url, role?, ts, latencyMs, routePath?, actionName?, element?, offered?, error? }`. `routePath` is the page as written in the config, `element` the control a navigate reveals, and `offered` the choices of an offer. Fields are only ever added. Any `onAnalytics` function works too. Handlers can be async, and one that throws never breaks the response. Questions are what users typed, so treat the log like any log that may hold personal data. The widget's `onFlowEvent` reports whether each navigation completed, failed or was abandoned.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `No supported framework detected` | Run `analyze` from your frontend repo root, or pass `--root ./path`. If your routes are plain route arrays or `<Route>` trees, point at them with `--routes <file>`; otherwise write a small `spotter.config.json` by hand ([format](docs/graph-format.md)). |
| `Found 0 routes` or routes missing | Check with `analyze --dry-run`, then name the route files: `--routes src/router.tsx --routes src/admin/routes.tsx@/admin`. |
| A page is hidden that shouldn't be (or the reverse) | Set `"hidden": false` (or `true`) on it in `spotter.config.json`. Re-runs keep it. |
| Descriptions say "Billing page" | No LLM key was found. Set `OPENAI_API_KEY` or `SPOTTER_LLM_API_KEY` and re-run `analyze`. |
| A control is missing from `elements` | Its text is computed (`{label}`, `{isNew ? 'Create' : 'Save'}`), or its translation key wasn't found in your locale files (`analyze` prints which ones it read). Add a `data-testid` or `aria-label`. |
| A page for one record (`/projects/:id`) is never offered | It's only offered when the current page says which record, e.g. from `/projects/42`. `eval` rows need a `url` for these. |
| `dev`: no dev server found | Start your app first, or pass `--target http://localhost:<port>`. |
| Every reply is "I can't answer right now" or "Something went wrong" | Usually a bad LLM key, wrong `baseURL`/`model`, or an invalid config. `spotter-sdk dev` prints the LLM error next to each question. Python logs the cause under the `spotter_sdk` logger; in Node, the analytics event carries `error`. |
| Config not found | The path resolves from the server's working directory. Use an absolute path, or `Path(__file__).parent / ...` in Python. |
| Wrong page chosen | Edit that page's `description` or `keywords` in `spotter.config.json`. It's what the LLM matches against. Then re-run `eval` to check that nothing else broke. |
| A control is found but not the right one | Matching is by exact accessible name. Set the element's `label` to the exact visible text, or give it a `data-testid` selector. |
| Widget can't reach the endpoint | Check `proxyUrl`, that JSON body parsing is on (`express.json()`), and CORS if the widget is on another origin. |

## Known limitations

- If a step's link or control isn't on the page, the widget changes the URL directly.
- Routes with ids, such as `/invoices/:id`, are offered only when the current page says which record. Spotter doesn't search for records ("open invoice 1042") yet.
- Controls are found from your source code, so buttons whose text is computed at runtime need a `data-testid` or `aria-label`.
- Selectors built from translated text match only when the page is shown in the locale `analyze` read. For multilingual users, prefer a `data-testid`.
- `eval` checks the page and action Spotter picks, not that the selector is found in a real browser.
- Actions run only in the browser, through `Spotter.action`. Running HTTP requests and server actions from the endpoint is next.
- `role` is only a hint to the LLM and analytics. Use `routeFilter` to limit what a user is offered, and keep enforcing permissions in your app.
- Routes created dynamically at runtime aren't found by `analyze`.

## Reference

```ts
type SpotterInitOptions = {
  proxyUrl: string                         // your endpoint
  mode?: 'auto' | 'guided'                 // 'auto' (default): Spotter clicks the steps. 'guided': the user clicks each highlighted step
  onUnhandled?: (query: string) => void    // e.g. hand off to your existing chatbot
  onFlowEvent?: (event: FlowEvent) => void // flow_started | flow_completed | flow_step_failed | flow_abandoned
  sessionToken?: () => string | undefined  // sent to your endpoint with each query, for your own checks
  role?: string                            // optional hint sent with each query
}

Spotter.action(action: {
  name: string
  description: string
  params?: Record<string, { type?: 'string' | 'number' | 'boolean'; enum?: (string | number)[]; description?: string }>
  required?: string[]
  confirm?: boolean
  execute: (args: Record<string, unknown>) => unknown   // a returned string is the reply
}): void
```

```
spotter-sdk analyze [options]
  --root <dir>              project root (default: cwd)
  --output <path>           config file (default: <root>/spotter.config.json)
  --routes <file[@/mount]>  read routes from these files instead of auto-discovery; repeatable.
                            @/mount prefixes that file's routes, e.g. src/admin/routes.tsx@/admin
  --exclude <prefix>        leave out routes under a path, e.g. /api; repeatable
  --dry-run                 print what was found, write nothing (--json for machine output)
  --no-llm                  don't call an LLM, even if a key is set
  --model <name>            model for descriptions (default: gpt-4o-mini)
  --locale <code>           translation files to read labels from (default: en; "none" to skip)

spotter-sdk dev [options]
  --target <url>            your running dev server (default: first found on common ports)
  --port <n>                port for the dev proxy (default: 4400)
  --config <path>           config to serve (default: ./spotter.config.json)
  --model <name>            model that routes questions (default: gpt-4o-mini)
  --log <file>              append every question to an NDJSON event log

spotter-sdk eval <questions.csv | .jsonl | events.ndjson> [options]
  --config <path>           config to test (default: ./spotter.config.json)
  --model <name>            model that routes questions (default: gpt-4o-mini)
  --min <0-1>               exit 1 if overall accuracy is below this
  --json / --out <file>     machine-readable results
  --concurrency <n>         questions in flight (default: 6)

spotter-sdk report <events.ndjson> [options]
  --config <path>           also list pages nobody reached (default: ./spotter.config.json if present)
  --out <file.html>         output file (default: spotter-report.html)
```

```ts
createSpotterProxy({
  config: string | Graph | object,         // path (read once, retried after a failed read), parsed graph or raw object
  llm: { apiKey, baseURL?, model? },
  onAnalytics?: (event: SpotterEvent) => void | Promise<void>,
  routeFilter?: (page: Page, req) => boolean | Promise<boolean>,  // only `true` allows a page
})
```

The config format is documented in [docs/graph-format.md](docs/graph-format.md). It is language-neutral, and shared fixtures in [`/conformance`](conformance) keep the TypeScript and Python SDKs identical.

## Security

- The LLM key stays on your server. The widget only talks to your endpoint.
- At runtime, the LLM sees a summary of the pages this user can reach, the recent conversation, and the names and descriptions of registered actions, nothing else from your app. `analyze` sends each page's source code to the model you configure, once, when you run it. Use `--no-llm` or the coding-agent plugin if your code can't leave your machine.
- Spotter doesn't replace your permission checks, and your endpoint calls an LLM per request, so put it behind your normal auth and rate limiting.
- The widget builds DOM nodes directly (no `innerHTML`).

## Contributing

```bash
npm install && npm run check && npm run build

cd packages/python
python3 -m venv .venv && .venv/bin/pip install -e ".[dev]"
.venv/bin/ruff check . && .venv/bin/pytest
```

`src/simulation/` runs the whole pipeline end to end in a test: `analyze` reads a small demo app with a scripted model, the proxy answers from the config it writes with a scripted agent, and the widget acts on the demo app's pages in happy-dom. To ask a real model the same questions (needs an LLM key, not run in CI):

```bash
npm run build
node dist/cli/cli.js analyze --root src/simulation/demo-app --output /tmp/spotter-simulation.json
node dist/cli/cli.js eval src/simulation/questions.csv --config /tmp/spotter-simulation.json
```

`eval` has no `routeFilter`, so the non-admin question stays in the test only.

To try your local build in another project without publishing: `node /path/to/this/repo/dist/cli/cli.js analyze` (or `dev`), and `pip install -e "/path/to/this/repo/packages/python[fastapi]"`. In a pnpm project, use `pnpm add /path/to/this/repo`; npm can't install into a pnpm `node_modules`.

## License

ISC
