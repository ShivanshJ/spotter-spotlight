# Chat Agent and Graph v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn Spotter's one-shot route classifier into a chat agent that goes (navigate, then reveal the tab or dialog), does (runs browser-registered actions), offers choices that resolve without a second model call, and never dead-ends, on top of graph format v2 (pages, elements with labels, shared surfaces, operations).

**Architecture:** The new runtime lives in `src/graph/` (format: schema, v1 upgrade, lookups, path patterns) and `src/agent/` (view → summary → prompt → model → decision → response). The endpoint, `dev` and `eval` switch to it in one task, and then the old `src/proxy/{answer,view,site-map,navigate-steps}.ts` are deleted. The widget becomes a chat that holds the conversation and resolves "1"/"yes"/"no" locally. The analyzer writes v2: elements with labels, link edges, reveal hints, and an `app_shell` surface. Python mirrors the endpoint, pinned by new shared conformance fixtures.

**Tech Stack:** TypeScript, zod, vitest + jsdom, tsup; Python 3.11+, pydantic v2, pytest; the OpenAI SDK (OpenAI-compatible providers).

**Spec:** `docs/superpowers/specs/2026-12-01-application-graph-v2-design.md`. Read it before each task. Where this plan and the spec disagree, the spec wins. Report the disagreement.

---

## Ground rules for every task

- Work on branch `feat/chat-agent`. Never touch anything outside this repo, especially `/Users/shivansh/repos/monorepo/`.
- **Code style:** no semicolons, single quotes, 2-space indent, small functions, at most 3 parameters (use an options object), no flag parameters, comments only where the why isn't obvious. Build DOM with `createElement`/`textContent` only, never `innerHTML`.
- **TypeScript checks:** `npm run typecheck && npm run lint && npm test` must pass at the end of every task. Run `npm run build` when a task touches the widget or CLI.
- **Python checks:** `cd packages/python && .venv/bin/python -m pytest -q` must pass at the end of every task.
- **Conformance:** files in `/conformance` are shared by both SDKs. Never edit a fixture just to make a test pass. A fixture changes only when this plan says so.
- **Commits:** commit at the end of each task, with the message given, ending with a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## File map

| File | Responsibility | Task |
|---|---|---|
| `src/graph/paths.ts` | Path pattern utilities, moved from `src/proxy/view.ts` | 1 |
| `src/graph/v1.ts` | v1 config schemas, moved from `src/types.ts` (used only for upgrade) | 1 |
| `src/graph/schema.ts` | v2 zod schemas and types | 1 |
| `src/graph/upgrade.ts` | v1 → v2 | 1 |
| `src/graph/load.ts` | `parseGraph`, `loadGraph` | 1 |
| `src/graph/lookup.ts` | `titleOf`, `selectorOf`, `isClickable`, `surfacesOn`, `findElement`, `findControlTo`, `openerOf` | 1 |
| `src/agent/types.ts` | Wire types: `Turn`, `ActionManifest`, `NavigateReply`, `RunReply`, `Choice`, `AgentResponse`, `AgentQuery`, `Offered` | 3 |
| `src/agent/view.ts` | Per-request view of a v2 graph | 2 |
| `src/agent/summary.ts` | What the model sees | 2 |
| `src/agent/prompt.ts` | Agent prompt | 3 |
| `src/agent/decide.ts` | Model JSON → `Decision` | 3 |
| `src/agent/model.ts` | The model call with history | 3 |
| `src/agent/steps.ts` | Navigation steps, breadcrumb, `navigateReply` | 4 |
| `src/agent/respond.ts` | `Decision` → `AgentResponse` (validation, confirm, args) | 5 |
| `src/agent/answer.ts` | `answerMessage`: the whole pipeline, plus parsing history and the manifest | 6 |
| `src/agent/conformance.test.ts` | Shared fixtures, TypeScript side | 1–5 |
| `src/widget/conversation.ts` | History, pending offer, `matchReply` | 7 |
| `src/widget/actions.ts` | `Spotter.action` registry | 7 |
| `src/cli/analyze/elements.ts` | Controls → v2 elements, shared by enrich and the writer | 9 |
| `packages/python/spotter_sdk/{graph,paths,lookup,graph_view,summary}.py` | Python format + view + summary | 10 |
| `packages/python/spotter_sdk/{prompt,decide,steps,respond}.py` | Python agent | 11 |

---

### Task 1: Graph v2 format: schema, v1 upgrade, loader, lookups

**Files:**
- Create: `src/graph/paths.ts`, `src/graph/v1.ts`, `src/graph/schema.ts`, `src/graph/upgrade.ts`, `src/graph/load.ts`, `src/graph/lookup.ts`
- Create tests: `src/graph/upgrade.test.ts`, `src/graph/load.test.ts`, `src/graph/lookup.test.ts`, `src/agent/conformance.test.ts`
- Create fixtures: `conformance/graph.json`, `conformance/config-upgraded.json`
- Modify: `src/proxy/view.ts` (import moved functions), `src/types.ts` (re-export v1 from `src/graph/v1.ts`), `src/test-helpers/conformance.ts` (add `loadConformanceGraph`)

- [ ] **Step 1: Move the path pattern utilities.** Create `src/graph/paths.ts` by moving `Segment`, `segmentsOf`, `parse`, `isDynamic`, `currentPathname`, `matchFrom`, `matchPattern`, `specificity`, `sharesStaticPrefix`, `valueByPosition` and `fillPattern` verbatim from `src/proxy/view.ts`. Move `paramsFromPath` too, with this changed signature (it takes paths, not routes):

```ts
export function paramsFromPath(paths: string[], pathname: string): Record<string, string> {
  let best: { score: number; params: Record<string, string> } | null = null
  for (const pattern of paths) {
    const params = matchPattern(pattern, pathname)
    if (!params) continue
    const score = specificity(pattern)
    if (!best || score > best.score) best = { score, params }
  }
  return best?.params ?? {}
}
```

In `src/proxy/view.ts`, import from `../graph/paths`. Re-export `isDynamic`, `currentPathname`, `matchPattern` and `fillPattern` so existing importers keep working, and keep a local wrapper for the old signature:

```ts
export { isDynamic, currentPathname, matchPattern, fillPattern } from '../graph/paths'

export function paramsFromPath(routes: Route[], pathname: string): Record<string, string> {
  return pathsParams(routes.map(r => r.path), pathname)
}
```

(`import { paramsFromPath as pathsParams, ... } from '../graph/paths'`.) Run `npx vitest run src/proxy` and expect PASS (behavior unchanged).

- [ ] **Step 2: Move the v1 schemas.** Move `PageActionSchema`, `RouteSchema`, `ActionSchema`, `MCPServerSchema`, `SpotterConfigSchema` and their inferred types (`Route`, `PageAction`, `Action`, `MCPServer`, `SpotterConfig`) from `src/types.ts` into `src/graph/v1.ts`. In `src/types.ts` add `export * from './graph/v1'` in their place. Leave `NavigateStep`, `SpotterQuery` and `SpotterResponse` in `src/types.ts`. Run `npm run typecheck` and expect PASS.

- [ ] **Step 3: Write `src/graph/schema.ts`.**

```ts
import { z } from 'zod'

export const ParamSchema = z.object({
  type: z.enum(['string', 'number', 'boolean']).optional(),
  enum: z.array(z.union([z.string(), z.number()])).optional(),
  description: z.string().optional(),
})

export const ElementSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  role: z.string().optional(),
  selector: z.string().optional(),
  description: z.string().optional(),
  to: z.string().optional(),
  opens: z.string().optional(),
  reveals: z.boolean().optional(),
})

export const PageSchema = z.object({
  path: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  parent: z.string().optional(),
  elements: z.array(ElementSchema).optional(),
  hidden: z.boolean().optional(),
  hiddenReason: z.string().optional(),
  source: z.object({ file: z.string() }).optional(),
})

export const SurfaceSchema = z.object({
  id: z.string().min(1),
  description: z.string().optional(),
  on: z.array(z.string()).optional(),
  elements: z.array(ElementSchema),
})

export const GraphActionSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  keywords: z.array(z.string()).optional(),
  params: z.record(ParamSchema).optional(),
  required: z.array(z.string()).optional(),
  page: z.string().optional(),
  element: z.string().optional(),
  confirm: z.boolean().optional(),
})

export const GraphSchema = z.object({
  version: z.literal('2'),
  app: z.object({ name: z.string().optional(), description: z.string().optional() }).optional(),
  pages: z.array(PageSchema),
  surfaces: z.array(SurfaceSchema).default([]),
  actions: z.array(GraphActionSchema).default([]),
})

export type Param = z.infer<typeof ParamSchema>
export type GraphElement = z.infer<typeof ElementSchema>
export type Page = z.infer<typeof PageSchema>
export type Surface = z.infer<typeof SurfaceSchema>
export type GraphAction = z.infer<typeof GraphActionSchema>
export type Graph = z.infer<typeof GraphSchema>
```

- [ ] **Step 4: Create the fixtures.** `conformance/graph.json`, the canonical v2 graph that every later fixture uses:

```json
{
  "version": "2",
  "app": { "name": "Acme", "description": "Invoicing for small agencies" },
  "pages": [
    {
      "path": "/settings", "title": "Settings", "description": "Account settings hub",
      "elements": [{ "id": "billing_tab", "label": "Billing", "role": "tab", "to": "/settings/billing" }]
    },
    {
      "path": "/settings/billing", "title": "Billing", "description": "Manage subscription and payment",
      "keywords": ["pay", "upgrade"], "parent": "/settings",
      "elements": [
        { "id": "change_plan", "label": "Change plan", "role": "button", "selector": "[data-testid=\"change-plan\"]", "description": "Upgrade or downgrade the subscription plan", "reveals": true },
        { "id": "cancel_subscription", "label": "Cancel subscription", "role": "button" }
      ]
    },
    {
      "path": "/settings/appearance", "description": "Theme and display preferences", "parent": "/settings",
      "elements": [{ "id": "theme_toggle", "label": "Dark mode", "role": "switch", "selector": "[data-testid=\"theme-toggle\"]" }]
    },
    { "path": "/projects", "title": "Projects", "description": "All your projects" },
    { "path": "/projects/new", "title": "New project", "description": "Create a project", "parent": "/projects" },
    { "path": "/projects/:projectId", "title": "Project", "description": "This project's tasks and activity", "parent": "/projects" },
    {
      "path": "/projects/:projectId/settings", "title": "Project settings", "description": "This project's settings", "parent": "/projects/:projectId",
      "elements": [{ "id": "rename", "label": "Rename", "role": "button", "description": "Rename this project" }]
    },
    { "path": "/docs/*", "description": "Help articles" },
    { "path": "/paywall", "hidden": true, "hiddenReason": "Interstitial" }
  ],
  "surfaces": [
    {
      "id": "app_shell", "description": "Sidebar",
      "elements": [
        { "id": "projects_link", "label": "Projects", "role": "link", "to": "/projects" },
        { "id": "account", "label": "Account", "role": "button", "opens": "account_menu" }
      ]
    },
    {
      "id": "account_menu",
      "elements": [
        { "id": "billing_item", "label": "Billing", "role": "menuitem", "to": "/settings/billing" },
        { "id": "log_out", "label": "Log out", "role": "menuitem" }
      ]
    }
  ],
  "actions": [
    {
      "name": "change_theme", "description": "Change the application theme",
      "params": { "theme": { "enum": ["light", "dark"] } }, "required": ["theme"],
      "page": "/settings/appearance", "element": "theme_toggle"
    },
    { "name": "delete_account", "description": "Delete your account", "confirm": true }
  ]
}
```

`conformance/config-upgraded.json`, the expected upgrade of the existing v1 `conformance/config.json`:

```json
{
  "version": "2",
  "pages": [
    { "path": "/settings", "description": "Account settings hub" },
    {
      "path": "/settings/billing", "title": "Billing", "description": "Manage subscription and payment", "parent": "/settings",
      "elements": [
        { "id": "change_plan", "label": "Change plan", "selector": "[data-testid=\"change-plan\"]", "description": "Upgrade or downgrade subscription plan" },
        { "id": "download_invoice", "label": "Download invoice", "selector": "[aria-label=\"Download invoice\"]", "description": "Download an invoice PDF" }
      ]
    },
    { "path": "/rewards", "description": "Points balance and rewards history" },
    {
      "path": "/settings/appearance", "description": "Theme and display preferences",
      "elements": [{ "id": "theme_toggle", "label": "Theme toggle", "selector": "[data-testid=\"theme-toggle\"]" }]
    },
    { "path": "/projects", "description": "All your projects" },
    { "path": "/projects/new", "description": "Create a project" },
    { "path": "/projects/:projectId", "description": "This project's tasks and activity", "parent": "/projects" },
    {
      "path": "/projects/:projectId/settings", "description": "This project's settings", "parent": "/projects/:projectId",
      "elements": [{ "id": "rename_project", "label": "Rename", "role": "button", "selector": "role=button[name=\"Rename\"]", "description": "Rename this project" }]
    },
    { "path": "/docs/*", "description": "Help articles" },
    { "path": "/paywall", "description": "Upgrade prompt shown when a feature needs a paid plan", "hidden": true, "hiddenReason": "Users are sent here by the app; it is not a page they ask for" }
  ],
  "surfaces": [],
  "actions": []
}
```

- [ ] **Step 5: Write failing tests.** `src/graph/upgrade.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { upgradeV1, snakeCase, words } from './upgrade'
import { SpotterConfigSchema } from './v1'

const v1 = (routes: unknown[]) => SpotterConfigSchema.parse({ version: '1', routes, actions: [] })

describe('upgradeV1', () => {
  it('turns selectors into labeled elements, reading label and role from role selectors', () => {
    const graph = upgradeV1(v1([{ path: '/a', description: 'A', selectors: { billingButton: '#billing-button', saveButton: 'role=button[name="Save"]' } }]))
    expect(graph.pages[0].elements).toEqual([
      { id: 'billing_button', label: 'Billing button', selector: '#billing-button' },
      { id: 'save_button', label: 'Save', role: 'button', selector: 'role=button[name="Save"]' },
    ])
  })

  it('folds a page action into the element with the same selector', () => {
    const graph = upgradeV1(v1([{ path: '/a', description: 'A', selectors: { plan: '#plan' }, actions: [{ name: 'change_plan', description: 'Change it', selector: '#plan' }] }]))
    expect(graph.pages[0].elements).toEqual([{ id: 'plan', label: 'Plan', selector: '#plan', description: 'Change it' }])
  })

  it('maps reachableFrom, navigable and note', () => {
    const graph = upgradeV1(v1([
      { path: '/a/b', description: 'B', reachableFrom: ['/a', '/x'] },
      { path: '/c', description: 'C', navigable: false, note: 'why' },
      { path: '/d', description: 'D', navigable: true },
    ]))
    expect(graph.pages.map(p => [p.parent, p.hidden, p.hiddenReason])).toEqual([['/a', undefined, undefined], [undefined, true, 'why'], [undefined, false, undefined]])
  })

  it('drops top-level API actions and mcpServers', () => {
    const graph = upgradeV1(SpotterConfigSchema.parse({ version: '1', routes: [], actions: [{ intent: 'x', type: 'api', endpoint: 'GET /x', auth: 'session' }] }))
    expect(graph).toEqual({ version: '2', pages: [], surfaces: [], actions: [] })
  })

  it('keeps element ids unique', () => {
    const graph = upgradeV1(v1([{ path: '/a', description: 'A', selectors: { saveButton: '#a', 'save-button': '#b' } }]))
    expect(graph.pages[0].elements!.map(e => e.id)).toEqual(['save_button', 'save_button_2'])
  })
})

describe('naming helpers', () => {
  it('snake-cases camelCase and punctuation', () => {
    expect(snakeCase('billingButton')).toBe('billing_button')
    expect(snakeCase('Save & Close')).toBe('save_close')
  })
  it('turns an id into words', () => {
    expect(words('change_plan')).toBe('Change plan')
    expect(words('themeToggle')).toBe('Theme toggle')
  })
})
```

`src/graph/load.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { parseGraph } from './load'

describe('parseGraph', () => {
  it('parses v2 and fills defaults', () => {
    expect(parseGraph({ version: '2', pages: [{ path: '/' }] })).toEqual({ version: '2', pages: [{ path: '/' }], surfaces: [], actions: [] })
  })
  it('upgrades v1', () => {
    expect(parseGraph({ version: '1', routes: [{ path: '/a', description: 'A' }], actions: [] }).pages).toEqual([{ path: '/a', description: 'A' }])
  })
  it('rejects an unknown version', () => {
    expect(() => parseGraph({ version: '3', pages: [] })).toThrow()
  })
})
```

