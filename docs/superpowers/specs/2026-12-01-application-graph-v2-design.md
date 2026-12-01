# Spotter Application Graph v2

Date: 2026-12-01. Status: proposal.

Spotter has two halves. The **analyzer** reads an app and writes the graph: pages, UI, and what things mean. The **runtime** (widget plus endpoint) uses the graph to answer one of two ways:

- **Go:** "Taking you to Settings → Billing."
- **Do:** "Done."

The graph is the contract between them and the thing other people build on. v1 grew one field at a time and is not good enough to carry the "I just gave my legacy SaaS an AI interface" moment. This spec replaces it with a format designed around go and do.

## What v1 gets wrong

Seen while dogfooding on a real app:

1. **The model never sees the UI.** `selectors` is a flat `{ name: selector }` map. `analyze` extracts each control's label and role (`extract.ts`) and then drops them, and the prompt summary leaves selectors out entirely. "How do I pay and upgrade" fails even though a Billing button is on every page.
2. **No shared UI.** The analyzer skips components that most pages import, and that app shell is exactly where Billing, Profile and Log out live. When shell controls do leak in, they are copied onto every page: the dogfood config has six copies of `#billing-button`.
3. **Two unrelated kinds of action.** Page actions are a single click. Top-level API actions are never executed. Neither takes parameters, and nothing can be added from code.
4. **Navigation edges are guessed.** `reachableFrom` lists parents, but the links in the code (`<Link to>`, `href`, `navigate('/x')`) are not recorded. So steps can only look for `a[href]`.
5. **Keeping human edits relies on a heuristic.** A placeholder description means "unreviewed". Every other field is kept or overwritten by special-case rules.
6. **Nothing for contributors to target.** There is no schema and no extension points.

Nothing is published to npm or PyPI yet. A breaking v2 is cheap now and expensive later.

## Principles

- **Two verbs.** Every answer either goes to a page, optionally pointing at an element, or does an action. A field earns its place by making one of those more accurate.
- **Show the model what the user sees.** Labels, not selectors. A selector is only for finding the element.
- **Facts in the file, behavior in code.** The JSON describes the app and is generated, then edited. Code holds `execute` functions, auth and filters. The file never contains code.
- **Small required core.** A page needs only `path`. An action needs only `name`, `description` and one way to run. Everything else is optional and additive.
- **Open by default.** It has a published JSON Schema. Readers ignore unknown fields, and `x-*` fields are reserved for extensions and kept on re-runs.

## The file: `spotter.graph.json`

```json
{
  "$schema": "./node_modules/spotter-sdk/schema/graph.v2.json",
  "version": "2",
  "app": { "name": "Acme", "description": "Invoicing for small agencies" },
  "pages": [
    { "path": "/settings", "title": "Settings", "description": "Account settings hub" },
    {
      "path": "/settings/billing",
      "title": "Billing",
      "description": "Change your plan, update your card and download past invoices",
      "keywords": ["pay", "upgrade", "subscription", "invoice"],
      "parent": "/settings",
      "elements": [
        { "id": "change_plan", "label": "Change plan", "role": "button" },
        { "id": "download_invoice", "label": "Download invoice", "role": "link", "selector": "[data-testid=\"invoice-dl\"]" }
      ]
    },
    { "path": "/loading", "hidden": true, "hiddenReason": "Interstitial" }
  ],
  "surfaces": [
    {
      "id": "app_shell",
      "description": "Sidebar on every signed-in page",
      "elements": [
        { "id": "invoices", "label": "Invoices", "role": "link", "to": "/invoices" },
        { "id": "account", "label": "Account", "role": "button", "opens": "account_menu" }
      ]
    },
    {
      "id": "account_menu",
      "elements": [
        { "id": "billing", "label": "Billing", "role": "menuitem", "to": "/settings/billing" },
        { "id": "log_out", "label": "Log out", "role": "menuitem" }
      ]
    }
  ],
  "actions": [
    {
      "name": "change_plan",
      "description": "Upgrade or downgrade the subscription plan",
      "page": "/settings/billing",
      "steps": [{ "click": "change_plan" }]
    },
    {
      "name": "change_theme",
      "description": "Change the application theme",
      "params": { "theme": { "enum": ["light", "dark"] } }
    }
  ]
}
```

