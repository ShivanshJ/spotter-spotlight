# Spotter Application Graph Format (v1.3)

`spotter.config.json` is the application graph: what pages exist, how they connect, and what a user can do on them. It is produced by `spotter-sdk analyze`, edited by humans, and consumed by every Spotter SDK.

This document also specifies the two files that travel with the graph: the [event log](#event-log) an endpoint writes, and the [question file](#question-file) `spotter-sdk eval` scores.

`analyze` keeps edits on re-runs. A route whose `description` is still the generated placeholder is treated as unreviewed and refreshed. Once it has a real description, its `title`, `navigable`, `note`, `reachableFrom` and `actions` are kept. `"navigable": true` is always kept. `selectors` are rewritten from the latest scan.

```json
{
  "version": "1",
  "routes": [
    {
      "path": "/settings/billing",
      "description": "Manage subscription and payment",
      "title": "Billing",
      "reachableFrom": ["/settings"],
      "selectors": {},
      "actions": [
        { "name": "change_plan", "description": "Upgrade or downgrade subscription plan", "selector": "[data-testid=\"change-plan\"]" }
      ]
    }
  ],
  "actions": [],
  "mcpServers": []
}
```

## Route

| Field | Required | Meaning |
|---|---|---|
| `path` | yes | URL path of the page. May contain params (`/projects/:projectId`, optional `:lang?`) and a trailing splat (`/docs/*`); see [Routes with params](#routes-with-params) |
| `description` | yes | Plain-language description; what the LLM matches user queries against |
| `title` | no | Human page name |
| `reachableFrom` | no | Paths of pages the user passes through to reach this one (navigation graph) |
| `actions` | no | Page actions: things a user can do on this page |
| `selectors` | no | Named CSS selectors discovered by `spotter analyze`. Informational: use them as a reference when writing page actions. They are not clicked during navigation |
| `role` | no | Hint shown to the LLM. Not enforced; use the endpoint's route filter to limit routes per user |
| `navigable` | no | `false` hides the route: it is left out of the site map the LLM sees and can't be navigated to. Used for paywalls, loading screens, API, resource and catch-all routes. Default `true` |
| `note` | no | Why a route is hidden. Informational |

## Page action

| Field | Meaning |
|---|---|
| `name` | Stable snake_case identifier, e.g. `change_plan` |
| `description` | Plain-language description for LLM matching |
| `selector` | Element to interact with: a CSS selector, or `role=<role>[name="<accessible name>"]` |

### Selectors

A selector is either CSS (`[data-testid="change-plan"]`, `#save`) or a role selector: `role=button[name="Change plan"]`. A role selector matches elements with that ARIA role, implicit (`<button>` is a button) or explicit (`role="button"`), whose accessible name (`aria-label`, `aria-labelledby`, else text content) equals the name, ignoring case and extra whitespace. If no name matches exactly, an element whose name starts with it, then one that contains it, is used. Supported roles: `button`, `link`, `menuitem`, `tab`, `checkbox`, `switch`, and any other explicit `role` attribute.

## Top-level `actions`

Cross-page API actions (`intent`, `type: "api"`, `endpoint`, `auth`, optional `role`). Unchanged from v1.0.

## The per-request view

An endpoint never shows the LLM the config as written. For each request it builds a view: the config, narrowed to what this user can be sent to from this page. The view has the same shape as a config, and everything below (summary, route lookup, steps) operates on it.

1. Drop routes with `navigable: false`.
2. Drop routes the host's **route filter** rejects. The filter is host code, not part of the file. It is called once per route per request with the route as written in the config (pattern path) and the host's request object. A non-`true` result rejects the route. If the filter throws, the request fails and returns `error`.
3. Replace each route with params by its **filled** path, or drop it if it can't be filled (below). `reachableFrom` entries are filled the same way. Entries that can't be filled are dropped.
4. If two routes fill to the same path, keep the first.

### Routes with params

The current page is the request's `url`. Its path is the URL path, or the fragment when the fragment starts with `#/` (hash routers). Trailing slashes are ignored. Each param of a route is filled:

1. **By name.** Match the current path against every config route. The best match is the one with the highest specificity: 3 per static segment, 2 per param, 1 for a splat. Its params are known by name.
2. **By position.** Otherwise, param `i` takes the current path's segment `i`, provided all of the following hold:
   - every static segment before `i` equals the current path's segment at the same index
   - at least one static segment precedes `i`
   - the current path's prefix through segment `i` is not itself a static route in the config, so `/projects/new` is never read as a project id
3. An optional param that can't be filled is dropped from the path. A required param that can't be filled drops the route. A splat can't be filled, so the route is always dropped.

Example: on `/projects/42/tasks`, `/projects/:projectId/settings` becomes `/projects/42/settings`. On `/settings`, it is left out.

The event log records the route as written in the config (`routePath: "/projects/:projectId/settings"`). Steps use the filled path.

## Navigation step resolution

Given a chosen route and optional page action name:

1. Page action found: `[link to first resolvable reachableFrom parent]`, `[link to route]`, `[click action selector]`.
2. Otherwise: `[link to parent]`, `[link to route]`.

A link step uses selector `a[href="<path>"]`. A parent that is not itself a route in the config is skipped.

## Event log

One JSON object per line (NDJSON), one line per question. `spotter-sdk report` and `spotter-sdk eval` read it. Fields are only ever added. Readers ignore fields they don't know and lines that aren't `"type": "query"`.

| Field | Required | Meaning |
|---|---|---|
| `type` | yes | `"query"` |
| `query` | yes | What the user typed |
| `responseType` | yes | `navigate`, `answer`, `unhandled` or `error` |
| `url` | yes | The page the user was on |
| `role` | no | The role hint the widget sent |
| `ts` | no | ISO 8601 time the answer was sent |
| `latencyMs` | no | Time spent choosing the answer |
| `routePath` | no | Route chosen, as written in the config |
| `actionName` | no | Page action chosen on that route |
| `error` | no | Why the LLM call or the request failed |

## Question file

The input to `spotter-sdk eval`: CSV with a header row, JSONL, or a JSON array. One question per row.

| Column | Required | Meaning |
|---|---|---|
| `query` | yes | What the user typed |
| `expect` | no | Expected page: a concrete path, or a pattern whose param names don't have to match the config's. `none`, `unhandled`, `n/a` or `-` means Spotter should decline |
| `action` | no | Expected page action name, or `none` |
| `url` | no | The page the user was on |
| `review` | no | `prefilled` marks an answer Spotter wrote that no person has checked. Such rows are not scored |

An event log is a valid question file: its rows have `query` and `url` and no `expect`.

## Conformance

The `/conformance` directory holds fixtures every SDK implementation must pass:

- `graph.json`: the canonical graph
- `view-cases.json`: the expected per-request views for a given `url` and denied pages
- `pathname-cases.json`: how a page URL becomes a path
- `manifest.json`, `graph-summary.txt` and `summary-cases.json`: the expected app map the model reads
- `agent-prompt.txt`: the expected agent prompt
- `decide-cases.json`: how a model reply becomes a decision
- `steps-cases.json`: the expected navigation steps
- `respond-cases.json`: how a decision becomes a response
- `query-cases.json`: how a request body's `history` and `actions` are read

The TypeScript and Python SDKs both test against them.

## Compatibility

v1.1 to v1.3 are additive. Configs without `title`, `reachableFrom`, `actions` or `navigable` remain valid and behave as before. v1.2 added `navigable`, `note` and role selectors. v1.3 changes no field: it specifies the per-request view, so routes with params are offered when the current page fills them instead of being hidden, and it adds the event log and question file formats. `analyze` no longer writes `navigable: false` on routes just for having params, and on re-run it un-hides routes an older version hid that way.