`src/graph/lookup.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { findControlTo, findElement, isClickable, openerOf, selectorOf, surfacesOn, titleOf } from './lookup'
import { parseGraph } from './load'
import { readConformanceJson } from '../test-helpers/conformance'

const graph = parseGraph(readConformanceJson('graph.json'))
const page = (path: string) => graph.pages.find(p => p.path === path) ?? { path }

describe('titleOf', () => {
  it('uses the title, else the last static segment in words, else Home', () => {
    expect(titleOf({ path: '/x', title: 'Billing' })).toBe('Billing')
    expect(titleOf({ path: '/settings/display-options' })).toBe('Display options')
    expect(titleOf({ path: '/projects/:projectId' })).toBe('Projects')
    expect(titleOf({ path: '/' })).toBe('Home')
  })
})

describe('selectorOf and isClickable', () => {
  it('defaults to a role selector and escapes quotes', () => {
    expect(selectorOf({ id: 'a', label: 'Say "hi"', role: 'button' })).toBe('role=button[name="Say \\"hi\\""]')
    expect(selectorOf({ id: 'a', label: 'X', selector: '#x' })).toBe('#x')
    expect(selectorOf({ id: 'a', label: 'X' })).toBeUndefined()
  })
  it('clicks tabs, links, navigators, openers and revealers only', () => {
    expect(isClickable({ id: 'a', label: 'A', role: 'tab' })).toBe(true)
    expect(isClickable({ id: 'a', label: 'A', role: 'button', reveals: true })).toBe(true)
    expect(isClickable({ id: 'a', label: 'A', role: 'button', opens: 'menu' })).toBe(true)
    expect(isClickable({ id: 'a', label: 'A', role: 'menuitem', to: '/x' })).toBe(true)
    expect(isClickable({ id: 'a', label: 'Delete', role: 'button' })).toBe(false)
  })
})

describe('surfaces', () => {
  it('puts unopened surfaces everywhere and opened ones where their opener is', () => {
    expect(surfacesOn({ graph, page: page('/projects') }).map(s => s.id)).toEqual(['app_shell', 'account_menu'])
    const noShell = { ...graph, surfaces: graph.surfaces.map(s => (s.id === 'app_shell' ? { ...s, on: ['/settings'] } : s)) }
    expect(surfacesOn({ graph: noShell, page: page('/projects') }).map(s => s.id)).toEqual([])
  })
  it('matches on patterns', () => {
    const scoped = { ...graph, surfaces: [{ id: 's', on: ['/settings/*'], elements: [] }] }
    expect(surfacesOn({ graph: scoped, page: page('/settings/billing') }).map(s => s.id)).toEqual(['s'])
  })
  it('finds elements on the page first, then in present surfaces, with the opener', () => {
    expect(findElement({ graph, page: page('/settings/billing') }, 'change_plan')).toEqual({ element: graph.pages[1].elements![0] })
    const item = findControlTo({ graph, page: page('/projects') }, '/settings/billing')!
    expect(item.element.id).toBe('billing_item')
    expect(item.surface!.id).toBe('account_menu')
    expect(openerOf({ graph, page: page('/projects') }, 'account_menu')!.id).toBe('account')
  })
})

describe('upgrade conformance', () => {
  it('matches config-upgraded.json', () => {
    expect(parseGraph(readConformanceJson('config.json'))).toEqual(readConformanceJson('config-upgraded.json'))
  })
})
```

Run `npx vitest run src/graph` and expect FAIL (modules missing).

- [ ] **Step 6: Implement `src/graph/upgrade.ts`.**

```ts
import type { PageAction, Route, SpotterConfig } from './v1'
import type { Graph, GraphElement, Page } from './schema'

const ROLE_SELECTOR = /^role=([a-z]+)\[name="((?:[^"\\]|\\.)*)"\]$/

export function snakeCase(name: string): string {
  return name.trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase()
}

export function words(id: string): string {
  const spaced = snakeCase(id).replace(/_/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export function uniqueId(id: string, taken: Set<string>): string {
  let candidate = id
  for (let n = 2; taken.has(candidate); n++) candidate = `${id}_${n}`
  taken.add(candidate)
  return candidate
}

function elementFrom(key: string, selector: string, taken: Set<string>): GraphElement {
  const role = selector.match(ROLE_SELECTOR)
  const label = role ? role[2].replace(/\\(.)/g, '$1') : words(key)
  return { id: uniqueId(snakeCase(key), taken), label, ...(role ? { role: role[1] } : {}), selector }
}

function elementsOf(route: Route): GraphElement[] {
  const taken = new Set<string>()
  const elements = Object.entries(route.selectors ?? {}).map(([key, selector]) => elementFrom(key, selector, taken))
  for (const action of route.actions ?? []) addPageAction(elements, action, taken)
  return elements
}

function addPageAction(elements: GraphElement[], action: PageAction, taken: Set<string>): void {
  const match = elements.find(e => e.selector === action.selector)
  if (match) match.description = action.description
  else elements.push({ ...elementFrom(action.name, action.selector, taken), description: action.description })
}

function hiddenFields(route: Route): Partial<Page> {
  if (route.navigable === true) return { hidden: false }
  if (route.navigable !== false) return {}
  return { hidden: true, ...(route.note ? { hiddenReason: route.note } : {}) }
}

function upgradeRoute(route: Route): Page {
  const elements = elementsOf(route)
  return {
    path: route.path,
    ...(route.title ? { title: route.title } : {}),
    ...(route.description ? { description: route.description } : {}),
    ...(route.reachableFrom?.[0] ? { parent: route.reachableFrom[0] } : {}),
    ...(elements.length ? { elements } : {}),
    ...hiddenFields(route),
  }
}

export function upgradeV1(config: SpotterConfig): Graph {
  return { version: '2', pages: config.routes.map(upgradeRoute), surfaces: [], actions: [] }
}
```

- [ ] **Step 7: Implement `src/graph/load.ts`.**

```ts
import fs from 'fs/promises'
import { GraphSchema, type Graph } from './schema'
import { SpotterConfigSchema } from './v1'
import { upgradeV1 } from './upgrade'

export function parseGraph(raw: unknown): Graph {
  const version = raw && typeof raw === 'object' ? (raw as { version?: unknown }).version : undefined
  return version === '1' ? upgradeV1(SpotterConfigSchema.parse(raw)) : GraphSchema.parse(raw)
}

export async function loadGraph(file: string): Promise<Graph> {
  return parseGraph(JSON.parse(await fs.readFile(file, 'utf-8')))
}
```

- [ ] **Step 8: Implement `src/graph/lookup.ts`.**

```ts
import { matchPattern } from './paths'
import type { Graph, GraphElement, Page, Surface } from './schema'

export type PageContext = { graph: Graph; page: Page; pattern?: string }
export type Located = { element: GraphElement; surface?: Surface }

const CLICKABLE_ROLES = new Set(['tab', 'link'])

export function titleOf(page: Pick<Page, 'path' | 'title'>): string {
  if (page.title) return page.title
  const segment = page.path.split('/').filter(s => s && !/^[:*]/.test(s)).pop()
  if (!segment) return 'Home'
  const spaced = segment.replace(/[-_]+/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}

export function selectorOf(element: GraphElement): string | undefined {
  if (element.selector) return element.selector
  if (!element.role) return undefined
  return `role=${element.role}[name="${element.label.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`
}

export function isClickable(element: GraphElement): boolean {
  return CLICKABLE_ROLES.has(element.role ?? '') || !!element.to || !!element.opens || element.reveals === true
}

function allElements(graph: Graph): GraphElement[] {
  return [...graph.pages.flatMap(p => p.elements ?? []), ...graph.surfaces.flatMap(s => s.elements)]
}

function isOn(surface: Surface, pattern: string): boolean {
  return surface.on!.some(p => p === pattern || matchPattern(p, pattern) !== null)
}

export function surfacesOn({ graph, page, pattern = page.path }: PageContext): Surface[] {
  const opened = new Set(allElements(graph).flatMap(e => (e.opens ? [e.opens] : [])))
  const present = graph.surfaces.filter(s => (s.on ? isOn(s, pattern) : !opened.has(s.id)))
  const ids = new Set(present.map(s => s.id))
  let grew = true
  while (grew) {
    grew = false
    for (const element of [...(page.elements ?? []), ...present.flatMap(s => s.elements)]) {
      const surface = element.opens && !ids.has(element.opens) ? graph.surfaces.find(s => s.id === element.opens) : undefined
      if (!surface) continue
      present.push(surface)
      ids.add(surface.id)
      grew = true
    }
  }
  return present
}

function locate(context: PageContext, match: (element: GraphElement) => boolean): Located | null {
  const own = (context.page.elements ?? []).find(match)
  if (own) return { element: own }
  for (const surface of surfacesOn(context)) {
    const element = surface.elements.find(match)
    if (element) return { element, surface }
  }
  return null
}

export function findElement(context: PageContext, id: string): Located | null {
  return locate(context, e => e.id === id)
}

export function findControlTo(context: PageContext, path: string): Located | null {
  return locate(context, e => e.to === path && selectorOf(e) !== undefined)
}

export function openerOf(context: PageContext, surfaceId: string): GraphElement | null {
  const candidates = [
    ...(context.page.elements ?? []),
    ...surfacesOn(context).filter(s => s.id !== surfaceId).flatMap(s => s.elements),
  ]
  return candidates.find(e => e.opens === surfaceId && selectorOf(e) !== undefined) ?? null
}
```

- [ ] **Step 9: Add the conformance helper.** In `src/test-helpers/conformance.ts` add:

```ts
import { parseGraph } from '../graph/load'
import type { Graph } from '../graph/schema'

export function loadConformanceGraph(): Graph {
  return parseGraph(readConformanceJson('graph.json'))
}
```

Create `src/agent/conformance.test.ts` with the upgrade check (later tasks add to this file):

```ts
import { describe, it, expect } from 'vitest'
import { parseGraph } from '../graph/load'
import { readConformanceJson } from '../test-helpers/conformance'

describe('upgrade conformance', () => {
  it('upgrades config.json to config-upgraded.json', () => {
    expect(parseGraph(readConformanceJson('config.json'))).toEqual(readConformanceJson('config-upgraded.json'))
  })
})
```

Remove the duplicate `upgrade conformance` block from `lookup.test.ts`.

- [ ] **Step 10: Verify and commit.** Run `npm run typecheck && npm run lint && npm test` and expect all PASS. Then:

```bash
git add -A && git commit -m "feat(graph): v2 schema, v1 upgrade, loader and lookups"
```

---

### Task 2: Agent view and summary

**Files:**
- Create: `src/agent/view.ts`, `src/agent/summary.ts`, tests `src/agent/view.test.ts`, `src/agent/summary.test.ts`
- Create fixtures: `conformance/view-cases.json`, `conformance/manifest.json`, `conformance/graph-summary.txt`
- Modify: `src/agent/conformance.test.ts`

- [ ] **Step 1: Fixtures.** `conformance/manifest.json` (the browser actions registered in the conformance cases):

```json
[
  { "name": "change_theme", "description": "Switch theme", "params": { "theme": { "enum": ["light", "dark"] } }, "required": ["theme"] }
]
```

`conformance/view-cases.json`:

```json
[
  {
    "name": "no record context leaves out pages with params, splats and hidden pages",
    "url": "https://app.com/settings",
    "expectedPaths": ["/settings", "/settings/billing", "/settings/appearance", "/projects", "/projects/new"]
  },
  {
    "name": "fills params by name and fills parents",
    "url": "https://app.com/projects/42",
    "expectedPaths": ["/settings", "/settings/billing", "/settings/appearance", "/projects", "/projects/new", "/projects/42", "/projects/42/settings"],
    "expectedPatterns": { "/projects/42/settings": "/projects/:projectId/settings" },
    "expectedParents": { "/projects/42/settings": "/projects/42" }
  },
  {
    "name": "fills params by position from a page not in the graph",
    "url": "https://app.com/projects/42/files/9",
    "expectedPaths": ["/settings", "/settings/billing", "/settings/appearance", "/projects", "/projects/new", "/projects/42", "/projects/42/settings"]
  },
  {
    "name": "a static page is never read as a param",
    "url": "https://app.com/projects/new",
    "expectedPaths": ["/settings", "/settings/billing", "/settings/appearance", "/projects", "/projects/new"]
  },
  {
    "name": "the host filter removes pages",
    "url": "https://app.com/settings",
    "deny": ["/settings/billing"],
    "expectedPaths": ["/settings", "/settings/appearance", "/projects", "/projects/new"]
  }
]
```

`conformance/graph-summary.txt` (the summary of the view for `https://app.com/settings` with `manifest.json`):

```
App: Acme. Invoicing for small agencies

Pages:
  - /settings: "Settings" Account settings hub
      controls: billing_tab "Billing" (tab → /settings/billing)
  - /settings/billing: "Billing" Manage subscription and payment (also: pay, upgrade) [in: /settings]
      controls: change_plan "Change plan" (button): Upgrade or downgrade the subscription plan; cancel_subscription "Cancel subscription" (button)
  - /settings/appearance: "Appearance" Theme and display preferences [in: /settings]
      controls: theme_toggle "Dark mode" (switch)
  - /projects: "Projects" All your projects
  - /projects/new: "New project" Create a project [in: /projects]

Shared controls:
  app_shell (every page): Sidebar
      controls: projects_link "Projects" (link → /projects); account "Account" (button, opens account_menu)
  account_menu:
      controls: billing_item "Billing" (menuitem → /settings/billing); log_out "Log out" (menuitem)

Actions:
  - change_theme(theme: "light" | "dark"): Change the application theme [in the UI: /settings/appearance]
```

- [ ] **Step 2: Failing tests.** Add to `src/agent/conformance.test.ts`:

```ts
import { buildView } from './view'
import { summarizeView } from './summary'
import { runnableActions } from './actions'
import { loadConformanceGraph, readConformanceText } from '../test-helpers/conformance'
import type { ActionManifest } from './types'

type ViewCase = { name: string; url: string; deny?: string[]; expectedPaths: string[]; expectedPatterns?: Record<string, string>; expectedParents?: Record<string, string> }

describe('view conformance', () => {
  const graph = loadConformanceGraph()
  for (const c of readConformanceJson<ViewCase[]>('view-cases.json')) {
    it(c.name, () => {
      const deny = new Set(c.deny ?? [])
      const view = buildView(graph, { url: c.url, allow: c.deny ? p => !deny.has(p.path) : undefined })
      expect(view.graph.pages.map(p => p.path)).toEqual(c.expectedPaths)
      for (const [path, pattern] of Object.entries(c.expectedPatterns ?? {})) expect(view.patternOf.get(path)).toBe(pattern)
      for (const [path, parent] of Object.entries(c.expectedParents ?? {})) expect(view.graph.pages.find(p => p.path === path)?.parent).toBe(parent)
    })
  }
})

describe('summary conformance', () => {
  it('matches graph-summary.txt', () => {
    const graph = loadConformanceGraph()
    const view = buildView(graph, { url: 'https://app.com/settings' })
    const actions = runnableActions(graph, readConformanceJson<ActionManifest[]>('manifest.json'))
    expect(summarizeView(view, actions)).toBe(readConformanceText('graph-summary.txt'))
  })
})
```

Note that `runnableActions` lives in `src/agent/actions.ts` (Step 5). `ActionManifest` lives in `src/agent/types.ts`, created now with only these two types; Task 3 adds the rest:

```ts
import type { GraphAction } from '../graph/schema'

export type Turn = { role: 'user' | 'assistant'; text: string }
export type ActionManifest = Pick<GraphAction, 'name' | 'description' | 'params' | 'required' | 'confirm'>
```

`src/agent/summary.test.ts`, for edge cases the fixture doesn't cover:

```ts
import { describe, it, expect } from 'vitest'
import { summarizeView } from './summary'
import { buildView } from './view'
import { parseGraph } from '../graph/load'

const view = (graph: unknown) => buildView(parseGraph(graph), {})

describe('summarizeView', () => {
  it('says (none) for no pages and no actions, and omits the app and shared sections', () => {
    expect(summarizeView(view({ version: '2', pages: [] }), [])).toBe('Pages:\n  (none)\n\nActions:\n  (none)')
  })

  it('caps controls at 20 per page', () => {
    const elements = Array.from({ length: 22 }, (_, i) => ({ id: `c${i}`, label: `C${i}`, role: 'button' }))
    const text = summarizeView(view({ version: '2', pages: [{ path: '/a', elements }] }), [])
    expect(text).toContain('c19 "C19" (button); +2 more')
    expect(text).not.toContain('c20 "C20"')
  })

  it('marks optional params, confirm and keywords on actions', () => {
    const text = summarizeView(view({ version: '2', pages: [] }), [
      { name: 'resend', description: 'Resend an invoice', params: { id: { type: 'string' }, note: {} }, required: ['id'], confirm: true, keywords: ['email'] },
    ])
    expect(text).toContain('  - resend(id: string, note?: string): Resend an invoice (also: email) [asks first]')
  })

  it('drops the arrow when a control links to a page outside the view', () => {
    const text = summarizeView(view({ version: '2', pages: [{ path: '/a', elements: [{ id: 'x', label: 'X', role: 'link', to: '/hidden' }] }, { path: '/hidden', hidden: true }] }), [])
    expect(text).toContain('x "X" (link)')
  })

  it('writes where a scoped surface appears', () => {
    const text = summarizeView(view({ version: '2', pages: [{ path: '/a' }], surfaces: [{ id: 's', on: ['/a', '/b'], elements: [{ id: 'y', label: 'Y' }] }] }), [])
    expect(text).toContain('  s (on /a, /b):\n      controls: y "Y" (element)')
  })
})
```

`src/agent/view.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { buildView, pageContext } from './view'
import { parseGraph } from '../graph/load'
import { surfacesOn } from '../graph/lookup'

describe('buildView', () => {
  it('fills to on elements and drops to that cannot be filled', () => {
    const graph = parseGraph({
      version: '2',
      pages: [
        { path: '/projects/:id', elements: [{ id: 'gear', label: 'Settings', role: 'link', to: '/projects/:id/settings' }] },
        { path: '/projects/:id/settings' },
      ],
      surfaces: [{ id: 'shell', elements: [{ id: 'x', label: 'X', role: 'link', to: '/teams/:teamId' }] }],
    })
    const view = buildView(graph, { url: 'https://a.com/projects/7' })
    expect(view.graph.pages[0].elements![0].to).toBe('/projects/7/settings')
    expect(view.graph.surfaces[0].elements[0].to).toBeUndefined()
  })

  it('keeps a surface whose only opener is on a page the user cannot see out of every page', () => {
    const graph = parseGraph({
      version: '2',
      pages: [{ path: '/a' }, { path: '/paywall', hidden: true, elements: [{ id: 'up', label: 'Upgrade', role: 'button', opens: 'upsell' }] }],
      surfaces: [{ id: 'upsell', elements: [{ id: 'buy', label: 'Buy', role: 'button' }] }],
    })
    const view = buildView(graph, {})
    expect(view.opened.has('upsell')).toBe(true)
    expect(surfacesOn(pageContext(view, view.graph.pages[0])).map(s => s.id)).toEqual([])
  })

  it('gives a page context with its pattern', () => {
    const graph = parseGraph({ version: '2', pages: [{ path: '/p/:id' }] })
    const view = buildView(graph, { url: 'https://a.com/p/3' })
    expect(pageContext(view, view.graph.pages[0]).pattern).toBe('/p/:id')
  })
})
```