`change_theme` has no `steps`, so it must be implemented in code (see [Code actions](#code-actions-the-hackable-part)).

### Page

| Field | Required | Meaning |
|---|---|---|
| `path` | yes | URL path. Params (`/projects/:projectId`, optional `:lang?`) and a trailing splat, as in v1.3 |
| `title` | no | Page name, used in breadcrumbs ("Settings → Billing"). Defaults to the last static path segment |
| `description` | no | What the page is for, in users' words. This is what the model matches against |
| `keywords` | no | Words users type that the description lacks ("pay", "upgrade") |
| `parent` | no | Breadcrumb parent's path. Replaces `reachableFrom` |
| `elements` | no | Controls on this page (below) |
| `hidden` | no | `true` means the page is never offered. Replaces `navigable: false` |
| `hiddenReason` | no | Why it is hidden. Informational |
| `source` | no | `{ "file": "app/routes/billing.tsx" }`. Lets people find the page; used by adapters and merges |

### Element

An element is a control the user can see, on a page or in a surface.

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | snake_case, unique within its page or surface |
| `label` | yes | Visible text or accessible name. This is what the model sees |
| `role` | no | `button`, `link`, `menuitem`, `tab`, `switch`, `checkbox`, `textbox`, `combobox` |
| `selector` | no | CSS or role selector, as in v1. Defaults to `role=<role>[name="<label>"]` |
| `description` | no | Only when the label isn't enough ("Opens the account menu") |
| `to` | no | Path this element navigates to. These are the real navigation edges |
| `opens` | no | Id of the surface it opens (menu, drawer, dialog) |

An element is referenced by `id` from the current page, then from the surfaces present there. To be explicit, write `<surface id>:<id>` or `<page path>:<id>`.

### Surface

A surface is UI shared by many pages: the app shell, a user menu, a command palette.

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | snake_case |
| `description` | no | Where it appears and what it holds |
| `on` | no | Page path patterns where it is present. Default: every page that isn't hidden. A surface that some element `opens` is present wherever that element is |
| `elements` | yes | As above |

Shared controls appear in the prompt once, not once per page. Menus become reachable: Billing is two clicks away on every page (Account → Billing).

### Action

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | snake_case, unique |
| `description` | yes | What it does, for matching |
| `keywords` | no | As for pages |
| `params` | no | JSON Schema `properties` subset: `type` (string, number, boolean), `enum`, `description`. Optional `required: [...]` sits next to `params` |
| `page` | no | Where it happens. The runtime goes there first |
| `steps` | no | UI recipe the widget runs (below). Without `steps`, the action must be implemented in code, or it is not offered and `analyze` warns |
| `confirm` | no | Ask the user before running. `analyze` sets it for destructive labels (delete, cancel, remove) |
| `hidden` | no | As for pages |

Steps:

- `{ "go": "/path" }`
- `{ "click": "<element ref>" }`
- `{ "fill": "<element ref>", "value": "{param}" }`

In guided mode the widget highlights each click and waits for the user. In auto mode it performs the clicks and then says "Done." `fill` comes in phase B, because React-controlled inputs need the native value setter plus an `input` event.

v1's top-level API actions (`intent`, `endpoint`) are dropped. They were never executed, and server code actions (below) do the same job with the host's own auth.

## Code actions (the hackable part)

Behavior lives in code and is registered at runtime. A code action can run in the browser or on the server.

**Browser.** It runs as the user, exactly like a click would:

```ts
Spotter.init({ proxyUrl: '/api/spotter' })

Spotter.action({
  name: 'change_theme',
  description: 'Change the application theme',
  params: { theme: { enum: ['light', 'dark'] } },
  execute: async ({ theme }) => { setTheme(theme); return `Switched to ${theme} mode` },
})
```

**Server.** It runs inside the host's endpoint, after the host's own auth middleware:

```ts
createSpotterProxy({
  config, llm,
  actions: [{
    name: 'resend_invoice',
    description: 'Email an invoice to the customer again',
    params: { invoiceId: { type: 'string' } },
    required: ['invoiceId'],
    confirm: true,
    execute: async ({ invoiceId }, req) => { await invoices.resend(invoiceId, req.user); return 'Sent.' },
  }],
})
```

Python mirrors this: `create_spotter_proxy(actions=[...])`.

How code actions combine with the file:

- **Advertising.** The widget sends a manifest of its browser actions with each query: name, description and params, never `execute`. The endpoint adds them, and its own server actions, to the per-request view.
- **Precedence.** A code action with the same name as a file action takes over its `execute`. Fields set in the file, such as `description`, `keywords` and `confirm`, still apply, so a non-developer can tune wording without touching code.
- **Trust.**
  - A browser manifest can only affect that user's own session.
  - Server actions validate `args` against `params` before `execute` runs, and they get `req` so the host checks permissions as it would in any API handler.
  - `confirm` is a UX guard, not authorization.
- **Packs.** Because an action is just an object, an npm package can export a list of them (`spotter-actions-stripe-portal`). This is how integrations ship.

## What the model sees

The per-request view (v1.3's params filling and `routeFilter`, unchanged) is rendered as:

```
App: Acme. Invoicing for small agencies.

Pages:
  - /settings: "Settings" Account settings hub
  - /settings/billing: "Billing" Change your plan, update your card and download past invoices (also: pay, upgrade, subscription, invoice) [in: /settings]
      controls: Change plan (button), Download invoice (link)

On every page (app_shell):
  controls: Invoices (link → /invoices), Account (button, opens account_menu)
account_menu:
  controls: Billing (menuitem → /settings/billing), Log out (menuitem)

Actions:
  - change_plan [on /settings/billing]: Upgrade or downgrade the subscription plan
  - change_theme(theme: "light" | "dark"): Change the application theme
  - resend_invoice(invoiceId: string) [asks first]: Email an invoice to the customer again
```

The model must return a JSON object, one of:

- `{"type":"navigate","page":"/settings/billing","element":"change_plan"}`, where `element` is optional
- `{"type":"act","action":"change_theme","args":{"theme":"dark"}}`
- `{"type":"none"}`

Budget: about 60 pages × 6 controls × 5 tokens, roughly 2 to 3k tokens, and the prefix is cacheable. Each page lists at most 20 controls, ranked with `to` and `opens` links first. Pages with more get a "+N more" note.

## Responses (endpoint → widget)

| `type` | Fields | Widget does |
|---|---|---|
| `navigate` | `steps`, `breadcrumb` (titles), `message` | Says "Taking you to Settings → Billing." and runs the steps |
| `act` | `action`, `args`, `confirm?` | Runs the browser action (asks first if `confirm`) and says its return value, or "Done." |
| `done` | `action`, `message` | The server ran it. Shows the message |
| `confirm` | `action`, `args`, `message` | Asks the user. On yes, sends the query again with `confirmed: { action, args }`, and the endpoint runs it without asking the model again |
| `unhandled`, `error` | as v1 | as v1 |

File actions with `steps` come back as `navigate` with `action` set, so guided and auto mode work as they do today.

## Navigation steps

To reach page P, optionally pointing at element E, from the current page C:

1. If P is C, skip to E.
2. **Direct element.** An element on C, or in a surface present on C, has `to: P`. If it sits in a surface some element `opens`, click that opener first (Account, then Billing).
3. **Parent chain.** Reach P's `parent` the same way, then link from it.
4. **Fallback.** `a[href="P"]`, otherwise a direct URL change, as today.
5. **Element.** If E is set, highlight or click it, opening its surface first if it is in one.

## Analyzer changes

- **Keep labels and roles.** Each control is already extracted with `label` and `role`. Write them as elements instead of discarding them.
- **Shared components become surfaces.** A component imported by most pages is analyzed once into `app_shell`, with `on` set to the pages that import it. It is no longer skipped or copied onto every page.
- **Record link edges.** String paths in `<Link to>`, `<NavLink>`, `<a href>`, `router.push()`, `navigate()` and `redirect()` become `to` on the element.
- **Menus.** A trigger and content pair, recognized through [semantics packs](#extension-points), becomes a surface plus `opens`.
- **With a key:** the model writes `title`, `description`, `keywords`, `hidden` and actions whose steps reference element ids.
- **Without a key:** the description is built from the title and labels ("Billing: Change plan, Download invoice"), instead of "Billing page". Matching then works on day one.

## Keeping human edits: three-way merge

`analyze` writes what it generated to `.spotter/graph.base.json`, and that file is committed. On a re-run, each field is merged three ways:

| Field in the file | Result |
|---|---|
| Same as base (nobody edited it) | Take the fresh value |
| Different from base (a person edited it) | Keep the edit |
| Not in base (a person added it) | Keep it |

A page or element that disappeared from code is removed if nobody edited it. If someone did, it is kept and `analyze` reports it. Without a base file, v1's rules apply. This replaces every special-case "kept on re-run" rule.

## Extension points

What the open format lets people contribute:

| Contribution | Mechanism | Phase |
|---|---|---|
| Framework adapters (Angular, SvelteKit, Nuxt, Remix) | Adapter module | C |
| React and Angular component detectors, component semantics (MUI, Radix, Headless UI, internal design systems) | Semantics pack (JSON, no code) | C |
| Custom actions, integrations | Code actions, action packs (npm) | B |
| Hosted apps (Salesforce, HubSpot), auth for crawling | Remote adapter: crawls a running app with a login | later, with the live harness |
| Anything else | `x-*` fields on any object | A |

**Adapter.** It turns a project into a fragment of the graph. The built-in React Router, Vue Router and Next.js analyzers are refactored onto this interface, so contributors copy a working example.

```ts
export interface SpotterAdapter {
  name: string
  detect(project: Project): boolean | Promise<boolean>
  analyze(project: Project): Promise<GraphFragment>   // same schema; pages, surfaces, actions
}
```

Adapters are loaded with `spotter-sdk analyze --adapter <package or path>` or from `"spotter": { "adapters": [...] }` in `package.json`. Their fragments are merged by page path and element id.

**Semantics pack.** It teaches the analyzer what a component library's components are:

```json
{
  "name": "radix-ui",
  "components": {
    "DropdownMenu.Trigger": { "opens": "menu" },
    "DropdownMenu.Item": { "role": "menuitem" },
    "Switch.Root": { "role": "switch" },
    "Tabs.Trigger": { "role": "tab" }
  }
}
```

## Migration from v1

The runtime loads v1 by upgrading it in memory. `analyze` rewrites the file as v2 and renames it.

| v1 | v2 |
|---|---|
| `routes` | `pages` |
| `reachableFrom[0]` | `parent` |
| `navigable: false`, `note` | `hidden: true`, `hiddenReason` |
| `selectors: { key: sel }` | `elements: [{ id: key, label: <from the role selector's name, else key in words>, selector: sel }]` |
| route `actions[]` | top-level `actions` with `page` and `steps: [{ click: <element> }]` |
| top-level `actions` (API) | dropped, with a warning. Use a server code action |
| `role` | dropped. Use `routeFilter` |
| `mcpServers` | dropped until MCP tools are actions (later) |

## Phases

**A. Map v2.** This fixes the dogfood failure.

- Zod schema, the published JSON Schema, and the v1 loader.
- Analyzer: elements with labels, the app-shell surface, link edges, keywords, and descriptions without a key.
- The summary, the prompt, the step resolution and the breadcrumb message.
- Three-way merge.
- Conformance fixtures for the summary, the prompt and the steps, in TypeScript and Python.

Done when, on an app analyzed with no key, "how do I pay and upgrade" reaches billing through the shell control, and the `eval` score on the dogfood question set goes up.

**B. Act.**

- File actions with steps, run in auto mode ending in "Done."
- `Spotter.action`, server actions (Node and Python), and the `act`, `done` and `confirm` responses.
- `fill` steps.
- Event log: `responseType: "act"`, `actionName`, the outcome.

**C. Open.**

- Adapter interface (refactoring the built-ins), `--adapter`, semantics packs for Radix, MUI and Headless UI.
- An adapter authoring guide, and the schema published with the package.

**Later.** Declarative HTTP actions (if code actions prove insufficient), MCP tools as actions, the live crawler with remote and auth adapters, and records ("open invoice 1042").

## Decisions needed

1. **Rename the file** `spotter.config.json` → `spotter.graph.json`. Recommended: it is the graph, not runtime config, and nothing is published yet.
2. **Drop declarative API actions** in favor of server code actions for now. Recommended: they were never executed, and code gets auth right for free.
3. **Commit `.spotter/graph.base.json`** for the merge. Recommended: without it, teammates' re-runs can't tell edits from stale output.
