// End to end: `analyze` reads demo-app/ with a scripted model and writes spotter.config.json, the proxy answers
// from that file with a scripted agent, and the widget acts on the demo app's pages in happy-dom.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('../llm/client', async importOriginal => ({ ...(await importOriginal<object>()), createLLMClient: vi.fn() }))

import { createLLMClient } from '../llm/client'
import { analyze } from '../cli/analyze/analyze'
import { createSpotterProxy, type RequestLike } from '../proxy'
import { DemoApp, fetchThroughProxy, scriptedAgent, scriptedEnricher, type AgentScript } from './harness'
import type { Graph, Page } from '../graph/schema'

const DEMO_APP = path.join(__dirname, 'demo-app')
const PROXY_URL = '/api/spotter'
const SCRIPTED_LLM = { apiKey: 'scripted', model: 'scripted' }

const SCRIPTS: AgentScript[] = [
  {
    question: 'log out',
    needs: ['- log_out_button: Log out of your account'],
    decision: { type: 'do', action: 'log_out_button', args: {} },
  },
  {
    // The left nav is one surface on /metrics and /ultrawatch: the model names the control from the page the user is on.
    question: 'add rule',
    needs: ['User is on: /ultrawatch', 'left_nav (on /metrics, /ultrawatch): Left navigation for metrics and alert rules', 'add_rule_button "Add Rule"'],
    decision: { type: 'go', page: '/ultrawatch', element: 'add_rule_button' },
  },
  {
    question: 'create an alert rule',
    needs: ['User is on: /settings/billing', 'left_nav (on /metrics, /ultrawatch): Left navigation for metrics and alert rules', 'add_rule_button "Add Rule"'],
    decision: { type: 'go', page: '/ultrawatch', element: 'add_rule_button' },
  },
  {
    question: 'billing',
    needs: ['- /settings/billing: "Billing"'],
    decision: { type: 'go', page: '/settings/billing' },
  },
  {
    question: 'mark all as read',
    needs: ['- mark_all_as_read_button: Mark all notifications as read [in the UI: /notifications]'],
    decision: { type: 'do', action: 'mark_all_as_read_button', args: {} },
  },
  {
    question: 'take me to the admin page',
    needs: ['- /metrics:'],
    absent: ['/admin'],
    decision: { type: 'say', message: "There's no admin page here. Metrics and Ultrawatch are close." },
  },
]

const agent = scriptedAgent(SCRIPTS)
const onlyAdminsSeeAdmin = (page: Page, req: RequestLike) =>
  !page.path.startsWith('/admin') || (req.body as { role?: string }).role === 'admin'

let tempDir: string
let outputPath: string
let app: DemoApp

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotter-simulation-'))
  outputPath = path.join(tempDir, 'spotter.config.json')
  await analyze({ rootDir: DEMO_APP, outputPath, llmConfig: SCRIPTED_LLM, client: scriptedEnricher(), json: true })
  vi.mocked(createLLMClient).mockReturnValue(agent.client)
  const proxy = createSpotterProxy({ config: outputPath, llm: SCRIPTED_LLM, routeFilter: onlyAdminsSeeAdmin })
  vi.stubGlobal('fetch', fetchThroughProxy(proxy))
})

afterAll(() => {
  vi.unstubAllGlobals()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

beforeEach(() => sessionStorage.clear())

function openAs(role: string, page: string): DemoApp {
  app = new DemoApp({ proxyUrl: PROXY_URL, role })
  app.open(page)
  return app
}

function writtenGraph(): Graph {
  return JSON.parse(fs.readFileSync(outputPath, 'utf-8'))
}

describe('analyze on the demo app', () => {
  it('writes the left nav as one surface on the pages that import it', () => {
    const leftNav = writtenGraph().surfaces.find(s => s.id === 'left_nav')
    expect(leftNav).toMatchObject({ on: ['/metrics', '/ultrawatch'], source: { file: 'src/LeftNav.tsx' } })
    expect(leftNav?.elements.map(e => e.id)).toContain('add_rule_button')
  })

  it('keeps add_rule_button off the pages that show the left nav', () => {
    const pages = writtenGraph().pages.filter(p => p.path === '/metrics' || p.path === '/ultrawatch')
    expect(pages.flatMap(p => (p.elements ?? []).map(e => e.id))).not.toContain('add_rule_button')
  })

  it('writes the same file when run again', async () => {
    const first = fs.readFileSync(outputPath, 'utf-8')
    await analyze({ rootDir: DEMO_APP, outputPath, llmConfig: SCRIPTED_LLM, client: scriptedEnricher(), json: true })
    expect(fs.readFileSync(outputPath, 'utf-8')).toBe(first)
  })
})

describe('act by click, end to end', () => {
  afterEach(() => {
    app.close()
    expect(agent.mistakes.splice(0)).toEqual([])
  })

  it('logs out from any page without leaving it', async () => {
    openAs('admin', '/settings/billing').ask('log out')
    await vi.waitFor(() => expect(app.log).toEqual(['logout']))
    expect(app.path).toBe('/settings/billing')
    expect(app.messages()).toEqual(['log out', 'Log out of your account.'])
  })

  it('opens the Add Rule modal in place on /ultrawatch', async () => {
    openAs('admin', '/ultrawatch').ask('add rule')
    await vi.waitFor(() => expect(app.log).toEqual(['openedModal:add_rule']))
    expect(app.path).toBe('/ultrawatch')
    expect(document.querySelector('[role="dialog"]')?.textContent).toBe('New alert rule')
  })

  it('loads the page a control lives on when no link leads there, then opens it', async () => {
    openAs('admin', '/settings/billing').ask('create an alert rule')
    await vi.waitFor(() => expect(app.log).toEqual(['load:/ultrawatch', 'openedModal:add_rule']))
    expect(app.path).toBe('/ultrawatch')
  })

  it('takes the user to billing', async () => {
    openAs('admin', '/metrics').ask('billing')
    await vi.waitFor(() => expect(app.path).toBe('/settings/billing'))
    expect(app.log).toEqual(['navigate:/settings/billing'])
  })

  it('goes to notifications from another page, then marks all as read', async () => {
    openAs('admin', '/metrics').ask('mark all as read')
    await vi.waitFor(() => expect(app.log).toEqual(['navigate:/notifications', 'markAllRead']))
    expect(app.path).toBe('/notifications')
  })

  it('never shows /admin to a non-admin', async () => {
    openAs('member', '/metrics').ask('take me to the admin page')
    await vi.waitFor(() => expect(app.messages()).toHaveLength(2))
    expect(agent.prompts.at(-1)).not.toContain('/admin')
    expect(app.log).toEqual([])
    expect(app.path).toBe('/metrics')
  })
})