Run `npx vitest run src/agent` and expect FAIL.

- [ ] **Step 3: Implement `src/agent/view.ts`.**

```ts
// The per-request view: pages the host's filter allows, with params filled from the current page.
// Pages it can't fill are left out. Spec: "Routes with params" in docs/graph-format.md.
import { currentPathname, fillPattern, isDynamic, paramsFromPath } from '../graph/paths'
import { openedSurfaces, type PageContext } from '../graph/lookup'
import type { Graph, GraphElement, Page } from '../graph/schema'

// `opened` holds the ids of surfaces some element opens, worked out on the full graph, so a surface
// whose opener sits on a page this user can't see is not mistaken for one shown on every page.
export type View = { graph: Graph; patternOf: Map<string, string>; opened: Set<string> }
export type ViewOptions = { url?: string; allow?: (page: Page) => boolean }

type Concrete = (path: string) => string | null

function concreteFor(graph: Graph, url: string | undefined): Concrete {
  const pathname = currentPathname(url)
  const paths = graph.pages.map(p => p.path)
  const known = pathname ? paramsFromPath(paths, pathname) : {}
  const staticPaths = new Set(paths.filter(p => !isDynamic(p)))
  return path => (isDynamic(path) ? (pathname ? fillPattern(path, pathname, known, staticPaths) : null) : path)
}

function fillTo(element: GraphElement, concrete: Concrete): GraphElement {
  if (!element.to) return element
  const to = concrete(element.to)
  if (to !== null) return { ...element, to }
  const { to: _dropped, ...rest } = element
  return rest
}

function concretePage(page: Page, path: string, concrete: Concrete): Page {
  const { parent: rawParent, ...rest } = page
  const parent = rawParent ? concrete(rawParent) : null
  return {
    ...rest,
    path,
    ...(parent ? { parent } : {}),
    ...(page.elements ? { elements: page.elements.map(e => fillTo(e, concrete)) } : {}),
  }
}

export function buildView(graph: Graph, options: ViewOptions = {}): View {
  const concrete = concreteFor(graph, options.url)
  const patternOf = new Map<string, string>()
  const pages: Page[] = []
  for (const page of graph.pages) {
    if (page.hidden === true || (options.allow && !options.allow(page))) continue
    const path = concrete(page.path)
    if (path === null || patternOf.has(path)) continue
    patternOf.set(path, page.path)
    pages.push(concretePage(page, path, concrete))
  }
  const surfaces = graph.surfaces.map(s => ({ ...s, elements: s.elements.map(e => fillTo(e, concrete)) }))
  return { graph: { ...graph, pages, surfaces }, patternOf, opened: openedSurfaces(graph) }
}

export function pageContext(view: View, page: Page): PageContext {
  return { graph: view.graph, page, pattern: view.patternOf.get(page.path) ?? page.path, opened: view.opened }
}
```

- [ ] **Step 4: Implement `src/agent/summary.ts`.**

```ts
import { titleOf } from '../graph/lookup'
import type { GraphAction, GraphElement, Page, Param, Surface } from '../graph/schema'
import type { View } from './view'

const MAX_CONTROLS = 20
const MAX_LISTED_PAGES = 5

function controlText(element: GraphElement, pagePaths: Set<string>): string {
  const target = element.to && pagePaths.has(element.to) ? ` → ${element.to}` : ''
  const opens = element.opens ? `, opens ${element.opens}` : ''
  const description = element.description ? `: ${element.description}` : ''
  return `${element.id} "${element.label}" (${element.role ?? 'element'}${target}${opens})${description}`
}

function controlsLine(elements: GraphElement[], pagePaths: Set<string>): string[] {
  if (elements.length === 0) return []
  const shown = elements.slice(0, MAX_CONTROLS).map(e => controlText(e, pagePaths))
  const more = elements.length > MAX_CONTROLS ? [`+${elements.length - MAX_CONTROLS} more`] : []
  return [`      controls: ${[...shown, ...more].join('; ')}`]
}

function pageLines(page: Page, pagePaths: Set<string>): string[] {
  const text = [`"${titleOf(page)}"`, page.description].filter(Boolean).join(' ')
  const keywords = page.keywords?.length ? ` (also: ${page.keywords.join(', ')})` : ''
  const parent = page.parent ? ` [in: ${page.parent}]` : ''
  return [`  - ${page.path}: ${text}${keywords}${parent}`, ...controlsLine(page.elements ?? [], pagePaths)]
}

function where(surface: Surface, opened: Set<string>): string {
  if (surface.on) {
    return surface.on.length > MAX_LISTED_PAGES ? ` (on ${surface.on.length} pages)` : ` (on ${surface.on.join(', ')})`
  }
  return opened.has(surface.id) ? '' : ' (every page)'
}

function surfaceLines(surface: Surface, opened: Set<string>, pagePaths: Set<string>): string[] {
  const description = surface.description ? ` ${surface.description}` : ''
  return [`  ${surface.id}${where(surface, opened)}:${description}`, ...controlsLine(surface.elements, pagePaths)]
}

function paramText(name: string, param: Param, required: Set<string>): string {
  const type = param.enum ? param.enum.map(v => JSON.stringify(v)).join(' | ') : param.type ?? 'string'
  return `${name}${required.has(name) ? '' : '?'}: ${type}`
}

function actionLine(action: GraphAction): string {
  const required = new Set(action.required ?? [])
  const params = Object.entries(action.params ?? {}).map(([name, param]) => paramText(name, param, required))
  const signature = params.length ? `(${params.join(', ')})` : ''
  const keywords = action.keywords?.length ? ` (also: ${action.keywords.join(', ')})` : ''
  const ui = action.page ? ` [in the UI: ${action.page}]` : ''
  const confirm = action.confirm ? ' [asks first]' : ''
  return `  - ${action.name}${signature}: ${action.description}${keywords}${ui}${confirm}`
}

function appLine(view: View): string {
  const app = view.graph.app
  if (!app?.name) return ''
  return `App: ${app.name}${app.description ? `. ${app.description}` : ''}\n\n`
}

export function summarizeView(view: View, actions: GraphAction[]): string {
  const { pages, surfaces } = view.graph
  const pagePaths = new Set(pages.map(p => p.path))
  const opened = view.opened
  const pageText = pages.flatMap(p => pageLines(p, pagePaths)).join('\n') || '  (none)'
  const surfaceText = surfaces.filter(s => s.elements.length > 0).flatMap(s => surfaceLines(s, opened, pagePaths))
  const shared = surfaceText.length ? `Shared controls:\n${surfaceText.join('\n')}\n\n` : ''
  const actionText = actions.map(actionLine).join('\n') || '  (none)'
  return `${appLine(view)}Pages:\n${pageText}\n\n${shared}Actions:\n${actionText}`
}
```

- [ ] **Step 5: Implement `runnableActions` in `src/agent/actions.ts`.**

```ts
import type { Graph, GraphAction } from '../graph/schema'
import type { ActionManifest } from './types'

function fileOverrides(file: GraphAction | undefined): Partial<GraphAction> {
  if (!file) return {}
  const { description, keywords, confirm, page, element } = file
  return Object.fromEntries(Object.entries({ description, keywords, confirm, page, element }).filter(([, v]) => v !== undefined))
}

// A browser action takes its wording, confirm and UI location from the file action of the same name.
export function runnableActions(graph: Graph, manifest: ActionManifest[] = []): GraphAction[] {
  return manifest.map(m => {
    const file = graph.actions.find(a => a.name === m.name)
    const params = m.params ?? file?.params
    const required = m.required ?? file?.required
    return { ...m, ...(params ? { params } : {}), ...(required ? { required } : {}), ...fileOverrides(file) }
  })
}
```

Add `src/agent/actions.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { runnableActions } from './actions'
import { parseGraph } from '../graph/load'

describe('runnableActions', () => {
  const graph = parseGraph({ version: '2', pages: [], actions: [{ name: 'a', description: 'From file', confirm: true, page: '/x', params: { p: {} } }] })
  it('lists only registered actions, with file wording and UI location', () => {
    expect(runnableActions(graph, [{ name: 'a', description: 'From code' }, { name: 'b', description: 'B' }])).toEqual([
      { name: 'a', description: 'From file', confirm: true, page: '/x', params: { p: {} } },
      { name: 'b', description: 'B' },
    ])
  })
  it('returns nothing without a manifest', () => {
    expect(runnableActions(graph)).toEqual([])
  })
})
```

- [ ] **Step 6: Verify and commit.** Run `npx vitest run src/agent src/graph`, then the full checks; all PASS.

```bash
git add -A && git commit -m "feat(agent): per-request view and summary of graph v2"
```

---

### Task 3: Agent prompt, model call and decisions

**Files:**
- Create: `src/agent/prompt.ts`, `src/agent/decide.ts`, `src/agent/model.ts`, tests `src/agent/decide.test.ts`, `src/agent/model.test.ts`
- Create fixture: `conformance/agent-prompt.txt`
- Modify: `src/agent/types.ts`, `src/agent/conformance.test.ts`

- [ ] **Step 1: Complete `src/agent/types.ts`.**

```ts
import type { GraphAction } from '../graph/schema'
import type { NavigateStep } from '../types'

export type Turn = { role: 'user' | 'assistant'; text: string }
export type ActionManifest = Pick<GraphAction, 'name' | 'description' | 'params' | 'required' | 'confirm'>
export type NavigateReply = { type: 'navigate'; message: string; steps: NavigateStep[]; path: string; breadcrumb: string[] }
export type RunReply = { type: 'run'; action: string; args: Record<string, unknown> }
export type Choice = { label: string; reply: NavigateReply | RunReply }
export type Offered = { routePath?: string; actionName?: string }

export type AgentResponse =
  | NavigateReply
  | RunReply
  | { type: 'offer'; message: string; choices: Choice[] }
  | { type: 'answer'; message: string }
  | { type: 'unhandled'; query: string; message: string }
  | { type: 'error'; message: string }

export type AgentQuery = {
  query: string
  url: string
  sessionToken?: string
  role?: string
  history?: Turn[]
  actions?: ActionManifest[]
}
```

- [ ] **Step 2: Write `src/agent/prompt.ts`.** The text is pinned by conformance. Copy it exactly, including the trailing newline after `App map:`.

```ts
export const AGENT_PROMPT = `You are the assistant inside a web app. Users ask you to take them somewhere in the app or to get something done.
Decide what to do with the user's last message, using the app map below and the conversation so far.

Respond with a JSON object, exactly one of:
- {"type":"go","page":"<page path>"} to take the user to a page
- {"type":"go","page":"<page path>","element":"<control id>"} to take the user to a page and point at a control there: a tab, a button that opens a dialog, a field
- {"type":"do","action":"<action name>","args":{...}} to run an action from the Actions list
- {"type":"choose","message":"<short question>","choices":[...]} when the message could mean different things. choices holds 2 to 4 go or do objects, each with a "label" the user will see, like {"type":"do","action":"change_theme","args":{"theme":"dark"},"label":"Change to dark mode"}
- {"type":"say","message":"<one or two sentences>"} when the app has nothing that matches, or you need one more detail to run an action. Name the closest thing the app does have
- {"type":"off_topic"} when the message is not about using this app

Rules:
- Use only page paths, control ids and action names that appear in the map. Never invent them.
- A page name or a question ("billing", "where do I pay?") means go.
- Use do only when the user asks for the change itself and the action is listed. A bare setting name ("dark mode") is ambiguous: use choose with the action and the page where it lives in the UI.
- When the app has no match but has something close, use choose with that one choice and a message saying what is missing.
- Take args from the user's words. For a param with listed options, use one of them.
- Match on page titles, descriptions, keywords and control labels.

App map:
`

export function buildAgentPrompt(summary: string): string {
  return AGENT_PROMPT + summary
}
```

Create `conformance/agent-prompt.txt` by concatenating `AGENT_PROMPT` and the contents of `conformance/graph-summary.txt`. Generate it once with a throwaway script, read the result, and commit it:

```bash
npx tsx -e "import('./src/agent/prompt.ts').then(m => process.stdout.write(m.buildAgentPrompt(require('fs').readFileSync('conformance/graph-summary.txt','utf-8').trim()) + '\n'))" > conformance/agent-prompt.txt
```

