import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import { inspectApp, isResourceOnly } from './page-inspect'

let dir: string

async function write(file: string, content: string) {
  await fsp.mkdir(path.dirname(path.join(dir, file)), { recursive: true })
  await fsp.writeFile(path.join(dir, file), content)
}

beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'spotter-inspect-')) })
afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }) })

function route(p: string, file: string) {
  return { path: p, componentFile: path.join(dir, file), selectors: {} }
}

describe('inspectApp pages', () => {
  it('collects controls from the page and the components it imports', async () => {
    await write('app/routes/billing.tsx', `
      import { PlanCard } from '~/components/plan-card'
      import { formatMoney } from '~/lib/money'
      export default function Billing() { return <PlanCard /> }`)
    await write('app/components/plan-card.tsx', `
      import { InvoiceList } from './invoice-list'
      export function PlanCard() { return <div><Button>Change plan</Button><InvoiceList /></div> }`)
    await write('app/components/invoice-list.tsx', `
      export function InvoiceList() { return <button aria-label="Download invoice">↓</button> }`)
    await write('app/lib/money.ts', 'export const formatMoney = (n: number) => String(n)')

    const [billing] = inspectApp([route('/billing', 'app/routes/billing.tsx')], dir).pages
    expect(billing.files.map(f => path.relative(dir, f))).toEqual([
      'app/routes/billing.tsx', 'app/components/plan-card.tsx', 'app/components/invoice-list.tsx',
    ])
    expect(billing.selectors).toEqual({
      changePlanButton: 'role=button[name="Change plan"]',
      downloadInvoice: '[aria-label="Download invoice"]',
    })
  })

  it('leaves out components shared by most pages', async () => {
    await write('app/components/nav.tsx', 'export function Nav() { return <Button>Log out</Button> }')
    for (const name of ['a', 'b', 'c', 'd']) {
      await write(`app/routes/${name}.tsx`, `import { Nav } from '../components/nav'\nexport default () => <><Nav /><Button>Do ${name}</Button></>`)
    }
    const routes = inspectApp(['a', 'b', 'c', 'd'].map(n => route(`/${n}`, `app/routes/${n}.tsx`)), dir).pages
    expect(Object.keys(routes[0].selectors)).toEqual(['doAButton'])
  })

  it('flags resource routes', async () => {
    expect(isResourceOnly('export async function action({ request }) { return null }')).toBe(true)
    expect(isResourceOnly('export const loader = () => null')).toBe(true)
    expect(isResourceOnly('export const loader = () => null\nexport default function P() {}')).toBe(false)
    expect(isResourceOnly('export default function P() {}')).toBe(false)
  })
})

describe('inspectApp shell', () => {
  const names = ['a', 'b', 'c', 'd', 'e']
  const routes = () => [...names, 'login'].map(n => route(`/${n}`, `app/routes/${n}.tsx`))

  beforeEach(async () => {
    await write('app/components/Shell.tsx', `export function Shell() {
      return <nav><Link to="/billing">Billing</Link><button aria-label="Account">A</button></nav>
    }`)
    for (const n of names) {
      await write(`app/routes/${n}.tsx`, `import { Shell } from '../components/Shell'\nexport default () => <><Shell /><Button>Do ${n}</Button></>`)
    }
    await write('app/routes/login.tsx', 'export default () => <Button>Sign in</Button>')
  })

  it('scans the shared components once', () => {
    expect(inspectApp(routes(), dir).shell?.controls.map(c => [c.label, c.to])).toEqual([['Billing', '/billing'], ['Account', undefined]])
  })

  it('lists the pages that show the shell', () => {
    expect(inspectApp(routes(), dir).shell?.pages).toEqual(['/a', '/b', '/c', '/d', '/e'])
  })

  it('keeps shell controls out of the page controls', () => {
    const labels = inspectApp(routes(), dir).pages.flatMap(r => r.controls.map(c => c.label))
    expect(labels).toEqual(['Do a', 'Do b', 'Do c', 'Do d', 'Do e', 'Sign in'])
  })

  it('returns null when no component is shared', () => {
    expect(inspectApp([route('/login', 'app/routes/login.tsx')], dir).shell).toBeNull()
  })

  it('needs half the pages, and at least 4, to import a component', async () => {
    const all = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10']
    const shellAt = async (importers: number) => {
      for (const [n, name] of all.entries()) {
        const imports = n < importers ? "import { Shell } from '../components/Shell'\n" : ''
        await write(`app/routes/${name}.tsx`, `${imports}export default () => <Button>Do ${name}</Button>`)
      }
      return inspectApp(all.map(n => route(`/${n}`, `app/routes/${n}.tsx`)), dir).shell?.pages.length ?? 0
    }
    expect([await shellAt(4), await shellAt(5)]).toEqual([0, 5])
  })

  it("doesn't let shell files crowd out a page's own components", async () => {
    const subs = Array.from({ length: 10 }, (_, n) => `Sub${n}`)
    for (const sub of subs) await write(`app/components/${sub}.tsx`, `export const ${sub} = () => <i>${sub}</i>`)
    await write('app/components/Shell.tsx', subs.map(sub => `import { ${sub} } from './${sub}'`).join('\n') + '\nexport const Shell = () => <nav />')
    for (const n of names) {
      await write(`app/routes/${n}.tsx`, `import { Shell } from '../components/Shell'\nimport { Panel } from '../components/panel-${n}'\nexport default () => <><Shell /><Panel /></>`)
      await write(`app/components/panel-${n}.tsx`, `import { Inner } from './inner-${n}'\nexport const Panel = () => <Inner />`)
      await write(`app/components/inner-${n}.tsx`, `export const Inner = () => <Button>Deep ${n}</Button>`)
    }
    const [a] = inspectApp(routes(), dir).pages
    expect(a.controls.map(c => c.label)).toEqual(['Deep a'])
  })
})

