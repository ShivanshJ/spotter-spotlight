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

  it('needs half the pages to import a component', async () => {
    const all = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10']
    const shellAt = async (importers: number) => {
      for (const [n, name] of all.entries()) {
        const [imports, shell] = n < importers ? ["import { Shell } from '../components/Shell'\n", '<Shell />'] : ['', '']
        await write(`app/routes/${name}.tsx`, `${imports}export default () => <>${shell}<Button>Do ${name}</Button></>`)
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

describe('inspectApp in a small app', () => {
  it('makes a shell of a component both of two pages import', async () => {
    await write('app/components/Nav.tsx', 'export const Nav = () => <Button>Log out</Button>')
    for (const n of ['a', 'b']) await write(`app/routes/${n}.tsx`, "import { Nav } from '../components/Nav'\nexport default () => <Nav />")
    expect(inspectApp(['a', 'b'].map(n => route(`/${n}`, `app/routes/${n}.tsx`)), dir).shell?.pages).toEqual(['/a', '/b'])
  })
})

describe('inspectApp dialogs', () => {
  const form = '<form><input name="email" /><button type="submit">Send invite</button></form>'

  beforeEach(async () => {
    await write('app/components/InviteDialog.tsx', `export default () => ${form}`)
  })

  it('leaves a form rendered without open state on its page', async () => {
    await write('app/routes/team.tsx', `import InviteDialog from '../components/InviteDialog'
      export default () => <InviteDialog />`)
    const { pages: [team], shared } = inspectApp([route('/team', 'app/routes/team.tsx')], dir)
    expect([team.forms, shared]).toEqual([[{ submit: 'sendInviteButton', fields: ['emailInput'] }], []])
  })
})

describe('inspectApp inline popovers', () => {
  it('splits an inline dropdown into an opened shared surface and attaches opens to the trigger', async () => {
    await write('app/components/Sidebar.tsx', `
      const THEME_OPTIONS = [
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
      ]
      export function Sidebar() {
        return (
          <aside>
            <Link to="/a">Home</Link>
            <button id="user-profile-button" onClick={() => setShowUserDropdown(!showUserDropdown)}>Profile</button>
            {showUserDropdown && (
              <div>
                {THEME_OPTIONS.map(o => <button key={o.value} role="radio">{o.label}</button>)}
                <button id="billing-button">Billing</button>
                <button id="logout-button">Logout</button>
              </div>
            )}
          </aside>
        )
      }
    `)
    await write('app/routes/a.tsx', `import { Sidebar } from '../components/Sidebar'\nexport default () => <><Sidebar /><button>Action A</button></>`)
    await write('app/routes/b.tsx', `import { Sidebar } from '../components/Sidebar'\nexport default () => <><Sidebar /><button>Action B</button></>`)

    const scan = inspectApp([route('/a', 'app/routes/a.tsx'), route('/b', 'app/routes/b.tsx')], dir)
    expect(scan.shell?.controls.map(c => ({ key: c.key, opens: c.opens }))).toEqual([
      { key: 'homeLink', opens: undefined },
      { key: 'userProfileButton', opens: 'user_dropdown' },
    ])
    expect(scan.shared).toHaveLength(1)
    expect(scan.shared[0]).toMatchObject({
      id: 'user_dropdown',
      on: undefined,
      pages: ['/a', '/b'],
      main: path.join(dir, 'app/components/Sidebar.tsx'),
      files: [path.join(dir, 'app/components/Sidebar.tsx')],
    })
    expect(scan.shared[0].controls.map(c => c.key)).toEqual(['billingButton', 'logoutButton', 'lightRadio', 'darkRadio'])
  })

  it('prefixes colliding popover ids across files and puts main first in sharedOf files', async () => {
    await write('app/components/Helper.tsx', 'export const Helper = () => <button>Helper</button>')
    await write('app/components/Primary.tsx', `
      import { Helper } from './Helper'
      export const Primary = () => (
        <div>
          <Helper />
          <button>One</button>
          <button>Two</button>
          <button id="primary-user" onClick={() => setShowUserDropdown(!showUserDropdown)}>User</button>
          {showUserDropdown && (<div><button id="primary-logout">Logout</button></div>)}
        </div>
      )
    `)
    await write('app/components/Other.tsx', `
      export const Other = () => (
        <div>
          <button id="other-user" onClick={() => setShowUserDropdown(!showUserDropdown)}>User</button>
          {showUserDropdown && (<div><button id="other-logout">Logout</button></div>)}
        </div>
      )
    `)
    for (const n of ['a', 'b', 'c', 'd', 'e']) {
      const imports = n === 'a' || n === 'b'
        ? "import { Helper } from '../components/Helper'\nimport { Primary } from '../components/Primary'\n"
        : n === 'c'
          ? "import { Other } from '../components/Other'\n"
          : ''
      const body = n === 'a' || n === 'b' ? '<Helper /><Primary />' : n === 'c' ? '<Other />' : '<button>Plain</button>'
      await write(`app/routes/${n}.tsx`, `${imports}export default () => <>${body}</>`)
    }

    const scan = inspectApp(['a', 'b', 'c', 'd', 'e'].map(n => route(`/${n}`, `app/routes/${n}.tsx`)), dir)
    const primaryGroup = scan.shared.find(s => s.on !== undefined)!
    expect(path.relative(dir, primaryGroup.files[0])).toBe('app/components/Primary.tsx')
    const popovers = scan.shared.filter(s => s.on === undefined)
    expect(popovers.map(p => p.id).sort()).toEqual(['other_user_dropdown', 'primary_user_dropdown'])
  })
})

describe('inspectApp barrel resolution and depth/file limits', () => {
  const rel = (f: string) => path.relative(dir, f)

  it('follows barrel re-exports without pulling in unrelated exports or consuming depth/file caps', async () => {
    await write('app/routes/billing.tsx', `
      import { BillingModal } from '~/components'
      export default function Billing() { return <BillingModal /> }
    `)
    await write('app/components/index.ts', `
      export { BillingModal } from './modals'
      export { UnrelatedPanel } from './UnrelatedPanel'
    `)
    await write('app/components/modals/index.ts', `export { BillingModal } from './BillingModal'`)
    await write('app/components/modals/BillingModal.tsx', `export const BillingModal = () => <button>Upgrade</button>`)
    await write('app/components/UnrelatedPanel.tsx', `export const UnrelatedPanel = () => <button>Unrelated</button>`)

    const [billing] = inspectApp([route('/billing', 'app/routes/billing.tsx')], dir, {
      maxDepth: 1,
      maxFilesPerPage: 2,
    }).pages
    expect(billing.files.map(rel)).toEqual([
      'app/routes/billing.tsx',
      'app/components/modals/BillingModal.tsx',
    ])
    expect(billing.controls.map(c => c.label)).toEqual(['Upgrade'])
  })

  it('walks up to depth 5 by default and respects custom maxDepth', async () => {
    await write('app/routes/deep.tsx', `import { L1 } from '../c/L1'\nexport default () => <L1 />`)
    await write('app/c/L1.tsx', `import { L2 } from './L2'\nexport const L1 = () => <div><button>B1</button><L2 /></div>`)
    await write('app/c/L2.tsx', `import { L3 } from './L3'\nexport const L2 = () => <div><button>B2</button><L3 /></div>`)
    await write('app/c/L3.tsx', `import { L4 } from './L4'\nexport const L3 = () => <div><button>B3</button><L4 /></div>`)
    await write('app/c/L4.tsx', `import { L5 } from './L5'\nexport const L4 = () => <div><button>B4</button><L5 /></div>`)
    await write('app/c/L5.tsx', `import { L6 } from './L6'\nexport const L5 = () => <div><button>B5</button><L6 /></div>`)
    await write('app/c/L6.tsx', `export const L6 = () => <button>B6</button>`)

    const defaultPage = inspectApp([route('/deep', 'app/routes/deep.tsx')], dir).pages[0]
    expect(defaultPage.controls.map(c => c.label)).toEqual(['B1', 'B2', 'B3', 'B4', 'B5'])

    const shallowPage = inspectApp([route('/deep', 'app/routes/deep.tsx')], dir, { maxDepth: 2 }).pages[0]
    expect(shallowPage.controls.map(c => c.label)).toEqual(['B1', 'B2'])

    const deeperPage = inspectApp([route('/deep', 'app/routes/deep.tsx')], dir, { maxDepth: 6 }).pages[0]
    expect(deeperPage.controls.map(c => c.label)).toEqual(['B1', 'B2', 'B3', 'B4', 'B5', 'B6'])
  })

  it('walks larger component graphs up to 60 files per page by default', async () => {
    const names = Array.from({ length: 62 }, (_, n) => `C${n + 1}`)
    const imports = names.map(name => `import { ${name} } from '../c/${name}'`).join('\n')
    const jsx = names.map(name => `<${name} />`).join('')
    await write('app/routes/large.tsx', `${imports}\nexport default () => <>${jsx}</>`)
    for (const name of names) {
      await write(`app/c/${name}.tsx`, `export const ${name} = () => <button>Btn ${name}</button>`)
    }

    const [page] = inspectApp([route('/large', 'app/routes/large.tsx')], dir).pages
    expect(page.files).toHaveLength(60)
    expect(page.controls).toHaveLength(59)
    expect(page.controls.map(c => c.label)).toContain('Btn C40')
    expect(page.controls.map(c => c.label)).toContain('Btn C59')
  })

  it('respects custom maxFilesPerPage', async () => {
    await write('app/routes/many.tsx', `
      import { C1 } from '../c/C1'
      import { C2 } from '../c/C2'
      import { C3 } from '../c/C3'
      export default () => <><C1 /><C2 /><C3 /></>
    `)
    await write('app/c/C1.tsx', 'export const C1 = () => <button>One</button>')
    await write('app/c/C2.tsx', 'export const C2 = () => <button>Two</button>')
    await write('app/c/C3.tsx', 'export const C3 = () => <button>Three</button>')

    const [page] = inspectApp([route('/many', 'app/routes/many.tsx')], dir, { maxFilesPerPage: 3 }).pages
    expect(page.files.map(rel)).toEqual(['app/routes/many.tsx', 'app/c/C1.tsx', 'app/c/C2.tsx'])
  })

  it('uses a custom ModuleResolver when provided', async () => {
    await write('app/routes/custom.tsx', 'export default () => <button>Root</button>')
    await write('app/c/Extra.tsx', 'export const Extra = () => <button>Injected</button>')

    const extraPath = path.join(dir, 'app/c/Extra.tsx')
    const [page] = inspectApp([route('/custom', 'app/routes/custom.tsx')], dir, {
      resolver: {
        resolveUiImports: file => (file.endsWith('custom.tsx') ? [extraPath] : []),
      },
    }).pages
    expect(page.controls.map(c => c.label)).toEqual(['Root', 'Injected'])
  })

  it('auto-detects UI library semantics from package.json', async () => {
    await write('package.json', JSON.stringify({ dependencies: { '@radix-ui/react-dropdown-menu': '^2.0.0' } }))
    await write('app/routes/menu.tsx', `
      export default () => (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>Account</DropdownMenu.Trigger>
          <DropdownMenu.Item>Profile</DropdownMenu.Item>
        </DropdownMenu.Root>
      )
    `)

    const [page] = inspectApp([route('/menu', 'app/routes/menu.tsx')], dir).pages
    expect(page.controls.map(c => ({ label: c.label, role: c.role }))).toEqual([
      { label: 'Account', role: 'button' },
      { label: 'Profile', role: 'menuitem' },
    ])
  })
})

describe('inspectApp API discovery', () => {
  it('walks non-JSX code imports from pages and shell and merges OpenAPI metadata', async () => {
    await write('src/api/auth.ts', `export const signOut = () => fetch('/api/auth/logout', { method: 'POST' })`)
    await write('src/api/projects.ts', `
      const API_BASE = '/api'
      export const listProjects = () => fetch(\`\${API_BASE}/projects\`)
      export const getProject = (projectId: string) => fetch(\`\${API_BASE}/projects/details/\${projectId}\`)
    `)
    await write('src/hooks/useProjects.ts', `
      import { listProjects, getProject } from '../api/projects'
      export function useProjects() { return { listProjects, getProject } }
    `)
    await write('src/components/Shell.tsx', `
      import { signOut } from '../api/auth'
      export const Shell = () => <nav><button onClick={signOut}>Log out</button></nav>
    `)
    await write('src/pages/Projects.tsx', `
      import { Shell } from '../components/Shell'
      import { useProjects } from '../hooks/useProjects'
      export default function Projects() { useProjects(); return <><Shell /><button>New</button></> }
    `)
    await write('src/pages/Settings.tsx', `
      import { Shell } from '../components/Shell'
      export default function Settings() { return <><Shell /><button>Save</button></> }
    `)
    await write('openapi.json', JSON.stringify({
      openapi: '3.0.3',
      paths: {
        '/api/projects': {
          get: {
            operationId: 'listProjects',
            summary: 'List every project',
            responses: { '200': { description: 'Array of projects' } },
          },
        },
      },
    }))

    const scan = inspectApp([
      route('/projects', 'src/pages/Projects.tsx'),
      route('/settings', 'src/pages/Settings.tsx'),
    ], dir)

    expect(scan.apis.map(a => ({
      method: a.method,
      url: a.url,
      pages: a.pages,
      description: a.description,
      pathParams: a.pathParams,
    }))).toEqual([
      { method: 'GET', url: '/api/projects', pages: ['/projects'], description: 'List every project', pathParams: [] },
      { method: 'GET', url: '/api/projects/details/{project_id}', pages: ['/projects'], description: undefined, pathParams: ['project_id'] },
      { method: 'POST', url: '/api/auth/logout', pages: [], description: undefined, pathParams: [] },
    ])
  })
})
