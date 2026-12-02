import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'fs/promises'
import path from 'path'
import os from 'os'
import { hasReviewedPages, writeGraph, type PageDraft } from './config-writer'
import { parseGraph } from '../../graph/load'
import type { Control } from './analyzers/extract'

const pay: Control = { key: 'payButton', selector: 'role=button[name="Pay"]', label: 'Pay', role: 'button' }
const menu: Control = { key: 'openMenu', selector: 'role=button[name="Menu"]', label: 'Menu', role: 'button' }

function draft(routePath: string, extra: Partial<PageDraft> = {}): PageDraft {
  return {
    path: routePath,
    componentFile: `/app/src${routePath === '/' ? '/home' : routePath}.tsx`,
    files: [],
    controls: [],
    selectors: {},
    resourceOnly: false,
    hidden: false,
    description: `${routePath} generated`,
    keywords: [],
    controlDescriptions: {},
    revealing: [],
    ...extra,
  }
}

let tmpDir: string
let outputPath: string

beforeEach(async () => {
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'spotter-test-'))
  outputPath = path.join(tmpDir, 'out', 'spotter.config.json')
})

afterEach(async () => {
  await fsp.rm(tmpDir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const write = (drafts: PageDraft[], shell: { controls: Control[]; pages: string[] } | null = null) =>
  writeGraph(drafts, { outputPath, rootDir: '/app', shell })

async function readFile(): Promise<Record<string, unknown> & { pages: Record<string, unknown>[] }> {
  return JSON.parse(await fsp.readFile(outputPath, 'utf-8'))
}

async function editFile(edit: (raw: Awaited<ReturnType<typeof readFile>>) => void): Promise<void> {
  const raw = await readFile()
  edit(raw)
  await fsp.writeFile(outputPath, JSON.stringify(raw))
}

describe('writeGraph', () => {
  it('writes a graph that parses, with elements, source and derived parents', async () => {
    await write([
      draft('/settings'),
      draft('/settings/billing', { title: 'Billing', controls: [pay], keywords: ['pay'], controlDescriptions: { pay_button: 'Pay the bill' } }),
    ])
    const raw = await readFile()
    expect(() => parseGraph(raw)).not.toThrow()
    expect(raw.pages[1]).toEqual({
      path: '/settings/billing',
      title: 'Billing',
      description: '/settings/billing generated',
      keywords: ['pay'],
      parent: '/settings',
      elements: [{ id: 'pay_button', label: 'Pay', role: 'button', selector: 'role=button[name="Pay"]', description: 'Pay the bill' }],
      source: { file: 'src/settings/billing.tsx' },
    })
    expect(raw).toMatchObject({ version: '1', surfaces: [], actions: [] })
  })

  it('replaces a file that does not parse, with a warning', async () => {
    await fsp.mkdir(path.dirname(outputPath), { recursive: true })
    await fsp.writeFile(outputPath, JSON.stringify({ version: '1', routes: [] }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await write([draft('/')])
    expect(log.mock.calls[0][0]).toMatch(/^! Replacing .*spotter\.config\.json: This config was written by a pre-release/)
    expect((await readFile()).pages).toHaveLength(1)
  })

  it('refreshes a label-summary description from an earlier run', async () => {
    await write([draft('/billing', { controls: [pay], description: 'Billing: Pay' })])
    await write([draft('/billing', { controls: [pay], description: 'Pay your bills' })])
    expect((await readFile()).pages[0].description).toBe('Pay your bills')
  })

  it('keeps a reviewed page\'s description, title, keywords and element descriptions', async () => {
    await write([draft('/billing', { controls: [pay] })])
    await editFile(raw => {
      Object.assign(raw.pages[0], { description: 'Handwritten', title: 'Money', keywords: ['cash'] })
      ;(raw.pages[0].elements as Record<string, unknown>[])[0].description = 'Reviewed'
    })
    await write([draft('/billing', { title: 'Billing', controls: [pay], controlDescriptions: { pay_button: 'Model' } })])
    expect((await readFile()).pages[0]).toMatchObject({
      description: 'Handwritten',
      title: 'Money',
      keywords: ['cash'],
      elements: [{ id: 'pay_button', description: 'Reviewed' }],
    })
  })

  it('refreshes an offline description built from the page title when a control is added', async () => {
    const offline = (controls: Control[]) =>
      draft('/billing', { pageTitle: 'Payments', title: 'Payments', controls, description: `Payments: ${controls.map(c => c.label).join(', ')}` })
    await write([offline([pay])])
    await write([offline([pay, menu])])
    expect((await readFile()).pages[0]).toMatchObject({ title: 'Payments', description: 'Payments: Pay, Menu' })
  })

  it('keeps prior element descriptions on a page that is not reviewed', async () => {
    await write([draft('/billing', { controls: [pay], controlDescriptions: { pay_button: 'First' } })])
    await write([draft('/billing', { controls: [pay], controlDescriptions: { pay_button: 'Second' } })])
    expect((await readFile()).pages[0].elements).toMatchObject([{ id: 'pay_button', description: 'First' }])
  })

  it('marks the controls the model says reveal more UI', async () => {
    await write([draft('/billing', { controls: [pay, menu], revealing: ['open_menu'] })])
    const elements = (await readFile()).pages[0].elements as Record<string, unknown>[]
    expect(elements.map(e => e.reveals)).toEqual([undefined, true])
  })

  it('keeps reveals: false set by hand on a page element over the scan', async () => {
    await write([draft('/billing', { controls: [menu], revealing: ['open_menu'] })])
    await editFile(raw => { (raw.pages[0].elements as Record<string, unknown>[])[0].reveals = false })
    await write([draft('/billing', { controls: [menu], revealing: ['open_menu'] })])
    expect(((await readFile()).pages[0].elements as Record<string, unknown>[])[0].reveals).toBe(false)
  })

  it('drops a reveals the model wrote once a re-scan of a page that is not reviewed no longer marks it', async () => {
    const generated = { controls: [menu], description: 'Billing: Menu' }
    await write([draft('/billing', { ...generated, revealing: ['open_menu'] })])
    await write([draft('/billing', generated)])
    expect(((await readFile()).pages[0].elements as Record<string, unknown>[])[0]).not.toHaveProperty('reveals')
  })

  it('keeps reveals: true on a reviewed page when the scan no longer marks it', async () => {
    const generated = { controls: [menu], description: 'Billing: Menu' }
    await write([draft('/billing', generated)])
    await editFile(raw => {
      raw.pages[0].description = 'Handwritten'
      ;(raw.pages[0].elements as Record<string, unknown>[])[0].reveals = true
    })
    await write([draft('/billing', generated)])
    expect(((await readFile()).pages[0].elements as Record<string, unknown>[])[0].reveals).toBe(true)
  })

  it('keeps reveals set by hand on an app_shell element over the scan', async () => {
    const revealingMenu = { ...menu, reveals: true }
    await write([draft('/')], { controls: [revealingMenu], pages: ['/'] })
    await editFile(raw => { ((raw.surfaces as { elements: Record<string, unknown>[] }[])[0].elements[0]).reveals = false })
    await write([draft('/')], { controls: [revealingMenu], pages: ['/'] })
    const [shell] = (await readFile()).surfaces as { elements: Record<string, unknown>[] }[]
    expect(shell.elements[0].reveals).toBe(false)
  })

  it('keeps hand-added elements after the scanned ones', async () => {
    await write([draft('/billing', { controls: [pay] })])
    const handAdded = { id: 'export_csv', label: 'Export', selector: '#export', 'x-note': 'hand' }
    await editFile(raw => { (raw.pages[0].elements as unknown[]).push(handAdded) })
    await write([draft('/billing', { controls: [pay, menu] })])
    const ids = ((await readFile()).pages[0].elements as Record<string, unknown>[])
    expect(ids.map(e => e.id)).toEqual(['pay_button', 'open_menu', 'export_csv'])
    expect(ids[2]).toEqual(handAdded)
  })

  it('keeps and reports an element whose control was deleted from the code', async () => {
    await write([draft('/billing', { controls: [pay, menu] })])
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await write([draft('/billing', { controls: [pay] })])
    const ids = ((await readFile()).pages[0].elements as Record<string, unknown>[]).map(e => e.id)
    expect(ids).toEqual(['pay_button', 'open_menu'])
    expect(log).toHaveBeenCalledWith('! Kept 1 element not found in the code: /billing open_menu')
  })

  it('lists at most 10 kept elements', async () => {
    const controls = Array.from({ length: 12 }, (_, n) => ({ key: `c${n}`, selector: `#c${n}`, label: `C${n}` }))
    await write([draft('/billing', { controls })])
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await write([draft('/billing')])
    expect(log.mock.calls[0][0]).toMatch(/^! Kept 12 elements not found in the code: \/billing c0, .*\/billing c9 \+2 more$/)
  })

  it('keeps hidden: false set by the developer', async () => {
    await write([draft('/paywall', { hidden: true, hiddenReason: 'Interstitial' })])
    await editFile(raw => {
      raw.pages[0].hidden = false
      delete raw.pages[0].hiddenReason
    })
    await write([draft('/paywall', { hidden: true, hiddenReason: 'Interstitial' })])
    const page = (await readFile()).pages[0]
    expect(page.hidden).toBe(false)
    expect(page).not.toHaveProperty('hiddenReason')
  })

  it('keeps prior actions, app and custom surfaces', async () => {
    await write([draft('/')])
    const custom = { id: 'help_menu', elements: [{ id: 'docs', label: 'Docs' }] }
    const actions = [{ name: 'invite', description: 'Invite a teammate' }]
    await editFile(raw => Object.assign(raw, { app: { name: 'Acme' }, actions, surfaces: [custom] }))
    await write([draft('/')], { controls: [menu], pages: ['/'] })
    const raw = await readFile()
    expect(raw).toMatchObject({ app: { name: 'Acme' }, actions })
    expect((raw.surfaces as { id: string }[]).map(s => s.id)).toEqual(['app_shell', 'help_menu'])
  })

  it('keeps x- fields on the graph, a page and an element', async () => {
    await write([draft('/billing', { controls: [pay] })])
    await editFile(raw => {
      raw['x-team'] = 'growth'
      raw.pages[0]['x-owner'] = 'ana'
      ;(raw.pages[0].elements as Record<string, unknown>[])[0]['x-track'] = true
    })
    await write([draft('/billing', { controls: [pay] })])
    const raw = await readFile()
    expect(raw['x-team']).toBe('growth')
    expect(raw.pages[0]['x-owner']).toBe('ana')
    expect((raw.pages[0].elements as Record<string, unknown>[])[0]['x-track']).toBe(true)
  })

  it('leaves app_shell.on out when the shell covers every page', async () => {
    await write([draft('/'), draft('/team')], { controls: [menu], pages: ['/', '/team'] })
    const [shell] = (await readFile()).surfaces as Record<string, unknown>[]
    expect(shell).toEqual({
      id: 'app_shell',
      description: 'Shared navigation and menus',
      elements: [{ id: 'open_menu', label: 'Menu', role: 'button', selector: 'role=button[name="Menu"]' }],
    })
  })

  it('lists the pages app_shell covers when it is not all of them', async () => {
    await write([draft('/'), draft('/login')], { controls: [menu], pages: ['/'] })
    expect(((await readFile()).surfaces as Record<string, unknown>[])[0].on).toEqual(['/'])
  })
})

describe('hasReviewedPages', () => {
  it('is false for a missing or generated file and true once a description is written', async () => {
    expect(await hasReviewedPages(outputPath)).toBe(false)
    await write([draft('/billing', { description: 'Billing page' })])
    expect(await hasReviewedPages(outputPath)).toBe(false)
    await editFile(raw => { raw.pages[0].description = 'Pay bills' })
    expect(await hasReviewedPages(outputPath)).toBe(true)
  })
})