(If `tsx` isn't installed, write the file by hand from the two texts.) Add to `src/agent/conformance.test.ts`:

```ts
import { buildAgentPrompt } from './prompt'

describe('prompt conformance', () => {
  it('matches agent-prompt.txt', () => {
    expect(buildAgentPrompt(readConformanceText('graph-summary.txt'))).toBe(readConformanceText('agent-prompt.txt'))
  })
})
```

- [ ] **Step 3: Failing tests for decisions.** `src/agent/decide.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { NOT_FOUND, parseDecision } from './decide'

describe('parseDecision', () => {
  it('reads go, with an optional element and label', () => {
    expect(parseDecision({ type: 'go', page: '/a' })).toEqual({ type: 'go', page: '/a' })
    expect(parseDecision({ type: 'go', page: '/a', element: 'tab', label: ' Open A ' })).toEqual({ type: 'go', page: '/a', element: 'tab', label: 'Open A' })
  })
  it('reads do with args defaulting to {}', () => {
    expect(parseDecision({ type: 'do', action: 'x' })).toEqual({ type: 'do', action: 'x', args: {} })
    expect(parseDecision({ type: 'do', action: 'x', args: [1] })).toEqual({ type: 'do', action: 'x', args: {} })
  })
  it('keeps up to 4 valid choices and drops the rest', () => {
    const choices = [{ type: 'go', page: '/a' }, { type: 'go' }, { type: 'nope' }, 'x', ...Array(5).fill({ type: 'do', action: 'y' })]
    const decision = parseDecision({ type: 'choose', message: 'Which?', choices })
    expect(decision).toMatchObject({ type: 'choose', message: 'Which?' })
    expect(decision.type === 'choose' && decision.choices.length).toBe(4)
  })
  it('defaults the choose message', () => {
    expect(parseDecision({ type: 'choose', choices: [] })).toEqual({ type: 'choose', message: 'Which one?', choices: [] })
  })
  it('reads say and off_topic', () => {
    expect(parseDecision({ type: 'say', message: 'Nope.' })).toEqual({ type: 'say', message: 'Nope.' })
    expect(parseDecision({ type: 'off_topic' })).toEqual({ type: 'off_topic' })
  })
  it('turns anything else into not found', () => {
    for (const raw of [null, 'x', {}, { type: 'navigate', routePath: '/a' }, { type: 'go' }, { type: 'say' }]) {
      expect(parseDecision(raw)).toEqual({ type: 'say', message: NOT_FOUND })
    }
  })
  it('truncates labels to 60 characters', () => {
    const decision = parseDecision({ type: 'go', page: '/a', label: 'x'.repeat(80) })
    expect(decision.type === 'go' && decision.label?.length).toBe(60)
  })
})
```

`src/agent/model.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest'
import { askAgent, MAX_TURNS } from './model'

function client(content: string | Error) {
  const create = vi.fn(async () => {
    if (content instanceof Error) throw content
    return { choices: [{ message: { content } }] }
  })
  return { create, client: { chat: { completions: { create } } } as never }
}

describe('askAgent', () => {
  it('sends the system prompt, the last turns and the message, and parses the decision', async () => {
    const { create, client: c } = client('{"type":"go","page":"/a"}')
    const history = Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `t${i}` }) as const)
    const decision = await askAgent(c, { model: 'm', system: 'SYS', history, message: 'hi' })
    expect(decision).toEqual({ type: 'go', page: '/a' })
    const messages = (create.mock.calls[0] as unknown as [{ messages: { role: string; content: string }[] }])[0].messages
    expect(messages[0]).toEqual({ role: 'system', content: 'SYS' })
    expect(messages).toHaveLength(1 + MAX_TURNS + 1)
    expect(messages.at(-1)).toEqual({ role: 'user', content: 'hi' })
  })
  it('returns failed with the error when the call throws', async () => {
    const { client: c } = client(new Error('400 bad'))
    expect(await askAgent(c, { model: 'm', system: 'S', history: [], message: 'x' })).toEqual({ type: 'failed', error: '400 bad' })
  })
})
```

Run `npx vitest run src/agent` and expect FAIL.

- [ ] **Step 4: Implement `src/agent/decide.ts`.**

```ts
export const NOT_FOUND = "I couldn't find that in this app."

const MAX_CHOICES = 4
const MAX_LABEL = 60

export type GoDecision = { type: 'go'; page: string; element?: string; label?: string }
export type DoDecision = { type: 'do'; action: string; args: Record<string, unknown>; label?: string }
export type Decision =
  | GoDecision
  | DoDecision
  | { type: 'choose'; message: string; choices: (GoDecision | DoDecision)[] }
  | { type: 'say'; message: string }
  | { type: 'off_topic' }
  | { type: 'failed'; error: string }

type Raw = Record<string, unknown>

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function labelOf(raw: Raw): { label?: string } {
  const label = text(raw.label)
  return label ? { label: label.slice(0, MAX_LABEL) } : {}
}

function goOf(raw: Raw): GoDecision | null {
  const page = text(raw.page)
  if (!page) return null
  const element = text(raw.element)
  return { type: 'go', page, ...(element ? { element } : {}), ...labelOf(raw) }
}

function doOf(raw: Raw): DoDecision | null {
  const action = text(raw.action)
  if (!action) return null
  const args = raw.args && typeof raw.args === 'object' && !Array.isArray(raw.args) ? (raw.args as Record<string, unknown>) : {}
  return { type: 'do', action, args, ...labelOf(raw) }
}

function choiceOf(raw: unknown): GoDecision | DoDecision | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Raw
  if (r.type === 'go') return goOf(r)
  return r.type === 'do' ? doOf(r) : null
}

export function parseDecision(raw: unknown): Decision {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Raw
  const notFound: Decision = { type: 'say', message: NOT_FOUND }
  switch (r.type) {
    case 'go': return goOf(r) ?? notFound
    case 'do': return doOf(r) ?? notFound
    case 'choose': {
      const choices = (Array.isArray(r.choices) ? r.choices : [])
        .map(choiceOf)
        .filter((c): c is GoDecision | DoDecision => c !== null)
        .slice(0, MAX_CHOICES)
      return { type: 'choose', message: text(r.message) ?? 'Which one?', choices }
    }
    case 'say': return text(r.message) ? { type: 'say', message: text(r.message)! } : notFound
    case 'off_topic': return { type: 'off_topic' }
    default: return notFound
  }
}
```

- [ ] **Step 5: Implement `src/agent/model.ts`.**

```ts
import { jsonRequest, parseModelJson, type ChatClient } from '../proxy/llm-client'
import { errorMessage } from '../errors'
import { parseDecision, type Decision } from './decide'
import type { Turn } from './types'

export const MAX_TURNS = 6

export type AgentRequest = { model: string; system: string; history: Turn[]; message: string }

export async function askAgent(client: ChatClient, request: AgentRequest): Promise<Decision> {
  try {
    const response = await client.chat.completions.create({
      model: request.model,
      ...jsonRequest(client),
      messages: [
        { role: 'system', content: request.system },
        ...request.history.slice(-MAX_TURNS).map(t => ({ role: t.role, content: t.text })),
        { role: 'user', content: request.message },
      ],
    })
    const content = response.choices[0]?.message.content
    if (!content) throw new Error('empty response from the model')
    return parseDecision(parseModelJson(content))
  } catch (err) {
    return { type: 'failed', error: errorMessage(err) }
  }
}
```

- [ ] **Step 6: Verify and commit.** Run the full checks; all PASS.

```bash
git add -A && git commit -m "feat(agent): prompt, model call with history, and decision parsing"
```

---

### Task 4: Navigation steps, reveal and breadcrumb

**Files:**
- Create: `src/agent/steps.ts`, test `src/agent/steps.test.ts`
- Create fixture: `conformance/steps-cases.json`
- Modify: `src/types.ts` (`NavigateStep.path`), `src/widget/flow-runner.ts` (use `step.path`, highlight-only `none`), `src/widget/flow-runner.test.ts`, `src/agent/conformance.test.ts`

- [ ] **Step 1: Add `path` to `NavigateStep`.** In `src/types.ts`:

```ts
export type NavigateStep = {
  selector: string
  description: string
  interactionType: 'click' | 'expand' | 'none'
  path?: string
}
```

- [ ] **Step 2: The fixture.** `conformance/steps-cases.json`. Each case builds the view for `url` and calls `navigateReply` for `page` (a path in the view) and the optional `element`. `expected` is the reply without `type`.

```json
[
  {
    "name": "opens the account menu, then clicks the billing item",
    "url": "https://app.com/projects",
    "page": "/settings/billing",
    "expected": {
      "message": "Taking you to Settings → Billing.",
      "breadcrumb": ["Settings", "Billing"],
      "path": "/settings/billing",
      "steps": [
        { "selector": "role=button[name=\"Account\"]", "description": "Account", "interactionType": "click" },
        { "selector": "role=menuitem[name=\"Billing\"]", "description": "Billing", "interactionType": "click", "path": "/settings/billing" }
      ]
    }
  },
  {
    "name": "reveals the control after arriving",
    "url": "https://app.com/projects",
    "page": "/settings/billing",
    "element": "change_plan",
    "expected": {
      "message": "Taking you to Settings → Billing.",
      "breadcrumb": ["Settings", "Billing"],
      "path": "/settings/billing",
      "steps": [
        { "selector": "role=button[name=\"Account\"]", "description": "Account", "interactionType": "click" },
        { "selector": "role=menuitem[name=\"Billing\"]", "description": "Billing", "interactionType": "click", "path": "/settings/billing" },
        { "selector": "[data-testid=\"change-plan\"]", "description": "Upgrade or downgrade the subscription plan", "interactionType": "click" }
      ]
    }
  },
  {
    "name": "follows the parent chain by links when no control leads there",
    "url": "https://app.com/projects",
    "page": "/settings/appearance",
    "expected": {
      "message": "Taking you to Settings → Appearance.",
      "breadcrumb": ["Settings", "Appearance"],
      "path": "/settings/appearance",
      "steps": [
        { "selector": "a[href=\"/settings\"]", "description": "Go to Settings", "interactionType": "click", "path": "/settings" },
        { "selector": "a[href=\"/settings/appearance\"]", "description": "Go to Appearance", "interactionType": "click", "path": "/settings/appearance" }
      ]
    }
  },
  {
    "name": "prefers a control on the current page, such as a tab",
    "url": "https://app.com/settings",
    "page": "/settings/billing",
    "expected": {
      "message": "Taking you to Settings → Billing.",
      "breadcrumb": ["Settings", "Billing"],
      "path": "/settings/billing",
      "steps": [
        { "selector": "role=tab[name=\"Billing\"]", "description": "Billing", "interactionType": "click", "path": "/settings/billing" }
      ]
    }
  },
  {
    "name": "uses a shared control for the parent, then a link",
    "url": "https://app.com/settings",
    "page": "/projects/new",
    "expected": {
      "message": "Taking you to Projects → New project.",
      "breadcrumb": ["Projects", "New project"],
      "path": "/projects/new",
      "steps": [
        { "selector": "role=link[name=\"Projects\"]", "description": "Projects", "interactionType": "click", "path": "/projects" },
        { "selector": "a[href=\"/projects/new\"]", "description": "Go to New project", "interactionType": "click", "path": "/projects/new" }
      ]
    }
  },
  {
    "name": "only highlights a control that changes data",
    "url": "https://app.com/settings/billing",
    "page": "/settings/billing",
    "element": "cancel_subscription",
    "expected": {
      "message": "Here it is: Cancel subscription.",
      "breadcrumb": ["Settings", "Billing"],
      "path": "/settings/billing",
      "steps": [
        { "selector": "role=button[name=\"Cancel subscription\"]", "description": "Cancel subscription", "interactionType": "none" }
      ]
    }
  },
  {
    "name": "says so when the user is already there",
    "url": "https://app.com/settings/billing",
    "page": "/settings/billing",
    "expected": { "message": "You're already on Billing.", "breadcrumb": ["Settings", "Billing"], "path": "/settings/billing", "steps": [] }
  },
  {
    "name": "reaches a record page through filled parents",
    "url": "https://app.com/projects/42/files/9",
    "page": "/projects/42/settings",
    "element": "rename",
    "expected": {
      "message": "Taking you to Projects → Project → Project settings.",
      "breadcrumb": ["Projects", "Project", "Project settings"],
      "path": "/projects/42/settings",
      "steps": [
        { "selector": "role=link[name=\"Projects\"]", "description": "Projects", "interactionType": "click", "path": "/projects" },
        { "selector": "a[href=\"/projects/42\"]", "description": "Go to Project", "interactionType": "click", "path": "/projects/42" },
        { "selector": "a[href=\"/projects/42/settings\"]", "description": "Go to Project settings", "interactionType": "click", "path": "/projects/42/settings" },
        { "selector": "role=button[name=\"Rename\"]", "description": "Rename this project", "interactionType": "none" }
      ]
    }
  }
]
```

- [ ] **Step 3: Failing tests.** Add to `src/agent/conformance.test.ts`:

```ts
import { navigateReply } from './steps'
import { currentPathname } from '../graph/paths'

type StepsCase = { name: string; url: string; page: string; element?: string; expected: Record<string, unknown> }

describe('steps conformance', () => {
  const graph = loadConformanceGraph()
  for (const c of readConformanceJson<StepsCase[]>('steps-cases.json')) {
    it(c.name, () => {
      const view = buildView(graph, { url: c.url })
      const page = view.graph.pages.find(p => p.path === c.page)!
      expect(navigateReply(view, { currentPath: currentPathname(c.url), page, elementId: c.element })).toEqual({ type: 'navigate', ...c.expected })
    })
  }
})
```

`src/agent/steps.test.ts`, for the depth limit and missing selectors:

```ts
import { describe, it, expect } from 'vitest'
import { breadcrumb, navigateReply } from './steps'
import { buildView } from './view'
import { parseGraph } from '../graph/load'

describe('steps', () => {
  it('stops the parent chain after 3 parents and the breadcrumb after 2', () => {
    const pages = ['/a', '/a/b', '/a/b/c', '/a/b/c/d', '/a/b/c/d/e'].map((path, i, all) => ({ path, ...(i ? { parent: all[i - 1] } : {}) }))
    const view = buildView(parseGraph({ version: '2', pages }), {})
    const target = view.graph.pages[4]
    expect(navigateReply(view, { currentPath: '/x', page: target }).steps.map(s => s.path)).toEqual(['/a/b', '/a/b/c', '/a/b/c/d', '/a/b/c/d/e'])
    expect(breadcrumb(view, target)).toEqual(['C', 'D', 'E'])
  })

  it('skips controls with no way to locate them', () => {
    const view = buildView(parseGraph({ version: '2', pages: [{ path: '/a', elements: [{ id: 'x', label: 'X', to: '/b' }] }, { path: '/b' }] }), {})
    expect(navigateReply(view, { currentPath: '/a', page: view.graph.pages[1] }).steps).toEqual([
      { selector: 'a[href="/b"]', description: 'Go to B', interactionType: 'click', path: '/b' },
    ])
  })

  it('ignores an element id that is not on the page', () => {
    const view = buildView(parseGraph({ version: '2', pages: [{ path: '/a' }] }), {})
    expect(navigateReply(view, { currentPath: '/x', page: view.graph.pages[0], elementId: 'nope' }).steps).toHaveLength(1)
  })
})
```

Run them and expect FAIL.

- [ ] **Step 4: Implement `src/agent/steps.ts`.**

```ts
import { findControlTo, findElement, isClickable, openerOf, selectorOf, titleOf, type Located, type PageContext } from '../graph/lookup'
import type { GraphElement, Page } from '../graph/schema'
import type { NavigateStep } from '../types'
import type { NavigateReply } from './types'
import { pageContext, type View } from './view'

const MAX_PARENTS = 3
const MAX_CRUMB_PARENTS = 2

export type StepTarget = { currentPath: string; page: Page; elementId?: string }

function linkStep(page: Page): NavigateStep {
  return { selector: `a[href="${page.path}"]`, description: `Go to ${titleOf(page)}`, interactionType: 'click', path: page.path }
}

function controlStep(element: GraphElement): NavigateStep[] {
  const selector = selectorOf(element)
  if (!selector) return []
  return [{
    selector,
    description: element.description ?? element.label,
    interactionType: isClickable(element) ? 'click' : 'none',
    ...(element.to ? { path: element.to } : {}),
  }]
}

function withOpener(context: PageContext, located: Located): NavigateStep[] {
  const opener = located.surface ? openerOf(context, located.surface.id) : null
  return [...(opener ? controlStep(opener) : []), ...controlStep(located.element)]
}

function stepsToPage(view: View, current: Page, target: Page): NavigateStep[] {
  const context = pageContext(view, current)
  const walk = (page: Page, depth: number): NavigateStep[] => {
    if (page.path === current.path) return []
    const direct = findControlTo(context, page.path)
    if (direct) return withOpener(context, direct)
    const parent = page.parent && depth < MAX_PARENTS ? view.graph.pages.find(p => p.path === page.parent) : undefined
    return [...(parent ? walk(parent, depth + 1) : []), linkStep(page)]
  }
  return walk(target, 0)
}

export function breadcrumb(view: View, page: Page): string[] {
  const crumbs = [titleOf(page)]
  let parentPath = page.parent
  while (parentPath && crumbs.length <= MAX_CRUMB_PARENTS) {
    const parent = view.graph.pages.find(p => p.path === parentPath)
    if (!parent) break
    crumbs.unshift(titleOf(parent))
    parentPath = parent.parent
  }
  return crumbs
}

function messageFor(onPage: boolean, crumbs: string[], located: Located | null): string {
  if (!onPage) return `Taking you to ${crumbs.join(' → ')}.`
  return located ? `Here it is: ${located.element.label}.` : `You're already on ${crumbs[crumbs.length - 1]}.`
}

export function navigateReply(view: View, target: StepTarget): NavigateReply {
  const current = view.graph.pages.find(p => p.path === target.currentPath) ?? { path: target.currentPath }
  const context = pageContext(view, target.page)
  const located = target.elementId ? findElement(context, target.elementId) : null
  const crumbs = breadcrumb(view, target.page)
  return {
    type: 'navigate',
    message: messageFor(current.path === target.page.path, crumbs, located),
    steps: [...stepsToPage(view, current, target.page), ...(located ? withOpener(context, located) : [])],
    path: target.page.path,
    breadcrumb: crumbs,
  }
}
```

- [ ] **Step 5: Teach the flow runner about `path` and `none`.** In `src/widget/flow-runner.ts`, change `runStep` so a step's own `path` wins over parsing the selector, and a `none` step highlights and completes without waiting:

```ts
  async function runStep(run: Run, step: NavigateStep): Promise<boolean> {
    const path = step.path ?? linkPathOf(step)
    if (path !== null && path === location.pathname) return true
    const element = await deps.waitForElement(step.selector)
    if (run.cancelled) return false
    if (element && step.interactionType === 'none') {
      highlighter.highlightStep(step)
      return true
    }
    if (element) {
      await interact(run, step, element)
      return true
    }
    if (path === null) {
      fail(run, step)
      return false
    }
    persist(run, run.index + 1)
    location.assign(path)
    return false
  }
