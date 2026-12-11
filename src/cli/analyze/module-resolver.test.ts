import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import { jsModuleResolver, parseImports } from './module-resolver'
import { SourceReader } from './page-inspect'

let dir: string

async function write(file: string, content: string) {
  await fsp.mkdir(path.dirname(path.join(dir, file)), { recursive: true })
  await fsp.writeFile(path.join(dir, file), content)
}

function resolve(entry: string): string[] {
  const reader = new SourceReader()
  return jsModuleResolver.resolveUiImports(path.join(dir, entry), dir, reader).map(f => path.relative(dir, f))
}

function resolveCode(entry: string): string[] {
  const reader = new SourceReader()
  return jsModuleResolver.resolveCodeImports!(path.join(dir, entry), dir, reader).map(f => path.relative(dir, f))
}

beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'spotter-resolver-')) })
afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }) })

describe('parseImports', () => {
  it('extracts named, aliased, default, namespace, side-effect, and dynamic imports', () => {
    const parsed = parseImports(`
      import { A, B as C, type Ignored } from './named'
      import Default from './def'
      import Default2, { D } from './both'
      import * as All from './ns'
      import './side-effect'
      const Lazy = () => import('./lazy')
      import type { OnlyType } from './types'
      import { type OnlyInlineType } from './inline-types'
    `)
    expect(parsed.map(p => [p.spec, p.symbols ? [...p.symbols] : null])).toEqual([
      ['./named', ['A', 'B']],
      ['./def', ['default']],
      ['./both', ['default', 'D']],
      ['./ns', null],
      ['./side-effect', null],
      ['./lazy', null],
    ])
  })
})

