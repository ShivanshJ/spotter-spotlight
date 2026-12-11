import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'fs/promises'
import path from 'path'
import os from 'os'
import { hasReviewedPages, writeGraph, type PageDraft, type SharedDraft, type ShellDraft } from './config-writer'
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
    forms: [],
    hidden: false,
    description: `${routePath} generated`,
    keywords: [],
    controlDescriptions: {},
    revealing: [],
    doing: {},
    formActions: [],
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

type ShellInput = Pick<ShellDraft, 'controls' | 'pages'> & Partial<ShellDraft>

const write = (drafts: PageDraft[], shell: ShellInput | null = null, shared: SharedDraft[] = []) =>
  writeGraph(drafts, { outputPath, rootDir: '/app', shell: shell && { files: [], forms: [], controlDescriptions: {}, revealing: [], doing: {}, formActions: [], ...shell }, shared })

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
    await fsp.writeFile(outputPath, JSON.stringify({ version: '2', pages: [] }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await write([draft('/')])
    expect(log.mock.calls[0][0]).toMatch(/^! Replacing .*spotter\.config\.json: Unsupported graph version "2"/)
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

  it('marks a shared control the model says opens more UI, even when the file already lists it', async () => {
    const elements = async () => ((await readFile()).surfaces as { elements: Record<string, unknown>[] }[])[0].elements
    await write([draft('/')], { controls: [menu], pages: ['/'] })
    const [{ id, reveals }] = await elements()
    expect(reveals).toBeUndefined()
    await write([draft('/')], { controls: [menu], pages: ['/'], revealing: [id as string] })
    expect((await elements())[0].reveals).toBe(true)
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

describe('writeGraph click actions', () => {
  const logOut: Control = { key: 'logOut', selector: 'role=button[name="Log out"]', label: 'Log out', role: 'button' }
  const markRead: Control = { key: 'markAllRead', selector: '#read', label: 'Mark all read', role: 'button' }
  const remove: Control = { key: 'remove', selector: '#remove', label: 'Remove', role: 'button' }
  const shell = { controls: [logOut], pages: ['/inbox'], doing: { log_out: 'Log out of your account' } }
  const inbox = draft('/inbox', { controls: [markRead], doing: { mark_all_read: 'Mark all notifications as read' } })
  const actions = async () => (await readFile()).actions as Record<string, unknown>[]

  it('writes a click action for each page and shell control the model says completes a change', async () => {
    await write([inbox], shell)
    expect(await actions()).toEqual([
      { name: 'log_out', description: 'Log out of your account', element: 'log_out', run: 'click' },
      { name: 'mark_all_read', description: 'Mark all notifications as read', page: '/inbox', element: 'mark_all_read', run: 'click' },
    ])
  })

  it('describes shell elements with the model, keeping a prior description', async () => {
    await write([inbox], { ...shell, controlDescriptions: { log_out: 'Sign out' } })
    await write([inbox], { ...shell, controlDescriptions: { log_out: 'Changed' } })
    const [appShell] = (await readFile()).surfaces as { elements: Record<string, unknown>[] }[]
    expect(appShell.elements[0].description).toBe('Sign out')
  })

  it('keeps a prior action exactly as written and adds new ones after the existing actions', async () => {
    await write([inbox])
    await editFile(raw => {
      const [markAll] = raw.actions as Record<string, unknown>[]
      delete markAll.run
      markAll.description = 'Hand written'
      ;(raw.actions as unknown[]).unshift({ name: 'invite', description: 'Invite a teammate' })
    })
    await write([inbox], shell)
    expect((await actions()).map(a => [a.name, a.description, a.run])).toEqual([
      ['invite', 'Invite a teammate', undefined],
      ['mark_all_read', 'Hand written', undefined],
      ['log_out', 'Log out of your account', 'click'],
    ])
  })

  it('does not add an action whose control a renamed prior action already presses', async () => {
    await write([inbox])
    await editFile(raw => { (raw.actions as Record<string, unknown>[])[0].name = 'clear_unread' })
    await write([inbox])
    expect((await actions()).map(a => a.name)).toEqual(['clear_unread'])
  })

  it('does not add an action whose name a prior action already uses', async () => {
    await write([draft('/')])
    await editFile(raw => { raw.actions = [{ name: 'log_out', description: 'Registered in code' }] })
    await write([draft('/')], shell)
    expect(await actions()).toEqual([{ name: 'log_out', description: 'Registered in code' }])
  })

  it('suffixes the page to a name an earlier page already took', async () => {
    const removing = (routePath: string) => draft(routePath, { controls: [remove], doing: { remove: `Remove on ${routePath}` } })
    await write([removing('/projects/:id'), removing('/teams/:id')])
    expect((await actions()).map(a => [a.name, a.page])).toEqual([['remove', '/projects/:id'], ['remove_teams_id', '/teams/:id']])
  })

  it('gives a control found on a later run a new name instead of losing it to a prior name', async () => {
    const removing = (routePath: string) => draft(routePath, { controls: [remove], doing: { remove: `Remove on ${routePath}` } })
    await write([draft('/projects/:id', { controls: [remove] }), removing('/teams/:id')])
    await write([removing('/projects/:id'), removing('/teams/:id')])
    expect((await actions()).map(a => [a.name, a.page])).toEqual([['remove', '/teams/:id'], ['remove_projects_id', '/projects/:id']])
  })

  it('numbers a shell action whose name a prior action for another control uses', async () => {
    await write([draft('/')])
    await editFile(raw => { raw.actions = [{ name: 'log_out', description: 'Other', page: '/', element: 'log_out' }] })
    await write([draft('/')], shell)
    expect((await actions()).map(a => a.name)).toEqual(['log_out', 'log_out_2'])
  })

  it('writes no click action for a hidden page', async () => {
    await write([{ ...inbox, hidden: true, hiddenReason: 'Internal' }])
    expect(await actions()).toEqual([])
  })

  it('counts the click actions this run added', async () => {
    expect((await write([inbox], shell)).newActions).toBe(2)
    expect((await write([inbox], shell)).newActions).toBe(0)
  })

  it('skips a shell action when another surface uses the same element id', async () => {
    await write([inbox], shell)
    await editFile(raw => {
      raw.actions = []
      ;(raw.surfaces as unknown[]).push({ id: 'help_menu', elements: [{ id: 'log_out', label: 'Log out' }] })
    })
    await write([inbox], shell)
    expect((await actions()).map(a => a.name)).toEqual(['mark_all_read'])
  })
})

describe('writeGraph form actions', () => {
  const email: Control = { key: 'emailInput', selector: '[name="email"]', label: 'Email', role: 'textbox' }
  const send: Control = { key: 'sendButton', selector: '#send', label: 'Send', role: 'button', submit: true }
  const inviteDialog: SharedDraft = {
    controls: [email, send],
    forms: [{ submit: 'sendButton', fields: ['emailInput'] }],
    pages: ['/team'],
    on: undefined,
    files: ['/app/src/InviteDialog.tsx'],
    main: '/app/src/InviteDialog.tsx',
    controlDescriptions: {},
    doing: {},
    formActions: [{
      submit: 'send_button', name: 'invite_member', description: 'Invite a teammate',
      params: { email: { type: 'string', element: 'email_input' } }, required: ['email'],
    }],
  }
  const run = () => write([draft('/team')], null, [inviteDialog])
  const actions = async () => (await readFile()).actions as Record<string, unknown>[]

  it('does not add a form action whose submit a renamed prior action already presses', async () => {
    await run()
    await editFile(raw => { (raw.actions as Record<string, unknown>[])[0].name = 'add_teammate' })
    await run()
    expect((await actions()).map(a => a.name)).toEqual(['add_teammate'])
  })
})

describe('writeGraph shared surfaces', () => {
  const addRule: Control = { key: 'addRule', selector: 'role=button[name="Add Rule"]', label: 'Add Rule', role: 'button', reveals: true }
  const archive: Control = { key: 'archiveAll', selector: '#archive', label: 'Archive all', role: 'button' }
  const leftNav = (extra: Partial<SharedDraft> = {}): SharedDraft => ({
    controls: [addRule, archive],
    pages: ['/metrics', '/ultrawatch'],
    on: ['/metrics', '/ultrawatch'],
    files: ['/app/src/LeftNav.tsx'],
    main: '/app/src/LeftNav.tsx',
    forms: [],
    controlDescriptions: {},
    doing: {},
    formActions: [],
    ...extra,
  })
  const pages = () => [draft('/metrics'), draft('/ultrawatch'), draft('/billing')]
  type RawSurface = Record<string, unknown> & { id: string; elements: Record<string, unknown>[] }
  const surfaces = async () => (await readFile()).surfaces as RawSurface[]
  const actions = async () => (await readFile()).actions as Record<string, unknown>[]

  it('writes one surface named by its main file, on the pages that share it, with its source', async () => {
    await write(pages(), null, [leftNav({ controlDescriptions: { add_rule: 'Create an alert rule' } })])
    expect(await surfaces()).toEqual([{
      id: 'left_nav',
      description: 'Shared controls',
      on: ['/metrics', '/ultrawatch'],
      source: { file: 'src/LeftNav.tsx' },
      elements: [
        { id: 'add_rule', label: 'Add Rule', role: 'button', selector: 'role=button[name="Add Rule"]', description: 'Create an alert rule', reveals: true },
        { id: 'archive_all', label: 'Archive all', role: 'button', selector: '#archive' },
      ],
    }])
  })

  it("describes a surface with the model's description, keeping a prior one", async () => {
    await write(pages(), null, [leftNav({ description: 'Left navigation for alerts' })])
    await write(pages(), null, [leftNav({ description: 'Changed' })])
    expect((await surfaces())[0].description).toBe('Left navigation for alerts')
  })

  it("describes app_shell with the model's description, falling back to the default", async () => {
    await write(pages(), { controls: [menu], pages: ['/metrics'], description: 'Top bar and user menu' })
    expect((await surfaces())[0].description).toBe('Top bar and user menu')
  })

  it('names a surface from an index file after its folder', async () => {
    await write(pages(), null, [leftNav({ main: '/app/src/SideBar/index.tsx' })])
    expect((await surfaces())[0].id).toBe('side_bar')
  })

  it('makes the id unique against app_shell, hand-written surfaces and other shared surfaces', async () => {
    await write(pages())
    await editFile(raw => { raw.surfaces = [{ id: 'left_nav', elements: [] }] })
    const other = leftNav({ main: '/app/other/LeftNav.tsx', pages: ['/billing', '/metrics'] })
    await write(pages(), { controls: [menu], pages: ['/metrics'] }, [leftNav(), other, leftNav({ main: '/app/src/app_shell.tsx', pages: ['/billing', '/ultrawatch'] })])
    expect((await surfaces()).map(s => s.id)).toEqual(['app_shell', 'left_nav_2', 'left_nav_3', 'app_shell_2', 'left_nav'])
  })

  it('writes click actions for its controls with no page', async () => {
    await write(pages(), null, [leftNav({ doing: { archive_all: 'Archive every alert' } })])
    expect(await actions()).toEqual([{ name: 'archive_all', description: 'Archive every alert', element: 'archive_all', run: 'click' }])
  })

  it('skips a click action whose element id another surface uses', async () => {
    const shell = { controls: [archive], pages: ['/billing'] }
    await write(pages(), shell, [leftNav({ doing: { archive_all: 'Archive every alert' } })])
    expect(await actions()).toEqual([])
  })

  it('keeps a reviewed description, hand-set fields and reveals: false, and takes on and elements from the scan', async () => {
    await write(pages(), null, [leftNav()])
    await editFile(raw => {
      const [nav] = raw.surfaces as RawSurface[]
      Object.assign(nav, { description: 'Alerting side nav', 'x-owner': 'ops', on: ['/metrics'] })
      nav.elements[0].reveals = false
      nav.elements[1].description = 'Reviewed'
    })
    await write(pages(), null, [leftNav({ on: ['/metrics', '/ultrawatch', '/billing'], controlDescriptions: { archive_all: 'Model' } })])
    const [nav] = await surfaces()
    expect(nav).toMatchObject({ description: 'Alerting side nav', 'x-owner': 'ops', on: ['/metrics', '/ultrawatch', '/billing'] })
    expect(nav.elements.map(e => [e.reveals, e.description])).toEqual([[false, undefined], [undefined, 'Reviewed']])
  })

  it('finds its prior surface by source file even when the id was changed by hand', async () => {
    await write(pages(), null, [leftNav()])
    await editFile(raw => { (raw.surfaces as RawSurface[])[0].id = 'alerts_nav' })
    await write(pages(), null, [leftNav()])
    expect((await surfaces()).map(s => s.id)).toEqual(['alerts_nav'])
  })

  it('finds its prior surface by id when the main file changed', async () => {
    await write(pages(), null, [leftNav()])
    await editFile(raw => { (raw.surfaces as RawSurface[])[0].description = 'Kept' })
    await write(pages(), null, [leftNav({ main: '/app/components/LeftNav.tsx' })])
    expect(await surfaces()).toMatchObject([{ id: 'left_nav', description: 'Kept', source: { file: 'components/LeftNav.tsx' } }])
  })

  it('drops a shared surface whose components no longer form a group, and keeps hand-written ones as written', async () => {
    await write(pages(), null, [leftNav()])
    const handWritten = { id: 'help_menu', on: ['/billing'], elements: [{ id: 'docs', label: 'Docs' }], 'x-note': 'hand' }
    await editFile(raw => { (raw.surfaces as unknown[]).push(handWritten) })
    await write(pages())
    expect(await surfaces()).toEqual([handWritten])
  })

  it('moves controls copied onto pages by an earlier run into the surface, without blocking its action', async () => {
    const copied = (routePath: string) => draft(routePath, { controls: [addRule, archive], doing: { archive_all: 'Archive every alert' } })
    await write([copied('/metrics'), copied('/ultrawatch')])
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await write([draft('/metrics'), draft('/ultrawatch')], null, [leftNav({ doing: { archive_all: 'Archive every alert' } })])
    const raw = await readFile()
    expect(raw.pages.map(p => p.elements)).toEqual([undefined, undefined])
    expect((await actions()).map(a => [a.name, a.page])).toEqual([
      ['archive_all', '/metrics'], ['archive_all_ultrawatch', '/ultrawatch'], ['archive_all_2', undefined],
    ])
    expect(log.mock.calls.map(c => c[0])).toEqual([
      "! 2 click actions name a page for a control in a surface: archive_all (/metrics), archive_all_ultrawatch (/ultrawatch). They still work; delete them if the surface's own action repeats them.",
    ])
  })

  it('changes nothing on a second run over the same code', async () => {
    const run = () => write(pages(), null, [leftNav({ doing: { archive_all: 'Archive every alert' } })])
    await run()
    const first = await fsp.readFile(outputPath, 'utf-8')
    expect((await run()).newActions).toBe(0)
    expect(await fsp.readFile(outputPath, 'utf-8')).toBe(first)
  })

  it('matches an inline popover surface by its explicit id instead of its shared main file', async () => {
    const logout: Control = { key: 'logoutButton', selector: '#logout-button', label: 'Logout', role: 'button' }
    const popover: SharedDraft = leftNav({
      id: 'user_dropdown',
      on: undefined,
      controls: [logout],
      description: 'User account menu',
      doing: { logout_button: 'Log out of your account' },
    })
    await write(pages(), null, [leftNav({ description: 'Side navigation' }), popover])
    await editFile(raw => {
      const list = raw.surfaces as RawSurface[]
      list.find(s => s.id === 'left_nav')!.description = 'Reviewed nav'
      list.find(s => s.id === 'user_dropdown')!.description = 'Reviewed user menu'
    })
    await write(pages(), null, [leftNav({ description: 'Changed' }), { ...popover, description: 'Changed' }])
    expect((await surfaces()).map(s => [s.id, s.description, s.on])).toEqual([
      ['left_nav', 'Reviewed nav', ['/metrics', '/ultrawatch']],
      ['user_dropdown', 'Reviewed user menu', undefined],
    ])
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

describe('writeGraph request actions', () => {
  const logoutBtn: Control = { key: 'logoutButton', selector: '#logout', label: 'Log out', role: 'button' }
  const markReadBtn: Control = { key: 'markAllReadButton', selector: '#read', label: 'Mark all read', role: 'button' }
  const exportBtn: Control = { key: 'exportCsv', selector: '#csv', label: 'Export CSV', role: 'button' }

  const signOutApi = {
    name: 'sign_out',
    description: 'Sign out of your account',
    keywords: ['logout', 'log out'],
    run: 'request',
    readOnly: false,
    request: { method: 'POST' as const, url: '/api/auth/logout', after: 'reload' },
  }
  const markReadApi = {
    name: 'mark_all_read',
    description: 'Mark all notifications as read',
    run: 'request',
    readOnly: false,
    request: { method: 'POST' as const, url: '/api/notifications/read-all' },
  }

  it('writes request actions and suppresses redundant click actions for logout and matching operations', async () => {
    const result = await writeGraph([
      draft('/inbox', {
        controls: [markReadBtn, exportBtn],
        doing: { mark_all_read_button: 'Mark all read', export_csv: 'Export CSV' },
      }),
    ], {
      outputPath,
      rootDir: '/app',
      shell: {
        controls: [logoutBtn],
        pages: ['/inbox'],
        files: [],
        forms: [],
        controlDescriptions: {},
        doing: { logout_button: 'Log out of your account' },
        formActions: [],
      },
      apiActions: [signOutApi, markReadApi],
    })
    expect(result.newActions).toBe(3)
    expect(result.graph.actions.map(a => [a.name, a.run])).toEqual([
      ['sign_out', 'request'],
      ['mark_all_read', 'request'],
      ['export_csv', 'click'],
    ])
  })

  it('preserves hand-edited request actions on re-run without duplicating by method and URL', async () => {
    await writeGraph([draft('/inbox')], { outputPath, rootDir: '/app', apiActions: [signOutApi] })
    await editFile(raw => {
      const action = (raw.actions as Record<string, unknown>[])[0]
      action.name = 'custom_logout'
      action.description = 'Hand-edited logout'
    })
    const second = await writeGraph([draft('/inbox')], { outputPath, rootDir: '/app', apiActions: [signOutApi] })
    expect(second.newActions).toBe(0)
    expect(second.graph.actions).toEqual([
      expect.objectContaining({ name: 'custom_logout', description: 'Hand-edited logout', run: 'request' }),
    ])
  })
})