```

Add tests to `src/widget/flow-runner.test.ts`, following the file's existing helpers:
- a step with `path: '/b'` whose element is missing calls `location.assign('/b')`;
- a step with `path` equal to `location.pathname` is skipped;
- a final `interactionType: 'none'` step calls `highlightStep` and the flow emits `flow_completed` without a click.

- [ ] **Step 6: Verify and commit.** Run the full checks; all PASS.

```bash
git add -A && git commit -m "feat(agent): navigation steps through shared controls, reveal and breadcrumb"
```

---

### Task 5: From decision to response

**Files:**
- Create: `src/agent/respond.ts`, test `src/agent/respond.test.ts`
- Create fixture: `conformance/respond-cases.json`
- Modify: `src/agent/conformance.test.ts`

- [ ] **Step 1: The fixture.** `conformance/respond-cases.json`. Each case parses `decision` (raw model output) with `parseDecision`, then calls `respond` with the view for `url`, the runnable actions from `manifest` (default `[]`), the graph's file actions, and `query`. `expected` is the whole `Responded`.

```json
[
  {
    "name": "go",
    "url": "https://app.com/projects", "query": "billing",
    "decision": { "type": "go", "page": "/settings/billing" },
    "expected": {
      "routePath": "/settings/billing",
      "response": {
        "type": "navigate", "message": "Taking you to Settings → Billing.", "path": "/settings/billing", "breadcrumb": ["Settings", "Billing"],
        "steps": [
          { "selector": "role=button[name=\"Account\"]", "description": "Account", "interactionType": "click" },
          { "selector": "role=menuitem[name=\"Billing\"]", "description": "Billing", "interactionType": "click", "path": "/settings/billing" }
        ]
      }
    }
  },
  {
    "name": "go with an element reveals it",
    "url": "https://app.com/projects", "query": "change my plan",
    "decision": { "type": "go", "page": "/settings/billing", "element": "change_plan" },
    "expected": {
      "routePath": "/settings/billing", "element": "change_plan",
      "response": {
        "type": "navigate", "message": "Taking you to Settings → Billing.", "path": "/settings/billing", "breadcrumb": ["Settings", "Billing"],
        "steps": [
          { "selector": "role=button[name=\"Account\"]", "description": "Account", "interactionType": "click" },
          { "selector": "role=menuitem[name=\"Billing\"]", "description": "Billing", "interactionType": "click", "path": "/settings/billing" },
          { "selector": "[data-testid=\"change-plan\"]", "description": "Upgrade or downgrade the subscription plan", "interactionType": "click" }
        ]
      }
    }
  },
  {
    "name": "go ignores an unknown element",
    "url": "https://app.com/settings", "query": "billing",
    "decision": { "type": "go", "page": "/settings/billing", "element": "nope" },
    "expected": {
      "routePath": "/settings/billing",
      "response": {
        "type": "navigate", "message": "Taking you to Settings → Billing.", "path": "/settings/billing", "breadcrumb": ["Settings", "Billing"],
        "steps": [{ "selector": "role=tab[name=\"Billing\"]", "description": "Billing", "interactionType": "click", "path": "/settings/billing" }]
      }
    }
  },
  {
    "name": "go to an unknown page",
    "url": "https://app.com/projects", "query": "admin",
    "decision": { "type": "go", "page": "/admin" },
    "expected": { "response": { "type": "answer", "message": "I couldn't find that in this app." } }
  },
  {
    "name": "go to a hidden page",
    "url": "https://app.com/projects", "query": "paywall",
    "decision": { "type": "go", "page": "/paywall" },
    "expected": { "response": { "type": "answer", "message": "I couldn't find that in this app." } }
  },
  {
    "name": "do runs a registered action with checked args",
    "url": "https://app.com/projects", "query": "switch to dark mode",
    "manifest": [{ "name": "change_theme", "description": "Switch theme", "params": { "theme": { "enum": ["light", "dark"] } }, "required": ["theme"] }],
    "decision": { "type": "do", "action": "change_theme", "args": { "theme": "Dark", "extra": 1 } },
    "expected": { "actionName": "change_theme", "response": { "type": "run", "action": "change_theme", "args": { "theme": "dark" } } }
  },
  {
    "name": "do asks for a missing required arg",
    "url": "https://app.com/projects", "query": "change theme",
    "manifest": [{ "name": "change_theme", "description": "Switch theme", "params": { "theme": { "enum": ["light", "dark"] } }, "required": ["theme"] }],
    "decision": { "type": "do", "action": "change_theme", "args": {} },
    "expected": { "response": { "type": "answer", "message": "What theme should I use?" } }
  },
  {
    "name": "do on an action with no implementation goes to where it lives",
    "url": "https://app.com/projects", "query": "switch to dark mode",
    "decision": { "type": "do", "action": "change_theme", "args": { "theme": "dark" } },
    "expected": {
      "routePath": "/settings/appearance", "element": "theme_toggle",
      "response": {
        "type": "navigate", "message": "Taking you to Settings → Appearance.", "path": "/settings/appearance", "breadcrumb": ["Settings", "Appearance"],
        "steps": [
          { "selector": "a[href=\"/settings\"]", "description": "Go to Settings", "interactionType": "click", "path": "/settings" },
          { "selector": "a[href=\"/settings/appearance\"]", "description": "Go to Appearance", "interactionType": "click", "path": "/settings/appearance" },
          { "selector": "[data-testid=\"theme-toggle\"]", "description": "Dark mode", "interactionType": "none" }
        ]
      }
    }
  },
  {
    "name": "do on a confirm action offers Yes",
    "url": "https://app.com/projects", "query": "delete my account",
    "manifest": [{ "name": "delete_account", "description": "Remove account" }],
    "decision": { "type": "do", "action": "delete_account" },
    "expected": {
      "offered": [{ "actionName": "delete_account" }],
      "response": { "type": "offer", "message": "Delete your account?", "choices": [{ "label": "Yes", "reply": { "type": "run", "action": "delete_account", "args": {} } }] }
    }
  },
  {
    "name": "do on an unknown action",
    "url": "https://app.com/projects", "query": "launch",
    "decision": { "type": "do", "action": "launch_rockets" },
    "expected": { "response": { "type": "answer", "message": "I couldn't find that in this app." } }
  },
  {
    "name": "choose between running and going",
    "url": "https://app.com/projects", "query": "dark mode",
    "manifest": [{ "name": "change_theme", "description": "Switch theme", "params": { "theme": { "enum": ["light", "dark"] } }, "required": ["theme"] }],
    "decision": {
      "type": "choose", "message": "What would you like to do?",
      "choices": [
        { "type": "do", "action": "change_theme", "args": { "theme": "dark" }, "label": "Change to dark mode" },
        { "type": "go", "page": "/settings/appearance", "label": "Open Appearance settings" }
      ]
    },
    "expected": {
      "offered": [{ "actionName": "change_theme" }, { "routePath": "/settings/appearance" }],
      "response": {
        "type": "offer", "message": "What would you like to do?",
        "choices": [
          { "label": "Change to dark mode", "reply": { "type": "run", "action": "change_theme", "args": { "theme": "dark" } } },
          {
            "label": "Open Appearance settings",
            "reply": {
              "type": "navigate", "message": "Taking you to Settings → Appearance.", "path": "/settings/appearance", "breadcrumb": ["Settings", "Appearance"],
              "steps": [
                { "selector": "a[href=\"/settings\"]", "description": "Go to Settings", "interactionType": "click", "path": "/settings" },
                { "selector": "a[href=\"/settings/appearance\"]", "description": "Go to Appearance", "interactionType": "click", "path": "/settings/appearance" }
              ]
            }
          }
        ]
      }
    }
  },
  {
    "name": "choose with only invalid choices",
    "url": "https://app.com/projects", "query": "x",
    "decision": { "type": "choose", "message": "Which?", "choices": [{ "type": "go", "page": "/nope", "label": "Nope" }] },
    "expected": { "response": { "type": "answer", "message": "I couldn't find that in this app." } }
  },
  {
    "name": "choose one closest match with a default label",
    "url": "https://app.com/projects", "query": "dark mode",
    "decision": { "type": "choose", "message": "This app has no dark mode toggle here. The closest is:", "choices": [{ "type": "go", "page": "/settings/appearance" }] },
    "expected": {
      "offered": [{ "routePath": "/settings/appearance" }],
      "response": {
        "type": "offer", "message": "This app has no dark mode toggle here. The closest is:",
        "choices": [{
          "label": "Open Appearance",
          "reply": {
            "type": "navigate", "message": "Taking you to Settings → Appearance.", "path": "/settings/appearance", "breadcrumb": ["Settings", "Appearance"],
            "steps": [
              { "selector": "a[href=\"/settings\"]", "description": "Go to Settings", "interactionType": "click", "path": "/settings" },
              { "selector": "a[href=\"/settings/appearance\"]", "description": "Go to Appearance", "interactionType": "click", "path": "/settings/appearance" }
            ]
          }
        }]
      }
    }
  },
  {
    "name": "say",
    "url": "https://app.com/projects", "query": "export to csv",
    "decision": { "type": "say", "message": "This app can't export to CSV." },
    "expected": { "response": { "type": "answer", "message": "This app can't export to CSV." } }
  },
  {
    "name": "off topic",
    "url": "https://app.com/projects", "query": "what's the weather?",
    "decision": { "type": "off_topic" },
    "expected": { "response": { "type": "unhandled", "query": "what's the weather?", "message": "I can help you find your way around this app and get things done in it." } }
  },
  {
    "name": "an unreadable decision",
    "url": "https://app.com/projects", "query": "x",
    "decision": { "type": "navigate", "routePath": "/settings" },
    "expected": { "response": { "type": "answer", "message": "I couldn't find that in this app." } }
  }
]
```

- [ ] **Step 2: Failing tests.** Add to `src/agent/conformance.test.ts`:

```ts
import { parseDecision } from './decide'
import { respond } from './respond'

type RespondCase = { name: string; url: string; query: string; manifest?: ActionManifest[]; decision: unknown; expected: Record<string, unknown> }

describe('respond conformance', () => {
  const graph = loadConformanceGraph()
  for (const c of readConformanceJson<RespondCase[]>('respond-cases.json')) {
    it(c.name, () => {
      const view = buildView(graph, { url: c.url })
      const context = { view, currentPath: currentPathname(c.url), query: c.query, actions: runnableActions(graph, c.manifest ?? []), fileActions: graph.actions }
      expect(respond(parseDecision(c.decision), context)).toEqual(c.expected)
    })
  }
})
```

`src/agent/respond.test.ts`, for args coercion and model failure:

```ts
import { describe, it, expect } from 'vitest'
import { checkArgs, respond, MODEL_FAILED } from './respond'
import { buildView } from './view'
import { parseGraph } from '../graph/load'

describe('checkArgs', () => {
  const action = { name: 'a', description: 'A', params: { n: { type: 'number' as const }, b: { type: 'boolean' as const }, s: {}, e: { enum: [1, 2] } }, required: ['n'] }
  it('coerces numbers and booleans, matches enums, drops unknown and object values', () => {
    expect(checkArgs(action, { n: '3', b: 'true', s: 5, e: '2', x: 1 })).toEqual({ args: { n: 3, b: true, s: '5', e: 2 } })
    expect(checkArgs(action, { n: 1, s: { a: 1 } })).toEqual({ args: { n: 1 } })
  })
  it('reports the first missing required param', () => {
    expect(checkArgs(action, { n: 'abc' })).toEqual({ missing: 'n' })
  })
})

describe('respond', () => {
  it('turns a failed model call into an error with the cause', () => {
    const view = buildView(parseGraph({ version: '2', pages: [] }), {})
    expect(respond({ type: 'failed', error: '400 bad' }, { view, currentPath: '/', query: 'x', actions: [], fileActions: [] }))
      .toEqual({ response: { type: 'error', message: MODEL_FAILED }, error: '400 bad' })
  })
})
```

Run them and expect FAIL.

- [ ] **Step 3: Implement `src/agent/respond.ts`.**

```ts
import { findElement, titleOf } from '../graph/lookup'
import type { GraphAction, Page, Param } from '../graph/schema'
import { NOT_FOUND, type Decision, type DoDecision, type GoDecision } from './decide'
import { navigateReply } from './steps'
import type { AgentResponse, NavigateReply, Offered, RunReply } from './types'
import { pageContext, type View } from './view'

export const OFF_TOPIC = 'I can help you find your way around this app and get things done in it.'
export const MODEL_FAILED = "I couldn't reach the model. Please try again in a moment."

export type RespondContext = { view: View; currentPath: string; query: string; actions: GraphAction[]; fileActions: GraphAction[] }
export type Responded = { response: AgentResponse; routePath?: string; actionName?: string; element?: string; offered?: Offered[]; error?: string }

type Resolved = { reply: NavigateReply | RunReply; label: string; routePath?: string; actionName?: string; element?: string }
type Outcome = Resolved | { message: string } | null

function coerce(param: Param, value: unknown): unknown {
  if (value === undefined || value === null || value === '' || typeof value === 'object') return undefined
  if (param.enum) return param.enum.find(option => String(option).toLowerCase() === String(value).toLowerCase())
  if (param.type === 'number') {
    const n = Number(value)
    return Number.isFinite(n) ? n : undefined
  }
  if (param.type === 'boolean') return value === true || value === 'true' ? true : value === false || value === 'false' ? false : undefined
  return String(value)
}

export function checkArgs(action: GraphAction, raw: Record<string, unknown>): { args: Record<string, unknown> } | { missing: string } {
  const args: Record<string, unknown> = {}
  for (const [name, param] of Object.entries(action.params ?? {})) {
    const value = coerce(param, raw[name])
    if (value !== undefined) args[name] = value
  }
  const missing = (action.required ?? []).find(name => args[name] === undefined)
  return missing ? { missing } : { args }
}

function answer(message: string): Responded {
  return { response: { type: 'answer', message } }
}

function goTo(context: RespondContext, page: Page, elementId?: string): Resolved {
  const element = elementId && findElement(pageContext(context.view, page), elementId) ? elementId : undefined
  return {
    reply: navigateReply(context.view, { currentPath: context.currentPath, page, elementId: element }),
    label: `Open ${titleOf(page)}`,
    routePath: context.view.patternOf.get(page.path) ?? page.path,
    ...(element ? { element } : {}),
  }
}

function withLabel(resolved: Resolved, label: string | undefined): Resolved {
  return label ? { ...resolved, label } : resolved
}

function resolveGo(decision: GoDecision, context: RespondContext): Outcome {
  const page = context.view.graph.pages.find(p => p.path === decision.page)
  return page ? withLabel(goTo(context, page, decision.element), decision.label) : null
}

function pageByPattern(context: RespondContext, pattern: string): Page | undefined {
  return context.view.graph.pages.find(p => (context.view.patternOf.get(p.path) ?? p.path) === pattern)
}

function resolveDo(decision: DoDecision, context: RespondContext): Outcome {
  const action = context.actions.find(a => a.name === decision.action)
  if (!action) {
    const file = context.fileActions.find(a => a.name === decision.action)
    const page = file?.page ? pageByPattern(context, file.page) : undefined
    return page ? withLabel(goTo(context, page, file!.element), decision.label) : null
  }
  const checked = checkArgs(action, decision.args)
  if ('missing' in checked) return { message: `What ${checked.missing} should I use?` }
  return { reply: { type: 'run', action: action.name, args: checked.args }, label: decision.label ?? action.description, actionName: action.name }
}

function resolve(decision: GoDecision | DoDecision, context: RespondContext): Outcome {
  return decision.type === 'go' ? resolveGo(decision, context) : resolveDo(decision, context)
}

function metaOf(resolved: Resolved): Omit<Responded, 'response'> {
  const { routePath, actionName, element } = resolved
  return Object.fromEntries(Object.entries({ routePath, actionName, element }).filter(([, v]) => v !== undefined))
}

function offeredOf(resolved: Resolved): Offered {
  return { ...(resolved.routePath ? { routePath: resolved.routePath } : {}), ...(resolved.actionName ? { actionName: resolved.actionName } : {}) }
}

function confirmOffer(action: GraphAction, run: RunReply): Responded {
  const args = Object.entries(run.args).map(([k, v]) => `${k}: ${String(v)}`).join(', ')
  return {
    response: { type: 'offer', message: `${action.description}${args ? ` (${args})` : ''}?`, choices: [{ label: 'Yes', reply: run }] },
    offered: [{ actionName: action.name }],
  }
}

function single(decision: GoDecision | DoDecision, context: RespondContext): Responded {
  const outcome = resolve(decision, context)
  if (!outcome) return answer(NOT_FOUND)
  if ('message' in outcome) return answer(outcome.message)
  const action = outcome.reply.type === 'run' ? context.actions.find(a => a.name === outcome.actionName) : undefined
  if (action?.confirm && outcome.reply.type === 'run') return confirmOffer(action, outcome.reply)
  return { response: outcome.reply, ...metaOf(outcome) }
}

function choose(decision: Extract<Decision, { type: 'choose' }>, context: RespondContext): Responded {
  const resolved = decision.choices.map(c => resolve(c, context)).filter((o): o is Resolved => o !== null && 'reply' in o)
  if (resolved.length === 0) return answer(NOT_FOUND)
  return {
    response: { type: 'offer', message: decision.message, choices: resolved.map(r => ({ label: r.label, reply: r.reply })) },
    offered: resolved.map(offeredOf),
  }
}

export function respond(decision: Decision, context: RespondContext): Responded {
  switch (decision.type) {
    case 'go':
    case 'do': return single(decision, context)
    case 'choose': return choose(decision, context)
    case 'say': return answer(decision.message)
    case 'off_topic': return { response: { type: 'unhandled', query: context.query, message: OFF_TOPIC } }
    case 'failed': return { response: { type: 'error', message: MODEL_FAILED }, error: decision.error }
  }
}
```

- [ ] **Step 4: Verify and commit.** Run the full checks; all PASS.

```bash
git add -A && git commit -m "feat(agent): turn decisions into navigate, run, offer and answer responses"
```

---

### Task 6: Switch the endpoint, `dev`, `eval` and `report` to the agent

**Files:**
- Create: `src/agent/answer.ts`, test `src/agent/answer.test.ts`
- Modify: `src/types.ts`, `src/proxy/index.ts`, `src/proxy/index.test.ts`, `src/proxy/analytics.ts`, `src/proxy.ts`, `src/cli/command.ts`, `src/cli/dev/server.ts`, `src/cli/dev/dev.test.ts`, `src/cli/eval/scoring.ts`, `src/cli/eval/scoring.test.ts`, `src/cli/eval/output.ts`, `src/cli/report/data.ts`, `src/cli/report/data.test.ts`, `src/cli/report/command.ts`, `src/widget/spotter.ts` (compile only), `src/widget/client.ts`
- Delete: `src/proxy/answer.ts`, `src/proxy/view.ts`, `src/proxy/view.test.ts`, `src/proxy/site-map.ts`, `src/proxy/site-map.test.ts`, `src/proxy/navigate-steps.ts`, `src/proxy/navigate-steps.test.ts`, `src/proxy/routing-prompt.conformance.test.ts`. Also delete `routeQuery`, `buildRoutingPrompt`, `ROUTING_PROMPT_HEADER` and `RouteResult` from `src/proxy/llm-client.ts`, plus their tests in `src/proxy/llm-client.test.ts`. Keep `createLLMClient`, `jsonRequest`, `parseModelJson`, `askForJson`, `DEFAULT_MODEL` and `ChatClient`.

- [ ] **Step 1: Write `src/agent/answer.ts`.**

```ts
import { DEFAULT_MODEL, type ChatClient } from '../proxy/llm-client'
import { currentPathname } from '../graph/paths'
import { GraphActionSchema, type Graph, type Page } from '../graph/schema'
import { runnableActions } from './actions'
import { askAgent, MAX_TURNS } from './model'
import { buildAgentPrompt } from './prompt'
import { respond, type Responded } from './respond'
import { summarizeView } from './summary'
import type { ActionManifest, Turn } from './types'
import { buildView } from './view'

const MAX_TURN_CHARS = 2000
const ManifestSchema = GraphActionSchema.pick({ name: true, description: true, params: true, required: true, confirm: true })

export type AgentInput = {
  query: string
  url?: string
  history?: Turn[]
  actions?: ActionManifest[]
  allow?: (page: Page) => boolean
  model?: string
}
export type AgentAnswer = Responded & { path?: string; latencyMs: number }

function isTurn(value: unknown): value is Turn {
  const t = value as Partial<Turn> | null
  return !!t && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string'
}

export function parseHistory(raw: unknown): Turn[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(isTurn).map(t => ({ role: t.role, text: t.text.slice(0, MAX_TURN_CHARS) })).slice(-MAX_TURNS)
}

export function parseManifest(raw: unknown): ActionManifest[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap(item => {
    const parsed = ManifestSchema.safeParse(item)
    return parsed.success ? [parsed.data] : []
  })
}