describe('jsModuleResolver', () => {
  it('resolves direct UI imports and skips non-UI utilities and node_modules', async () => {
    await write('src/Page.tsx', `
      import { Card } from './Card'
      import Footer from './Footer'
      import './Banner'
      const Lazy = () => import('./Modal')
      import { fmt } from './utils'
      import { Ext } from '../node_modules/pkg/Ext'
      export default () => <><Card /><Footer /></>
    `)
    await write('src/Card.tsx', 'export const Card = () => <div>Card</div>')
    await write('src/Footer.tsx', 'export default () => <footer>Footer</footer>')
    await write('src/Banner.tsx', 'export const Banner = () => <aside>Hi</aside>')
    await write('src/Modal.tsx', 'export default () => <dialog>M</dialog>')
    await write('src/utils.ts', 'export const fmt = (x: number) => String(x)')
    await write('node_modules/pkg/Ext.tsx', 'export const Ext = () => <button>Ext</button>')

    expect(resolve('src/Page.tsx')).toEqual([
      'src/Card.tsx',
      'src/Footer.tsx',
      'src/Banner.tsx',
      'src/Modal.tsx',
    ])
  })

  it('ignores imports the file never uses, such as a component in a commented-out tag', async () => {
    await write('src/Layout.tsx', `
      import { Navbar } from './Navbar'
      import { Sidebar } from './Sidebar'
      // import { Old } from './Old'
      export default () => <div>{/* <Navbar /> */}<Sidebar /></div>
    `)
    await write('src/Navbar.tsx', 'export const Navbar = () => <nav>N</nav>')
    await write('src/Sidebar.tsx', 'export const Sidebar = () => <aside>S</aside>')
    await write('src/Old.tsx', 'export const Old = () => <i>O</i>')

    expect(resolve('src/Layout.tsx')).toEqual(['src/Sidebar.tsx'])
  })

  it('follows named, aliased, and default-as-named barrel re-exports', async () => {
    await write('src/Page.tsx', `
      import { BillingModal, RenamedCard as Card, DefaultWidget } from './components'
      export default () => <><BillingModal /><Card /><DefaultWidget /></>
    `)
    await write('src/components/index.ts', `
      export { BillingModal } from './BillingModal'
      export { PlanCard as RenamedCard } from './PlanCard'
      export { default as DefaultWidget } from './Widget'
      export { Unrelated } from './Unrelated'
    `)
    await write('src/components/BillingModal.tsx', 'export const BillingModal = () => <button>Pay</button>')
    await write('src/components/PlanCard.tsx', 'export const PlanCard = () => <button>Plan</button>')
    await write('src/components/Widget.tsx', 'export default () => <button>Widget</button>')
    await write('src/components/Unrelated.tsx', 'export const Unrelated = () => <button>Nope</button>')

    expect(resolve('src/Page.tsx')).toEqual([
      'src/components/BillingModal.tsx',
      'src/components/PlanCard.tsx',
      'src/components/Widget.tsx',
    ])
  })

  it('does not match original name when a barrel re-exports under an alias', async () => {
    await write('src/Page.tsx', `
      import { PlanCard } from './components'
      export default () => <PlanCard />
    `)
    await write('src/components/index.ts', `export { PlanCard as RenamedCard } from './PlanCard'`)
    await write('src/components/PlanCard.tsx', 'export const PlanCard = () => <button>Plan</button>')

    expect(resolve('src/Page.tsx')).toEqual([])
  })

  it('scopes barrel following to imported symbols and skips export * when already satisfied', async () => {
    await write('src/Page.tsx', `
      import { BillingModal } from './components'
      export default () => <BillingModal />
    `)
    await write('src/components/index.ts', `
      export { BillingModal } from './BillingModal'
      export { OtherA } from './OtherA'
      export { OtherB } from './OtherB'
      export * from './extra'
    `)
    await write('src/components/BillingModal.tsx', 'export const BillingModal = () => <button>Pay</button>')
    await write('src/components/OtherA.tsx', 'export const OtherA = () => <button>A</button>')
    await write('src/components/OtherB.tsx', 'export const OtherB = () => <button>B</button>')
    await write('src/components/extra/index.ts', `export { ExtraModal } from './ExtraModal'`)
    await write('src/components/extra/ExtraModal.tsx', 'export const ExtraModal = () => <button>Extra</button>')

    expect(resolve('src/Page.tsx')).toEqual(['src/components/BillingModal.tsx'])
  })

  it('falls through to export * when a symbol is not explicitly named, still scoping downstream', async () => {
    await write('src/Page.tsx', `
      import { DeepModal } from './components'
      export default () => <DeepModal />
    `)
    await write('src/components/index.ts', `
      export { TopButton } from './TopButton'
      export * from './modals'
    `)
    await write('src/components/TopButton.tsx', 'export const TopButton = () => <button>Top</button>')
    await write('src/components/modals/index.ts', `
      export { DeepModal } from './DeepModal'
      export { UnusedModal } from './UnusedModal'
    `)
    await write('src/components/modals/DeepModal.tsx', 'export const DeepModal = () => <button>Deep</button>')
    await write('src/components/modals/UnusedModal.tsx', 'export const UnusedModal = () => <button>Unused</button>')

    expect(resolve('src/Page.tsx')).toEqual(['src/components/modals/DeepModal.tsx'])
  })

  it('follows all barrel re-exports for namespace and dynamic imports', async () => {
    await write('src/Page.tsx', `
      import * as UI from './components'
      export default () => <UI.A />
    `)
    await write('src/components/index.ts', `
      export { A } from './A'
      export * from './sub'
    `)
    await write('src/components/A.tsx', 'export const A = () => <button>A</button>')
    await write('src/components/sub/index.ts', `export { B } from './B'`)
    await write('src/components/sub/B.tsx', 'export const B = () => <button>B</button>')

    expect(resolve('src/Page.tsx')).toEqual(['src/components/A.tsx', 'src/components/sub/B.tsx'])
  })

  it('follows multi-hop barrels including tsx barrels and diamond re-exports', async () => {
    await write('src/Page.tsx', `
      import { Alpha, Beta } from './ui'
      export default () => <><Alpha /><Beta /></>
    `)
    await write('src/ui/index.tsx', `
      export { Alpha } from './left'
      export { Beta } from './right'
    `)
    await write('src/ui/left.ts', `export { Alpha } from './common'`)
    await write('src/ui/right.ts', `export { Beta } from './common'`)
    await write('src/ui/common.ts', `
      export { Alpha } from './Alpha'
      export { Beta } from './Beta'
      export { Gamma } from './Gamma'
    `)
    await write('src/ui/Alpha.tsx', 'export const Alpha = () => <button>Alpha</button>')
    await write('src/ui/Beta.tsx', 'export const Beta = () => <button>Beta</button>')
    await write('src/ui/Gamma.tsx', 'export const Gamma = () => <button>Gamma</button>')

    expect(resolve('src/Page.tsx')).toEqual(['src/ui/Alpha.tsx', 'src/ui/Beta.tsx'])
  })

  it('handles cyclic barrel re-exports without infinite loops', async () => {
    await write('src/Page.tsx', `
      import { Target, Missing } from './a'
      export default () => <Target />
    `)
    await write('src/a.ts', `
      export { Target } from './Target'
      export { X as Missing } from './b'
      export * from './b'
    `)
    await write('src/b.ts', `
      export { Missing as X } from './a'
      export * from './a'
    `)
    await write('src/Target.tsx', 'export const Target = () => <button>Target</button>')

    expect(resolve('src/Page.tsx')).toEqual(['src/Target.tsx'])
  })

  it('resolveCodeImports follows non-JSX .ts/.js/.mjs/.vue modules and skips assets, types, and node_modules', async () => {
    await write('src/Page.tsx', `
      import { listProjects } from './api/projects'
      import { useProjects } from './hooks/useProjects'
      import { helper } from './services/helper.mjs'
      import Panel from './Panel.vue'
      import './styles.css'
      import data from './data.json'
      import type { Project } from './types'
      import { ext } from '../node_modules/pkg/index'
      export default () => <div onClick={() => [listProjects, useProjects, helper, Panel, data, ext]} />
    `)
    await write('src/api/projects.ts', `export const listProjects = () => fetch('/api/projects')`)
    await write('src/hooks/useProjects.js', `export function useProjects() { return [] }`)
    await write('src/services/helper.mjs', `export const helper = () => 1`)
    await write('src/Panel.vue', `<template><div>Panel</div></template>`)
    await write('src/styles.css', `.a { color: red; }`)
    await write('src/data.json', `{}`)
    await write('src/types.ts', `export type Project = { id: string }`)
    await write('node_modules/pkg/index.js', `export const ext = 1`)

    expect(resolveCode('src/Page.tsx')).toEqual([
      'src/api/projects.ts',
      'src/hooks/useProjects.js',
      'src/services/helper.mjs',
      'src/Panel.vue',
    ])
  })

  it('resolveCodeImports follows barrel re-exports to API modules while keeping mixed barrels', async () => {
    await write('src/Page.tsx', `
      import { getProject } from './api'
      import { logout } from './auth'
      export default () => <div onClick={() => [getProject, logout]} />
    `)
    await write('src/api/index.ts', `
      export { getProject } from './projects'
      export { unused } from './other'
    `)
    await write('src/api/projects.ts', `export const getProject = (id: string) => fetch('/api/projects/' + id)`)
    await write('src/api/other.ts', `export const unused = () => fetch('/api/other')`)
    await write('src/auth/index.ts', `
      export const API_BASE = '/api'
      export { logout } from './logout'
    `)
    await write('src/auth/logout.ts', `export const logout = () => fetch('/api/auth/logout', { method: 'POST' })`)

    expect(resolveCode('src/Page.tsx')).toEqual([
      'src/api/projects.ts',
      'src/auth/index.ts',
      'src/auth/logout.ts',
    ])
  })
})
