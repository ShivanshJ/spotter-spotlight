import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import { inspectPages, inspectShell, isResourceOnly } from './page-inspect'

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

describe('inspectPages', () => {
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

    const [billing] = inspectPages([route('/billing', 'app/routes/billing.tsx')], dir)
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
    const routes = inspectPages(['a', 'b', 'c', 'd'].map(n => route(`/${n}`, `app/routes/${n}.tsx`)), dir)
    expect(Object.keys(routes[0].selectors)).toEqual(['doAButton'])
  })

  it('flags resource routes', async () => {
    expect(isResourceOnly('export async function action({ request }) { return null }')).toBe(true)
    expect(isResourceOnly('export const loader = () => null')).toBe(true)
    expect(isResourceOnly('export const loader = () => null\nexport default function P() {}')).toBe(false)
    expect(isResourceOnly('export default function P() {}')).toBe(false)
  })
})

describe('inspectShell', () => {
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
    expect(inspectShell(routes(), dir)?.controls.map(c => [c.label, c.to])).toEqual([['Billing', '/billing'], ['Account', undefined]])
  })

  it('lists the pages that show the shell', () => {
    expect(inspectShell(routes(), dir)?.pages).toEqual(['/a', '/b', '/c', '/d', '/e'])
  })

  it('keeps shell controls out of the page controls', () => {
    const labels = inspectPages(routes(), dir).flatMap(r => r.controls.map(c => c.label))
    expect(labels).toEqual(['Do a', 'Do b', 'Do c', 'Do d', 'Do e', 'Sign in'])
  })

  it('returns null when no component is shared', () => {
    expect(inspectShell([route('/login', 'app/routes/login.tsx')], dir)).toBeNull()
  })
})