export async function answerMessage(client: ChatClient, graph: Graph, input: AgentInput): Promise<AgentAnswer> {
  const started = Date.now()
  const view = buildView(graph, { url: input.url, allow: input.allow })
  const actions = runnableActions(graph, input.actions)
  const decision = await askAgent(client, {
    model: input.model ?? DEFAULT_MODEL,
    system: buildAgentPrompt(summarizeView(view, actions)),
    history: input.history ?? [],
    message: input.query,
  })
  const result = respond(decision, { view, currentPath: currentPathname(input.url), query: input.query, actions, fileActions: graph.actions })
  return { ...result, ...(result.response.type === 'navigate' ? { path: result.response.path } : {}), latencyMs: Date.now() - started }
}
```

Test `src/agent/answer.test.ts` with a fake client (same pattern as `model.test.ts`):
- `answerMessage` with model output `{"type":"go","page":"/settings/billing"}` on the conformance graph, with `url: 'https://app.com/projects'`, returns a `navigate` response, `path: '/settings/billing'`, `routePath: '/settings/billing'` and a numeric `latencyMs`.
- the system message contains `change_theme(` when `actions` includes the conformance manifest, and doesn't without it.
- `allow` that rejects `/settings/billing` makes the same model output return `answer` with `NOT_FOUND`.
- `parseHistory` drops bad turns, truncates text to 2000 characters and keeps the last 6.
- `parseManifest` drops items without `name` or `description` and strips `execute`.

- [ ] **Step 2: Switch the wire types.** In `src/types.ts`, replace `SpotterQuery` and `SpotterResponse` with:

```ts
export type { Graph, Page, GraphElement, Surface, GraphAction, Param } from './graph/schema'
export type { Turn, ActionManifest, NavigateReply, RunReply, Choice, Offered } from './agent/types'
import type { AgentQuery, AgentResponse } from './agent/types'
export type SpotterQuery = AgentQuery
export type SpotterResponse = AgentResponse
```

Keep `export * from './graph/v1'` until Task 9.

- [ ] **Step 3: Rewrite the endpoint.** `src/proxy/index.ts`:

```ts
import { createLLMClient, type LLMConfig } from './llm-client'
import { emitEvent, noopAnalytics, type AnalyticsHandler } from './analytics'
import { recordLLM, type SpotterDebug } from './debug'
import { answerMessage, parseHistory, parseManifest } from '../agent/answer'
import { loadGraph, parseGraph } from '../graph/load'
import { errorMessage } from '../errors'
import type { Graph, Page } from '../graph/schema'

export type RequestLike = { body: unknown }
type ResponseLike = { json: (data: unknown) => void; status: (code: number) => ResponseLike }

export type RouteFilter<Req extends RequestLike = RequestLike> = (page: Page, req: Req) => boolean | Promise<boolean>

export interface SpotterProxyOptions<Req extends RequestLike = RequestLike> {
  config: string | Graph | Record<string, unknown>
  llm: LLMConfig
  onAnalytics?: AnalyticsHandler
  routeFilter?: RouteFilter<Req>
  onDebug?: (debug: SpotterDebug) => void
}

type Body = { query?: unknown; url?: unknown; role?: unknown; history?: unknown; actions?: unknown }

function now(): string {
  return new Date().toISOString()
}

async function allowedPages<Req extends RequestLike>(graph: Graph, filter: RouteFilter<Req> | undefined, req: Req): Promise<((page: Page) => boolean) | undefined> {
  if (!filter) return undefined
  const verdicts = await Promise.all(graph.pages.map(page => filter(page, req)))
  const allowed = new Set(graph.pages.filter((_, i) => verdicts[i] === true).map(p => p.path))
  return page => allowed.has(page.path)
}

export function createSpotterProxy<Req extends RequestLike = RequestLike>(options: SpotterProxyOptions<Req>): (req: Req, res: ResponseLike) => Promise<void> {
  const llmClient = createLLMClient(options.llm)
  const analytics = options.onAnalytics ?? noopAnalytics
  const resolveGraph = (): Promise<Graph> =>
    typeof options.config === 'string' ? loadGraph(options.config) : Promise.resolve(parseGraph(options.config))

  return async (req: Req, res: ResponseLike) => {
    const body = (req.body ?? {}) as Body
    const query = String(body.query ?? '')
    const url = String(body.url ?? '')
    const base = { type: 'query' as const, query, url, ...(typeof body.role === 'string' ? { role: body.role } : {}) }
    try {
      const graph = await resolveGraph()
      const allow = await allowedPages(graph, options.routeFilter, req)
      const recorder = options.onDebug ? recordLLM(llmClient) : undefined
      const answer = await answerMessage(recorder?.client ?? llmClient, graph, {
        query, url, history: parseHistory(body.history), actions: parseManifest(body.actions), allow, model: options.llm.model,
      })
      const { response, latencyMs, routePath, actionName, element, offered, error } = answer
      await emitEvent(analytics, { ...base, responseType: response.type, ts: now(), latencyMs, routePath, actionName, element, offered, error })
      if (recorder) options.onDebug?.(recorder.snapshot())
      res.json(response)
    } catch (err) {
      const message = errorMessage(err)
      await emitEvent(analytics, { ...base, responseType: 'error', ts: now(), error: message })
      res.json({ type: 'error', message })
    }
  }
}
```

`src/proxy/analytics.ts`: change `responseType` to `'navigate' | 'run' | 'offer' | 'answer' | 'unhandled' | 'error'`. Add `element?: string` ("control a navigate reveals") and `offered?: { routePath?: string; actionName?: string }[]` ("choices of an offer").

`src/proxy.ts` public exports:

```ts
export { createSpotterProxy } from './proxy/index'
export type { SpotterProxyOptions, RouteFilter, RequestLike } from './proxy/index'
export { createNdjsonLogger } from './proxy/analytics'
export type { LLMConfig } from './proxy/llm-client'
export type { AnalyticsHandler, SpotterEvent } from './proxy/analytics'
export { parseGraph, loadGraph } from './graph/load'
export type { Graph, Page, GraphElement, Surface, GraphAction, SpotterQuery, SpotterResponse } from './types'
```

Rewrite `src/proxy/index.test.ts` around the new behavior, mocking `askAgent` via `vi.mock('../agent/model')`:
- a `go` decision → `res.json` gets `navigate`, and the event has `responseType: 'navigate'` and `routePath`;
- a `do` with the manifest in `req.body.actions` → `run`, and the event has `actionName`;
- a `choose` → `offer`, and the event has `offered`;
- `routeFilter` receives each page (with `path`) and the request, and a rejected page can't be reached;
- a v1 config object is accepted (upgraded);
- `failed` → response `{ type: 'error', message: MODEL_FAILED }` and the event `error` is the cause;
- a broken config path → `{ type: 'error' }`.

- [ ] **Step 4: CLI callers.**
- `src/cli/command.ts`: `requireConfig` returns `Promise<Graph>` via `loadGraph`.
- `src/cli/dev/server.ts`: the banner counts `graph.pages.filter(p => p.hidden !== true).length`. Replace `logQuery` with:

```ts
function outcome(event: SpotterEvent): string {
  if (event.responseType === 'navigate') return ` ${event.routePath ?? ''}${event.element ? ` · ${event.element}` : ''}`
  if (event.responseType === 'run') return ` ${event.actionName ?? ''}`
  if (event.responseType === 'offer') return ` ${(event.offered ?? []).map(o => o.routePath ?? o.actionName).join(' | ')}`
  return ''
}

function logQuery(event: SpotterEvent): void {
  console.log(`  "${event.query}" → ${event.responseType}${outcome(event)}${event.error ? ` (LLM error: ${event.error})` : ''}`)
}
```

- `src/cli/eval/scoring.ts`:
  - `Got` becomes `{ type: SpotterResponse['type']; path?: string; routePath?: string; actionName?: string; element?: string; offered?: Offered[]; error?: string }`.
  - `ask` calls `answerMessage(options.client, graph, { query: question.query, url: question.url, model: options.model })`.
  - Matching changes as follows:

```ts
function hitPath(expect: string): (p: string | undefined) => boolean {
  return p => p !== undefined && normalize(p) === normalize(expect)
}

function reachedExpectedPage(got: Got, expect: string): boolean {
  if (isDecline(expect)) return got.type === 'unhandled' || got.type === 'answer'
  const hit = hitPath(expect)
  return (got.type === 'navigate' && (hit(got.path) || hit(got.routePath))) || (got.offered ?? []).some(o => hit(o.routePath))
}

function pickedExpectedAction(got: Got, action: string): boolean {
  const offered = (got.offered ?? []).map(o => o.actionName)
  if (isDecline(action)) return !got.actionName && !got.element && offered.every(a => !a)
  return got.actionName === action || got.element === action || offered.includes(action)
}
```

  - Add `viaOffer: number` to `EvalSummary`: scored rows whose page or action was hit only through `offered`. Print it in `src/cli/eval/output.ts` as `Offered as a choice: <n>` under the accuracy lines. Update `scoring.test.ts` for the new decline rule, offered hits and element matches.
- `src/cli/report/data.ts`:
  - `buildReport(events, skippedLines, graph?: Graph)`, where unreached is `graph?.pages.filter(p => p.hidden !== true && !reached.has(p.path)).map(p => p.path)`.
  - Count `run` and `offer` events with the existing per-type counts. Count `run` as reaching its action.
  - Update `data.test.ts` and `report/command.ts`, which load the graph with `loadGraph`.
- `src/cli/dev/dev.test.ts`: the fake config stays v1 (it is upgraded). Update the fake LLM server to answer `{"type":"go","page":"/billing"}` and assert the new `navigate` response shape (`message`, `steps`, `path`, `breadcrumb`).
- `src/widget/client.ts` and `src/widget/spotter.ts`: compile against the new `SpotterResponse` with the smallest change. `answer` shows `response.message`. `unhandled` shows `response.message` when there is no `onUnhandled`. `run` and `offer` show `response.type === 'offer' ? response.message : 'Done.'` for now (Task 7 replaces this). Fix `src/widget/client.test.ts` and `src/widget/spotter.test.ts` for the new shape (`navigate` responses now need `message`, `path` and `breadcrumb`).

- [ ] **Step 5: Delete the old pipeline.** Delete the files listed above. Run `grep -rn "proxy/view\|site-map\|navigate-steps\|routeQuery\|buildRoutingPrompt\|answerQuery" src` and expect no hits. Move the `currentPathname` imports in `src/cli/eval/output.ts`, `src/cli/report/data.ts` and `src/cli/eval/scoring.ts` to `../../graph/paths`.

- [ ] **Step 6: Verify and commit.** Run `npm run typecheck && npm run lint && npm test && npm run build`; all PASS. Python still passes: its fixtures are untouched.

```bash
git add -A && git commit -m "feat: endpoint, dev, eval and report answer through the chat agent on graph v2"
```

---

### Task 7: Widget chat: conversation, offers, browser actions

**Files:**
- Create: `src/widget/conversation.ts`, `src/widget/actions.ts`, tests `src/widget/conversation.test.ts`, `src/widget/actions.test.ts`
- Modify: `src/widget/ui.ts`, `src/widget/ui.test.ts`, `src/widget/spotter.ts`, `src/widget/spotter.test.ts`, `src/widget/index.ts`, `src/styles.css`

- [ ] **Step 1: Failing tests.** `src/widget/conversation.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { createConversation, matchReply } from './conversation'
import type { Choice } from '../agent/types'

const run = (action: string): Choice => ({ label: action, reply: { type: 'run', action, args: {} } })

describe('matchReply', () => {
  const two = [run('Change to dark mode'), run('Open Appearance')]
  it('picks by number and by exact label, ignoring case and trailing punctuation', () => {
    expect(matchReply('2', two)).toEqual({ kind: 'choice', choice: two[1] })
    expect(matchReply(' change to DARK mode! ', two)).toEqual({ kind: 'choice', choice: two[0] })
  })
  it('takes yes words only when one choice is offered', () => {
    expect(matchReply('yes', [two[0]])).toEqual({ kind: 'choice', choice: two[0] })
    expect(matchReply('go ahead', [two[0]])).toEqual({ kind: 'choice', choice: two[0] })
    expect(matchReply('yes', two)).toEqual({ kind: 'none' })
  })
  it('cancels on no words', () => {
    expect(matchReply('never mind', two)).toEqual({ kind: 'cancel' })
  })
  it('passes anything else to the model, and handles no offer', () => {
    expect(matchReply('3', two)).toEqual({ kind: 'none' })
    expect(matchReply('dark mode please', two)).toEqual({ kind: 'none' })
    expect(matchReply('1', [])).toEqual({ kind: 'none' })
  })
})

describe('createConversation', () => {
  it('keeps the last 6 turns and the pending offer', () => {
    const c = createConversation()
    for (let i = 0; i < 8; i++) c.record({ role: 'user', text: `t${i}` })
    expect(c.history().map(t => t.text)).toEqual(['t2', 't3', 't4', 't5', 't6', 't7'])
    c.setOffer([run('a')])
    expect(c.offer()).toHaveLength(1)
    c.clearOffer()
    expect(c.offer()).toEqual([])
  })
})
```

`src/widget/actions.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { createActionRegistry } from './actions'

describe('action registry', () => {
  it('builds a manifest without execute', () => {
    const r = createActionRegistry()
    r.register({ name: 'a', description: 'A', params: { x: {} }, execute: () => {} })
    expect(r.manifest()).toEqual([{ name: 'a', description: 'A', params: { x: {} } }])
  })
  it('replies with the returned string, else Done., and reports failures', async () => {
    const r = createActionRegistry()
    r.register({ name: 'msg', description: 'M', execute: async () => 'Switched.' })
    r.register({ name: 'plain', description: 'P', execute: () => 42 })
    r.register({ name: 'boom', description: 'B', execute: () => { throw new Error('nope') } })
    expect(await r.run('msg', {})).toBe('Switched.')
    expect(await r.run('plain', {})).toBe('Done.')
    expect(await r.run('boom', {})).toBe("That didn't work: nope")
    expect(await r.run('missing', {})).toBe("That action isn't available on this page.")
  })
  it('rejects an action without name, description or execute', () => {
    const r = createActionRegistry()
    expect(() => r.register({ name: '', description: 'x', execute: () => {} })).toThrow(TypeError)
    expect(() => r.register({ name: 'x', description: 'x' } as never)).toThrow(TypeError)
  })
})
```

Run them and expect FAIL.

- [ ] **Step 2: Implement `src/widget/conversation.ts`.**

```ts
import type { Choice, Turn } from '../agent/types'

const MAX_TURNS = 6
const YES = new Set(['yes', 'y', 'yeah', 'yep', 'sure', 'ok', 'okay', 'confirm', 'do it', 'go ahead'])
const NO = new Set(['no', 'n', 'nope', 'cancel', 'stop', 'never mind', 'nevermind'])

export type ReplyMatch = { kind: 'choice'; choice: Choice } | { kind: 'cancel' } | { kind: 'none' }

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/[.!?]+$/, '').replace(/\s+/g, ' ')
}

export function matchReply(text: string, choices: Choice[]): ReplyMatch {
  if (choices.length === 0) return { kind: 'none' }
  const said = normalize(text)
  const index = /^\d+$/.test(said) ? Number(said) - 1 : -1
  if (index >= 0 && index < choices.length) return { kind: 'choice', choice: choices[index] }
  const byLabel = choices.find(c => normalize(c.label) === said)
  if (byLabel) return { kind: 'choice', choice: byLabel }
  if (choices.length === 1 && YES.has(said)) return { kind: 'choice', choice: choices[0] }
  return NO.has(said) ? { kind: 'cancel' } : { kind: 'none' }
}

export function createConversation() {
  let turns: Turn[] = []
  let pending: Choice[] = []
  return {
    history: (): Turn[] => [...turns],
    record(turn: Turn): void { turns = [...turns, turn].slice(-MAX_TURNS) },
    offer: (): Choice[] => pending,
    setOffer(choices: Choice[]): void { pending = choices },
    clearOffer(): void { pending = [] },
  }
}

export type Conversation = ReturnType<typeof createConversation>
```

- [ ] **Step 3: Implement `src/widget/actions.ts`.**

```ts
import type { ActionManifest } from '../agent/types'
import { errorMessage } from '../errors'

export type BrowserAction = ActionManifest & { execute: (args: Record<string, unknown>) => unknown }

export function createActionRegistry() {
  const actions = new Map<string, BrowserAction>()
  return {
    register(action: BrowserAction): void {
      if (!action?.name || !action.description || typeof action.execute !== 'function') {
        throw new TypeError('Spotter.action needs a name, a description and an execute function')
      }
      actions.set(action.name, action)
    },
    manifest(): ActionManifest[] {
      return [...actions.values()].map(({ execute: _execute, ...manifest }) => manifest)
    },
    async run(name: string, args: Record<string, unknown>): Promise<string> {
      const action = actions.get(name)
      if (!action) return "That action isn't available on this page."
      try {
        const result = await action.execute(args)
        return typeof result === 'string' && result.trim() ? result : 'Done.'
      } catch (err) {
        return `That didn't work: ${errorMessage(err)}`
      }
    },
  }
}

export type ActionRegistry = ReturnType<typeof createActionRegistry>
```

- [ ] **Step 4: The chat UI.** In `src/widget/ui.ts`:
  - Remove `showSteps`.
  - Add `showUser(text)`, which appends a bubble with `data-spotter-bubble="user"`.
  - Make `showMessage(text)` append `data-spotter-bubble="assistant"`.
  - Add `showChoices(choices: { label: string }[], onPick: (index: number) => void)`. It appends an assistant bubble with an `<ol data-spotter-choices>` of `<button type="button" data-spotter-choice>` elements whose text is the label. A click calls `onPick(i)` once and disables every button in that list.
  - Keep `createElement`/`textContent` only.

  Update `ui.test.ts`: user vs assistant bubbles; choices render in order; a click calls `onPick` with the index and disables the buttons; a second click does nothing.

  In `src/styles.css`, add rules (match the existing palette):
  - `[data-spotter-bubble="user"]`: right-aligned, accent background, white text.
  - `[data-spotter-choices]`: list reset, 6px gap.
  - `[data-spotter-choice]`: full-width left-aligned button, 1px border, 6px radius, hover background.
  - `[data-spotter-choice]:disabled`: opacity 0.5.

- [ ] **Step 5: Wire it in `src/widget/spotter.ts`.**
  - `SpotterInitOptions.mode` now defaults to `'auto'`.
  - The registry is created once in `createSpotter` (outside `init`), so `Spotter.action(...)` works before and after `init`.
  - The returned object gains `action(action: BrowserAction): void { registry.register(action) }`.
  - Replace `handleSubmit` with:

```ts
type Reply = NavigateReply | RunReply