describe('inspectApp shared surfaces', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  const routes = () => names.map(n => route(`/${n}`, `app/routes/${n}.tsx`))
  const rel = (f: string) => path.relative(dir, f)

  async function pages(imports: Record<string, string[]>) {
    for (const n of names) {
      const used = imports[n] ?? []
      const lines = used.map(c => `import ${c} from '../components/${c}'`).join('\n')
      await write(`app/routes/${n}.tsx`, `${lines}\nexport default () => <>${used.map(c => `<${c} />`).join('')}<Button>Do ${n}</Button></>`)
    }
  }

  beforeEach(async () => {
    await write('app/components/LeftNav.tsx', `import Filters from './Filters'
      export default () => <aside><Link to="/a">Metrics</Link><Button>Add Rule</Button><Filters /></aside>`)
    await write('app/components/Filters.tsx', 'export default () => <Button>Filter</Button>')
    await write('app/components/HelpBox.tsx', 'export default () => <Button>Help</Button>')
    await write('app/components/Empty.tsx', 'export default () => <div><span>nothing</span></div>')
  })

  it('makes one surface of the components the same pages import, named by the file with the most controls', async () => {
    await pages({ a: ['LeftNav'], b: ['LeftNav'] })
    const [nav] = inspectApp(routes(), dir).shared
    expect(nav.pages).toEqual(['/a', '/b'])
    expect(rel(nav.main)).toBe('app/components/LeftNav.tsx')
    expect(nav.files.map(rel).sort()).toEqual(['app/components/Filters.tsx', 'app/components/LeftNav.tsx'])
    expect(nav.controls.map(c => c.label)).toEqual(['Metrics', 'Add Rule', 'Filter'])
  })

  it('keeps the shared controls off the pages that import them', async () => {
    await pages({ a: ['LeftNav'], b: ['LeftNav'] })
    const [a] = inspectApp(routes(), dir).pages
    expect(a.controls.map(c => c.label)).toEqual(['Do a'])
    expect(a.files.map(rel)).toEqual(['app/routes/a.tsx'])
  })

  it('groups by the exact set of importing pages', async () => {
    await pages({ a: ['LeftNav', 'HelpBox'], b: ['LeftNav', 'HelpBox'], c: ['HelpBox'] })
    const shared = inspectApp(routes(), dir).shared
    expect(shared.map(s => [rel(s.main), s.pages])).toEqual([
      ['app/components/LeftNav.tsx', ['/a', '/b']],
      ['app/components/HelpBox.tsx', ['/a', '/b', '/c']],
    ])
  })

  it('breaks a tie on control count by path', async () => {
    await write('app/components/Zeta.tsx', 'export default () => <Button>Zeta</Button>')
    await pages({ a: ['Zeta', 'HelpBox'], b: ['Zeta', 'HelpBox'] })
    expect(rel(inspectApp(routes(), dir).shared[0].main)).toBe('app/components/HelpBox.tsx')
  })

  it('makes no surface of a group without controls, or of a component only one page imports', async () => {
    await pages({ a: ['Empty', 'HelpBox'], b: ['Empty'] })
    expect(inspectApp(routes(), dir).shared).toEqual([])
  })

  it('leaves components at the shell threshold to the shell', async () => {
    await pages({ a: ['HelpBox'], b: ['HelpBox'], c: ['HelpBox'], d: ['HelpBox'] })
    const scan = inspectApp(routes(), dir)
    expect([scan.shared, scan.shell?.pages]).toEqual([[], ['/a', '/b', '/c', '/d']])
  })
})

describe('inspectApp dialogs', () => {
  const rel = (f: string) => path.relative(dir, f)
  const form = '<form><input name="email" /><button type="submit">Send invite</button></form>'

  beforeEach(async () => {
    await write('app/components/InviteDialog.tsx', `export default () => ${form}`)
  })

  it('scans a form rendered behind open state into a dialog its opener opens', async () => {
    await write('app/routes/team.tsx', `import InviteDialog from '../components/InviteDialog'
      export default () => <><button onClick={() => setInviteOpen(true)}>Invite</button>{inviteOpen && <InviteDialog />}</>`)
    const { pages: [team], dialogs } = inspectApp([route('/team', 'app/routes/team.tsx')], dir)
    expect(team.controls).toEqual([expect.objectContaining({ label: 'Invite', opens: 'invite_dialog' })])
    expect(dialogs.map(d => [rel(d.main), d.pages, d.controls.length])).toEqual([['app/components/InviteDialog.tsx', ['/team'], 2]])
  })

  it('leaves a form rendered without open state on its page', async () => {
    await write('app/routes/team.tsx', `import InviteDialog from '../components/InviteDialog'
      export default () => <InviteDialog />`)
    const { pages: [team], dialogs } = inspectApp([route('/team', 'app/routes/team.tsx')], dir)
    expect([team.forms, dialogs]).toEqual([[{ submit: 'sendInviteButton', fields: ['emailInput'] }], []])
  })
})