function createChat(instance: Instance, options: SpotterInitOptions, registry: ActionRegistry) {
  const { ui, runner } = instance
  const conversation = createConversation()

  function say(text: string): void {
    ui.showMessage(text)
    conversation.record({ role: 'assistant', text })
  }

  async function perform(reply: Reply): Promise<void> {
    if (reply.type === 'navigate') {
      say(reply.message)
      void runner.start(reply.steps)
      return
    }
    say(await registry.run(reply.action, reply.args))
  }

  function userSaid(text: string): void {
    conversation.record({ role: 'user', text })
    conversation.clearOffer()
  }

  function pick(choice: Choice): Promise<void> {
    ui.showUser(choice.label)
    userSaid(choice.label)
    return perform(choice.reply)
  }

  function offer(message: string, choices: Choice[]): void {
    say(message)
    conversation.setOffer(choices)
    ui.showChoices(choices, i => void pick(choices[i]))
  }

  async function handle(response: SpotterResponse, query: string): Promise<void> {
    switch (response.type) {
      case 'navigate':
      case 'run': return perform(response)
      case 'offer': return offer(response.message, response.choices)
      case 'answer': return say(response.message)
      case 'unhandled': return options.onUnhandled ? options.onUnhandled(query) : say(response.message)
      case 'error': return say('Something went wrong. Please try again.')
    }
  }

  return async (text: string): Promise<void> => {
    ui.showUser(text)
    const match = matchReply(text, conversation.offer())
    if (match.kind === 'choice') {
      userSaid(text)
      return perform(match.choice.reply)
    }
    if (match.kind === 'cancel') {
      userSaid(text)
      return say('OK.')
    }
    const body: SpotterQuery = {
      query: text,
      url: window.location.href,
      sessionToken: options.sessionToken?.(),
      role: options.role,
      history: conversation.history(),
      actions: registry.manifest(),
    }
    userSaid(text)
    try {
      await handle(await sendQuery(options.proxyUrl, body), text)
    } catch {
      say("Couldn't reach Spotter. Check your connection.")
    }
  }
}
```

  In `init`, use `ui.onSubmit(createChat(instance, options, registry))`.

  `src/widget/index.ts`: also `export type { BrowserAction } from './actions'`.

  Update `src/widget/spotter.test.ts`. Keep the existing flow tests (adapted to the new `navigate` shape and `mode: 'guided'` where they rely on waiting for clicks) and add:
  - a `navigate` response shows its message and runs the steps;
  - a `run` response executes the registered action and shows its result;
  - an `offer` shows the choice buttons, typing `1` runs choice 1 without calling `sendQuery` again, and clicking the second button runs it;
  - an offer with one choice and the reply `yes` runs it, and `no` shows `OK.` without calling `sendQuery`;
  - free text while an offer is pending calls `sendQuery`, with `history` holding the previous turns and `actions` holding the manifest;
  - `unhandled` calls `onUnhandled` when set, otherwise shows the message;
  - `Spotter.action` registered before `init` appears in the manifest.

- [ ] **Step 6: Verify and commit.** Run `npm run typecheck && npm run lint && npm test && npm run build`; all PASS. Check that `grep -c "data-spotter-choice" dist/index.iife.js` is at least 1.

```bash
git add -A && git commit -m "feat(widget): chat with offers resolved locally, Spotter.action and auto navigation"
```

---

### Task 8: Analyzer extraction: links, reveals, the app shell

**Files:**
- Modify: `src/cli/analyze/analyzers/extract.ts`, `src/cli/analyze/analyzers/extract.test.ts` (create it if it isn't there; the old one was moved during the restructure), `src/cli/analyze/page-inspect.ts`, `src/cli/analyze/page-inspect.test.ts`

- [ ] **Step 1: Failing tests.** In `extract.test.ts` (check `git log --stat -1 -- src/cli/analyze/analyzers` to see whether one exists; create it if not):

```ts
import { describe, it, expect } from 'vitest'
import { extractControls } from './extract'

describe('links', () => {
  it('turns router links and anchors with a static path into link controls with to', () => {
    const controls = extractControls(`
      <Link to="/settings/billing">Billing</Link>
      <NavLink to={'/team'}>Team</NavLink>
      <a href="/help?x=1">Help</a>
      <router-link to="/projects">Projects</router-link>
      <a href="https://x.com">External</a>
      <Link to={path}>Dynamic</Link>`)
    expect(controls.map(c => [c.label, c.role, c.to, c.selector])).toEqual([
      ['Billing', 'link', '/settings/billing', 'a[href="/settings/billing"]'],
      ['Team', 'link', '/team', 'a[href="/team"]'],
      ['Help', 'link', '/help', 'a[href="/help?x=1"]'],
      ['Projects', 'link', '/projects', 'a[href="/projects"]'],
    ])
  })
  it('keeps a test id selector and adds to', () => {
    const [c] = extractControls('<Link to="/a" data-testid="go-a">A</Link>')
    expect(c).toMatchObject({ selector: '[data-testid="go-a"]', to: '/a', role: 'link' })
  })
  it('reads navigate() and router.push() in onClick', () => {
    const controls = extractControls(`
      <button onClick={() => navigate('/billing')}>Upgrade</button>
      <Button onClick={() => router.push("/team")}>Team</Button>`)
    expect(controls.map(c => c.to)).toEqual(['/billing', '/team'])
  })
})

describe('reveals', () => {
  it('marks dialog and menu triggers and open-state setters', () => {
    const controls = extractControls(`
      <DialogTrigger>Invite</DialogTrigger>
      <DropdownMenuTrigger aria-label="Account" />
      <button onClick={() => setInviteOpen(true)}>Add member</button>
      <button onClick={() => setShowFilters(!showFilters)}>Filters</button>
      <button onClick={save}>Save</button>`)
    expect(controls.map(c => [c.label, c.reveals ?? false])).toEqual([
      ['Invite', true], ['Account', true], ['Add member', true], ['Filters', true], ['Save', false],
    ])
  })
})
```

In `page-inspect.test.ts`, add a test with a fixture tree: 5 pages that each import `Shell.tsx` (which holds `<Link to="/billing">Billing</Link>` and `<button aria-label="Account">`), plus one page that doesn't. Assert:
- `inspectShell(routes, rootDir)` returns `controls` with the Billing link and the Account button;
- `pages` lists the 5 importing routes' paths;
- the page controls from `inspectPages` don't include the shell's controls (existing behavior).

Run them and expect FAIL.

- [ ] **Step 2: Implement in `extract.ts`.**
  - `Control` gains `to?: string` and `reveals?: boolean`.
  - `JsxElement` gains `source: string`: the raw attribute text that `readAttributes` already slices as `inner`. Return it and store it.
  - Add:

```ts
const LINK_TAG = /^(a|Link|NavLink|RouterLink|router-link)$/
const TRIGGER_TAG = /(Dialog|Modal|Sheet|Popover|Drawer|Menu)Trigger$/
const NAVIGATE_CALL = /\b(?:navigate|router\.push|push)\(\s*['"`](\/[^'"`]*)['"`]/
const OPEN_SETTER = /\bset\w*(?:Open|Show|Visible|Expanded)\w*\(\s*(?:true|!)/

function staticPath(value: string | undefined): string | undefined {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return undefined
  return value.split(/[?#]/)[0] || '/'
}

function linkTarget(el: JsxElement): { href: string; to: string } | undefined {
  if (!LINK_TAG.test(el.tag)) return undefined
  const href = el.attrs.get('to') ?? el.attrs.get('href')
  const to = staticPath(href)
  return to && href ? { href, to } : undefined
}

function navigationOf(el: JsxElement): { to?: string; reveals?: boolean; href?: string } {
  const link = linkTarget(el)
  if (link) return { to: link.to, href: link.href }
  const called = staticPath(NAVIGATE_CALL.exec(el.source)?.[1])
  if (called) return { to: called }
  return TRIGGER_TAG.test(el.tag) || OPEN_SETTER.test(el.source) ? { reveals: true } : {}
}
```

  - `roleOf`: return `'link'` for `LINK_TAG` tags with a static target, and `'button'` for `TRIGGER_TAG` tags.
  - `controlOf`: compute `navigationOf(el)` and spread `to`/`reveals` into every control it returns. When there is no test id or `aria-label` and the element is a link with text, return:

```ts
{ key: toCamelCase(`${text} link`), selector: `a[href="${cssString(nav.href!)}"]`, label: text, role: 'link', to: nav.to }
```

- [ ] **Step 3: `inspectShell` in `page-inspect.ts`.**

```ts
export type ShellScan = { controls: Control[]; pages: string[] }

export function inspectShell(
  routes: DiscoveredRoute[],
  rootDir: string,
  options: { reader?: SourceReader; translations?: Translations | null } = {}
): ShellScan | null {
  const reader = options.reader ?? new SourceReader()
  const shared = sharedComponents(routes, rootDir, reader)
  if (shared.size === 0) return null
  const byKey = new Map<string, Control>()
  for (const file of shared) {
    const content = reader.read(file)
    for (const c of extractControls(content, translatorFor(options.translations ?? null, content))) if (!byKey.has(c.key)) byKey.set(c.key, c)
  }
  const pages = routes.filter(r => pageFiles(r.componentFile, rootDir, reader).some(f => shared.has(f))).map(r => r.path)
  return byKey.size ? { controls: [...byKey.values()], pages } : null
}
```

- [ ] **Step 4: Verify and commit.** Run the full checks; all PASS.

```bash
git add -A && git commit -m "feat(analyze): link targets, reveal hints and app shell controls"
```

---

### Task 9: Analyzer output: v2 writer, merge and enrich

**Files:**
- Create: `src/cli/analyze/elements.ts`, test `src/cli/analyze/elements.test.ts`
- Modify: `src/cli/analyze/enrich.ts`, `src/cli/analyze/enrich.test.ts`, `src/cli/analyze/config-writer.ts`, `src/cli/analyze/config-writer.test.ts`, `src/cli/analyze/analyze.ts`, `src/types.ts` (remove the v1 re-export)

- [ ] **Step 1: `src/cli/analyze/elements.ts`** (the single place analyzer ids are made, so enrich and the writer agree; ids come from `elementId` in `src/graph/upgrade.ts`, the same rule the v1 upgrade uses):

```ts
import { elementId, uniqueId } from '../../graph/upgrade'
import { placeholderDescription } from './enrich'
import type { GraphElement, Page } from '../../graph/schema'
import type { Control } from './analyzers/extract'

const SUMMARY_LABELS = 5

export function toElements(controls: Control[], descriptions: Record<string, string> = {}): GraphElement[] {
  const taken = new Set<string>()
  return controls.map(c => {
    const id = uniqueId(elementId(c.key), taken)
    return {
      id,
      label: c.label,
      ...(c.role ? { role: c.role } : {}),
      selector: c.selector,
      ...(descriptions[id] ? { description: descriptions[id] } : {}),
      ...(c.to ? { to: c.to } : {}),
      ...(c.reveals ? { reveals: true } : {}),
    }
  })
}

// The description used when there is no model: the page name and what is on it.
export function labelSummary(page: Pick<Page, 'path' | 'title'>, labels: string[], title: string): string {
  const unique = [...new Set(labels.filter(Boolean))].slice(0, SUMMARY_LABELS)
  return unique.length ? `${title}: ${unique.join(', ')}` : placeholderDescription(page.path)
}
```

Tests:
- ids are snake_case and unique;
- `to`, `reveals` and descriptions are carried over;
- `labelSummary` uses at most 5 unique labels and falls back to the placeholder.

- [ ] **Step 2: `enrich.ts` v2.**
  - `PageInsight` becomes `{ hidden: boolean; hiddenReason?: string; title?: string; description: string; keywords: string[]; controlDescriptions: Record<string, string> }`.
  - The model schema becomes:

```ts
const InsightSchema = z.object({
  navigable: z.boolean(),
  note: z.string().optional().nullable(),
  title: z.string().optional().nullable(),
  description: z.string().min(1),
  keywords: z.array(z.string()).optional().nullable(),
  controls: z.array(z.object({ id: z.string(), description: z.string() })).optional().nullable(),
})
```

  - In `SYSTEM_PROMPT`, replace the actions part. The model returns `"keywords"`: up to 6 words or short phrases users would type for this page that the description doesn't contain (e.g. "pay", "upgrade" for billing). It also returns `"controls"`: up to 8 `{ "id": "<control id>", "description": "what the user can do with it" }` for the controls that matter, using only ids from the list. Generic controls (close, cancel, back) are skipped.
  - `buildPagePrompt` lists controls as `- <id>: <role> "<label>"`, plus ` → <to>` when it has one, using ids from `toElements(route.controls)`.
  - `toInsight` keeps only known ids, at most 8 descriptions and at most 6 keywords, trimmed and deduplicated.
  - `offlineInsight`: `description: labelSummary(route, route.controls.map(c => c.label), titleOf({ path: route.path, title: route.pageTitle }))`, `keywords: []`, `controlDescriptions: {}`, and `hidden` from the rules.
  - Update `enrich.test.ts` for the new shape.

- [ ] **Step 3: `config-writer.ts` v2.** Replace `writeConfig` with `writeGraph(drafts: PageDraft[], options: { outputPath: string; rootDir: string; shell?: ShellScan | null }): Promise<Graph>`, where `PageDraft = InspectedRoute & PageInsight`.
  - Read the existing file with `parseGraph` (v1 files are upgraded first), or `null`.
  - Each page comes from `mergePage(draft, prior, derivedParent)`:

```ts
function isGenerated(page: Page): boolean {
  if (!page.description || page.description === page.path || page.description === placeholderDescription(page.path)) return true
  return page.description === labelSummary(page, (page.elements ?? []).map(e => e.label), titleOf(page))
}

function mergePage(draft: PageDraft, prior: Page | undefined, derivedParent: string | undefined, rootDir: string): Page {
  const legacyHidden = prior?.hidden === true && prior.hiddenReason === LEGACY_DYNAMIC_NOTE
  const reviewed = !!prior && !legacyHidden && !isGenerated(prior)
  const keepHidden = prior?.hidden === false || (reviewed && prior?.hidden === true)
  const hidden = keepHidden ? prior!.hidden : draft.hidden ? true : undefined
  const hiddenReason = hidden === true ? (keepHidden ? prior!.hiddenReason : draft.hiddenReason) : undefined
  const priorDescriptions = reviewed ? Object.fromEntries((prior!.elements ?? []).flatMap(e => (e.description ? [[e.id, e.description]] : []))) : {}
  const elements = toElements(draft.controls, { ...draft.controlDescriptions, ...priorDescriptions })
  const title = reviewed ? prior!.title ?? draft.title : draft.title ?? prior?.title
  const keywords = reviewed ? prior!.keywords ?? draft.keywords : draft.keywords
  return clean({
    path: draft.path,
    title,
    description: reviewed ? prior!.description : draft.description,
    keywords: keywords?.length ? keywords : undefined,
    parent: prior?.parent ?? derivedParent,
    elements: elements.length ? elements : undefined,
    hidden,
    hiddenReason,
    source: { file: relativeTo(rootDir, draft.componentFile) },
  })
}
```

  (`clean` drops `undefined` values, so the file stays tidy.) The 4-parameter `mergePage` breaks the 3-parameter rule; pass `{ prior, derivedParent, rootDir }` as one options object.
  - `derivedParent` comes from `deriveReachableFrom(paths).get(path)?.[0]`.
  - **Surfaces.** With `shell`, write `app_shell` as `{ id: 'app_shell', description: prior app_shell description ?? 'Shared navigation and menus', on: shell.pages (left out when it covers every page), elements: toElements(shell.controls, prior app_shell element descriptions) }`. Keep every prior surface whose id isn't `app_shell`.
  - Keep `actions` and `app` from the prior file. `version: '2'`.
  - **Keep unknown fields.** `mergePage` starts from the prior page's fields (minus `elements`) and lays the known fields on top. Prior elements' unknown fields carry over by id. `writeGraph` spreads the prior graph before `version`, `pages`, `surfaces` and `actions`, so top-level `x-*` fields survive. Add a test: `x-*` fields on the graph, a page and an element survive a re-run.
  - Update `config-writer.test.ts` to cover:
    - writing v2 from drafts;
    - a v1 existing file merges (reviewed descriptions kept);
    - the label-summary description of the prior file is treated as generated and refreshed;
    - `hidden: false` is kept;
    - reviewed element descriptions survive;
    - prior `actions`, `app` and custom surfaces survive;
    - `app_shell.on` is left out when it covers every page.
  - Rename `hasReviewedRoutes` to `hasReviewedPages` (using `isGenerated`) and update its caller.

- [ ] **Step 4: `analyze.ts`.**
  - Call `inspectShell(routes, rootDir, { reader: this.reader, translations })` after `inspectPages`, and pass `shell` to `writeGraph`.
  - The summary prints:
    - `✓ <n> pages, <m> hidden` with the hidden list (`hiddenReason`);
    - `✓ <k> controls on pages, <s> shared (app shell)`;
    - the hint `Hidden pages stay in the config with "hidden": true. Set it to false to show one.`
  - Placeholder detection uses `isGenerated`.
  - `--dry-run --json` also prints `shell: { pages, controls }`.

- [ ] **Step 5: Remove v1 from the public types.** Delete `export * from './graph/v1'` from `src/types.ts`. `src/graph/upgrade.ts` and `src/graph/load.ts` import `./v1` directly. Fix any remaining importers: `grep -rn "SpotterConfig\|PageAction\|from '../../types'" src`. `src/types.test.ts` tests the v1 schema, so point its import at `./graph/v1`, or move it to `src/graph/v1.test.ts`.

- [ ] **Step 6: Verify and commit.** Run `npm run typecheck && npm run lint && npm test && npm run build`; all PASS. Run the CLI on the fixture app to inspect the output:

```bash
node dist/cli/cli.js analyze --no-llm --dry-run --json 2>/dev/null | head -40   # from src/cli/analyze/analyzers/__fixtures__/react-router
```

```bash
git add -A && git commit -m "feat(analyze): write graph v2 with elements, links and the app shell surface"
```

---

### Task 10: Python graph v2: models, upgrade, view, summary

**Files:**
- Create: `packages/python/spotter_sdk/graph.py`, `paths.py`, `lookup.py`, `graph_view.py`, `summary.py`
- Create tests: `packages/python/tests/test_graph.py`, `test_lookup.py`, `test_graph_view.py`, `test_summary.py`
- Leave the existing modules (`types.py`, `view.py`, `site_map.py`, `navigate_steps.py`, `proxy.py`) untouched in this task.

Port line by line from the TypeScript in `src/graph/*.ts` and `src/agent/{view,summary,actions}.ts`. The shared fixtures are the spec. Use snake_case function names and pydantic models with `alias_generator=to_camel` (as in `types.py`), so `hiddenReason` round-trips. Dump with `model_dump(by_alias=True, exclude_none=True)` when comparing to fixtures.

**Python porting traps (from the Task 1 review):**
- Use `re.fullmatch` where the TypeScript regex is anchored with `^...$`. Python's `$` also matches before a trailing newline.
- Write replacement groups as `r'\1_\2'`.
- Capitalize with `s[:1].upper() + s[1:]`, never `str.capitalize()`, which lowercases the rest.
- Upgrade must leave `elements` unset (`None`) when there are none, not `[]`. The fixture checks this.
- Models use `extra='allow'`, so unknown and `x-*` fields survive a load and dump, matching the TypeScript passthrough schemas.
- `opened_surfaces(graph)` is worked out on the full graph and carried on the view, as in `src/graph/lookup.ts` and `src/agent/view.ts`.
- `on` entries match by equality, or by `match_pattern` only when the entry contains `*`. When `on` is set, openers don't add the surface.
- Raise a `ValueError("Unsupported graph version <v>")` for unknown versions.
- JavaScript lists number-like object keys first (`{save, "2"}` iterates `'2'` first), while Python dicts keep file order. Iterate v1 `selectors` in JavaScript's order (integer-like keys ascending first, then the rest in insertion order), so element order and `_2` suffixes match.

- [ ] **Step 1: `paths.py`.** Move the pattern helpers from `view.py` into `paths.py`: `_segments`, `_parse`, `is_dynamic`, `current_pathname`, `match_pattern`, `_specificity`, `fill_pattern` and helpers. Add `params_from_path(paths: list[str], pathname: str)` (takes paths). Make `view.py` import them from `paths.py`, keeping its old `params_from_path(routes, pathname)` as a wrapper so existing tests pass.

- [ ] **Step 2: `graph.py`.**
  - Models `Param`, `GraphElement`, `Page`, `Surface`, `GraphAction`, `App`, `Graph` (`version: Literal["2"]`, `surfaces` and `actions` default `[]`).
  - Private v1 models copied from `types.py`.
  - `upgrade_v1(config) -> Graph`, `parse_graph(raw: dict) -> Graph`, `load_graph(path) -> Graph`.
  - `snake_case`, `words` and `unique_id`, matching the TypeScript exactly.

- [ ] **Step 3: `lookup.py`.** `title_of`, `selector_of`, `is_clickable`, `surfaces_on(graph, page, pattern=None)`, `find_element`, `find_control_to`, `opener_of`, with a `Located` dataclass (`element`, `surface`).

- [ ] **Step 4: `graph_view.py` and `summary.py`.**
  - `graph_view.py`: `build_view(graph, url=None, allow=None) -> GraphView(graph, pattern_of)` and `page_context`.
  - `summary.py`: `runnable_actions(graph, manifest)` and `summarize_view(view, actions) -> str`, with output byte-identical to TypeScript.

- [ ] **Step 5: Tests.**

```python
# tests/test_graph.py
from spotter_sdk.graph import parse_graph, snake_case, words
from tests.helpers import read_conformance_json


def test_upgrade_matches_conformance():
    upgraded = parse_graph(read_conformance_json("config.json")).model_dump(by_alias=True, exclude_none=True)
    assert upgraded == read_conformance_json("config-upgraded.json")


def test_naming_helpers():
    assert snake_case("billingButton") == "billing_button"
    assert snake_case("Save & Close") == "save_close"
    assert words("themeToggle") == "Theme toggle"
```

```python
# tests/test_graph_view.py
import pytest
from spotter_sdk.graph import parse_graph
from spotter_sdk.graph_view import build_view
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))


@pytest.mark.parametrize("case", read_conformance_json("view-cases.json"), ids=lambda c: c["name"])
def test_view_cases(case):
    deny = set(case.get("deny", []))
    view = build_view(GRAPH, case["url"], (lambda p: p.path not in deny) if deny else None)
    assert [p.path for p in view.graph.pages] == case["expectedPaths"]
    for path, pattern in case.get("expectedPatterns", {}).items():
        assert view.pattern_of[path] == pattern
    for path, parent in case.get("expectedParents", {}).items():
        assert next(p for p in view.graph.pages if p.path == path).parent == parent
```

```python
# tests/test_summary.py
from spotter_sdk.graph import GraphAction, parse_graph
from spotter_sdk.graph_view import build_view
from spotter_sdk.summary import runnable_actions, summarize_view
from tests.helpers import read_conformance_json, read_conformance_text


def test_summary_matches_conformance():
    graph = parse_graph(read_conformance_json("graph.json"))
    view = build_view(graph, "https://app.com/settings")
    manifest = [GraphAction.model_validate(m) for m in read_conformance_json("manifest.json")]
    assert summarize_view(view, runnable_actions(graph, manifest)) == read_conformance_text("graph-summary.txt")
```

Add `tests/test_lookup.py` mirroring `src/graph/lookup.test.ts` (titles, selectors, clickability, surfaces present, opener). Check `tests/helpers.py` for existing helper names; add `read_conformance_text` if missing (strip like the TypeScript helper).

- [ ] **Step 6: Verify and commit.** Run `cd packages/python && .venv/bin/python -m pytest -q` and the TypeScript checks; all PASS.

```bash
git add -A && git commit -m "feat(python): graph v2 models, v1 upgrade, view and summary"
```

---

### Task 11: Python agent: prompt, decisions, steps, responses, endpoint

**Files:**
- Create: `packages/python/spotter_sdk/prompt.py`, `decide.py`, `steps.py`, `respond.py`
- Create tests: `tests/test_prompt.py`, `tests/test_decide.py`, `tests/test_steps.py`, `tests/test_respond.py`
- Modify: `spotter_sdk/llm_client.py` (keep `LLMConfig`, `DEFAULT_MODEL`, `create_llm_client`, `_json_request`, `_parse_model_json`; replace `route_query` with `ask_agent(client, model, system, history, message)`, written with keyword-only args after `client`), `spotter_sdk/types.py` (only `SpotterQuery`, which gains `history: list[Turn] = []` and `actions: list[ActionManifest] = []`), `spotter_sdk/proxy.py`, `spotter_sdk/analytics.py` (event fields `element`, `offered`; new response types), `spotter_sdk/__init__.py`, `spotter_sdk/fastapi_router.py` (unchanged unless types moved), `tests/test_proxy.py`, `tests/test_llm_client.py`, `tests/test_fastapi_router.py`, `tests/test_public_api.py`, `packages/python/README.md`
- Rename: `graph_view.py` → `view.py` (replacing the old one) and update imports
- Delete: `site_map.py`, `navigate_steps.py`, `tests/test_site_map.py`, `tests/test_navigate_steps.py`, the old `tests/test_view.py` (replaced by `test_graph_view.py`, renamed to `test_view.py`), and `tests/test_types.py`'s v1 config cases
- Delete fixtures: `conformance/summary.txt`, `conformance/routing-prompt.txt`, `conformance/navigate-cases.json`, `conformance/context-cases.json`. TypeScript stopped using them in Task 6. `conformance/config.json` stays (the v1 upgrade input).

Port from `src/agent/{prompt,decide,model,steps,respond,answer}.ts` and `src/proxy/index.ts`.

- [ ] **Step 1: Prompt and decisions.**
  - `prompt.py`: `AGENT_PROMPT` copied character for character from `src/agent/prompt.ts`, and `build_agent_prompt(summary)`.
  - `decide.py`: `parse_decision(raw) -> dict`, returning dicts with the same keys as the TypeScript `Decision` (`{"type": "go", "page": ..., "element"?: ..., "label"?: ...}` and so on), plus `NOT_FOUND`.

```python
# tests/test_prompt.py
from spotter_sdk.prompt import build_agent_prompt
from tests.helpers import read_conformance_text


def test_prompt_matches_conformance():
    assert build_agent_prompt(read_conformance_text("graph-summary.txt")) == read_conformance_text("agent-prompt.txt")
```

`tests/test_decide.py` mirrors every case in `src/agent/decide.test.ts`.

- [ ] **Step 2: Steps and responses.**
  - `steps.py`: `navigate_reply(view, current_path, page, element_id=None) -> dict` and `breadcrumb(view, page)`. Steps are dicts and `path` is included only when set.
  - `respond.py`: `check_args`, `respond(decision, context) -> dict` (the `Responded` shape, absent keys left out), `OFF_TOPIC` and `MODEL_FAILED`.

```python
# tests/test_steps.py
import pytest
from spotter_sdk.graph import parse_graph
from spotter_sdk.paths import current_pathname
from spotter_sdk.steps import navigate_reply
from spotter_sdk.view import build_view
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))


@pytest.mark.parametrize("case", read_conformance_json("steps-cases.json"), ids=lambda c: c["name"])
def test_steps_cases(case):
    view = build_view(GRAPH, case["url"])
    page = next(p for p in view.graph.pages if p.path == case["page"])
    assert navigate_reply(view, current_pathname(case["url"]), page, case.get("element")) == {"type": "navigate", **case["expected"]}
```

```python
# tests/test_respond.py
import pytest
from spotter_sdk.decide import parse_decision
from spotter_sdk.graph import GraphAction, parse_graph
from spotter_sdk.paths import current_pathname
from spotter_sdk.respond import RespondContext, respond
from spotter_sdk.summary import runnable_actions
from spotter_sdk.view import build_view
from tests.helpers import read_conformance_json

GRAPH = parse_graph(read_conformance_json("graph.json"))


@pytest.mark.parametrize("case", read_conformance_json("respond-cases.json"), ids=lambda c: c["name"])
def test_respond_cases(case):
    view = build_view(GRAPH, case["url"])
    manifest = [GraphAction.model_validate(m) for m in case.get("manifest", [])]
    context = RespondContext(view=view, current_path=current_pathname(case["url"]), query=case["query"],
                             actions=runnable_actions(GRAPH, manifest), file_actions=GRAPH.actions)
    assert respond(parse_decision(case["decision"]), context) == case["expected"]
```

Add the args-coercion and failed-model cases from `src/agent/respond.test.ts` to `test_respond.py`.

- [ ] **Step 3: Endpoint.** `proxy.py`:
  - `create_spotter_proxy(*, config, llm, on_analytics=None, route_filter=None)`. `config` may be a path, a dict (v1 or v2) or a `Graph`. `route_filter(page, request)` receives a `Page`.
  - The handler parses `history` (last 6 valid turns, text truncated to 2000) and `actions` (valid manifest items only) from the body.
  - It builds the view, gets the runnable actions, writes the summary, calls `ask_agent`, then `respond`.
  - It emits the event with `responseType`, `ts`, `latencyMs`, `routePath`, `actionName`, `element`, `offered` and `error` (absent keys left out).
  - It returns `response`. On exception it logs and returns `{"type": "error", "message": "Spotter could not process this request"}`, as today.
  - `ask_agent` returns `{"type": "failed", "error": str(err)}` on any exception (logging it under `spotter_sdk`), mirroring TypeScript.

Rewrite `tests/test_proxy.py` with a fake client returning fixed JSON:
- `go` → navigate, with the event's `routePath`;
- a `do` with the manifest in the body → run, with the event's `actionName`;
- `choose` → offer, with the event's `offered`;
- `route_filter` receives `Page` objects;
- a v1 dict config is accepted;
- a model error → `{"type": "error", "message": MODEL_FAILED}` and the event `error` set;
- `history` is passed to the model as prior messages.

Update `__init__.py` exports: `create_spotter_proxy`, `RouteFilter`, `load_graph`, `parse_graph`, `Graph`, `Page`, `SpotterQuery`, `SpotterEvent`, `AnalyticsHandler`, `LLMConfig`, `ndjson_logger`. Keep `load_config` as an alias of `load_graph` for one release, and say so in the README. Update `tests/test_public_api.py`.

- [ ] **Step 4: README.** In `packages/python/README.md`:
  - replace v1 config examples with v2 (a page with elements);
  - document `route_filter(page, request)`;
  - document the response types (`navigate`, `run`, `offer`, `answer`, `unhandled`, `error`) and the `history`/`actions` request fields.

- [ ] **Step 5: Verify and commit.** Run `cd packages/python && .venv/bin/python -m pytest -q`, plus `npm test` (the fixture deletions must not break TypeScript); all PASS.

```bash
git add -A && git commit -m "feat(python): chat agent endpoint on graph v2, shared conformance"
```

---

### Task 12: Docs

**Files:**
- Modify: `docs/graph-format.md` (rewrite as v2), `README.md`, `plugins/spotter/skills/spotter-analyze/SKILL.md`, `docs/mvp-roadmap.md`

- [ ] **Step 1: `docs/graph-format.md`.** Rewrite it as "Spotter Application Graph Format (v2)", taking these sections from the spec: The graph file, Page, Element (with "Which elements Spotter clicks"), Surface, Action, Migration from v1, What the model sees, Responses, Navigation steps.
  - Keep these v1.3 sections, updated for pages: the per-request view (params filling, route filter), Event log (new fields `element`, `offered`; new `responseType` values), Question file (`action` matches an action or element), Conformance (the new fixture list: `graph.json`, `config.json` + `config-upgraded.json`, `view-cases.json`, `manifest.json`, `graph-summary.txt`, `agent-prompt.txt`, `steps-cases.json`, `respond-cases.json`), and Compatibility (v1 files load through the upgrade).
  - Describe the conversation protocol: request `history` and `actions`, local resolution of offers.

- [ ] **Step 2: `README.md`.**
  - Update the intro's agent description to go/do/choose.
  - Show a v2 page in the config example.
  - Add a "Let it act: `Spotter.action`" section with the `change_theme` example and the manifest/trust notes.
  - Describe the chat (numbered choices; "1"/"yes"/"no" handled in the browser).
  - Note `routeFilter(page, req)`.
  - Note that the default widget mode is now `auto`.
  - Update the troubleshooting rows that mention `navigable` or `selectors`.
  - Update the `dev` section to say each question shows its outcome (navigate/run/offer).

- [ ] **Step 3: `plugins/spotter/skills/spotter-analyze/SKILL.md`.** The skill writes the config itself, so update its output format to v2 (pages, elements with labels, `app_shell` surface, `hidden`, `keywords`, element descriptions in place of page actions). Keep its workflow.

- [ ] **Step 4: `docs/mvp-roadmap.md`.** Add under Done: graph v2, the chat agent (go/do/choose/say), `Spotter.action`, app shell surfaces, link edges. Under Next: operations from requests (HTML forms, traced API calls, OpenAPI), server actions. Move "JSON Schema" and "adapters" to the open-format item.

- [ ] **Step 5: Verify and commit.** Check every code sample in the docs against the actual exports: `grep -n "Spotter.action\|routeFilter\|createSpotterProxy" README.md docs/graph-format.md`. Run the full checks once more.

```bash
git add -A && git commit -m "docs: graph format v2, chat agent and Spotter.action"
```

---

## Self-review notes

- **Spec coverage:**
  - agent table → Tasks 3, 5, 7;
  - offers resolved locally → Task 7;
  - non-runnable → go → Task 5;
  - graph fields → Task 1;
  - "Which elements Spotter clicks" → Tasks 1 and 4;
  - surfaces → Tasks 1, 2, 8 and 9;
  - browser actions → Tasks 2, 5 and 7;
  - what the model sees → Tasks 2 and 3;
  - responses → Task 5;
  - navigation steps → Task 4;
  - widget modes → Tasks 4 and 7;
  - analyzer → Tasks 8 and 9;
  - migration → Task 1;
  - event log and eval → Task 6;
  - Python → Tasks 10 and 11;
  - docs → Task 12.
- **Names used across tasks:**
  - `parseGraph`/`loadGraph`, `Graph`/`Page`/`GraphElement`/`Surface`/`GraphAction`/`Param`;
  - `PageContext`, `Located`, `surfacesOn`/`findElement`/`findControlTo`/`openerOf`/`selectorOf`/`isClickable`/`titleOf`;
  - `View`, `buildView`, `pageContext`, `summarizeView`, `runnableActions`, `buildAgentPrompt`, `parseDecision`, `NOT_FOUND`, `askAgent`, `MAX_TURNS`;
  - `navigateReply`, `breadcrumb`, `StepTarget`, `respond`, `checkArgs`, `RespondContext`, `Responded`, `OFF_TOPIC`, `MODEL_FAILED`;
  - `answerMessage`, `parseHistory`, `parseManifest`, `matchReply`, `createConversation`, `createActionRegistry`, `BrowserAction`, `toElements`, `labelSummary`, `inspectShell`, `ShellScan`, `writeGraph`, `uniqueId`.
