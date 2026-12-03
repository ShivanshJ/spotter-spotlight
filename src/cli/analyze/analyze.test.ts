import { describe, it, expect } from 'vitest'
import { withoutSurfaceControls } from './analyze'
import type { InspectedRoute } from './page-inspect'
import type { Control } from './analyzers/extract'

const menu: Control = { key: 'openMenu', selector: 'role=button[name="Menu"]', label: 'Menu', role: 'button' }
const pay: Control = { key: 'payButton', selector: 'role=button[name="Pay"]', label: 'Pay', role: 'button' }

const page = (controls: Control[], path = '/billing'): InspectedRoute =>
  ({ path, componentFile: `/app${path}.tsx`, files: [], controls, selectors: {}, resourceOnly: false, forms: [] })

describe('withoutSurfaceControls', () => {
  it('drops a page control the shell already has', () => {
    const [billing] = withoutSurfaceControls([page([{ ...menu, key: 'menu' }, pay])], [{ controls: [menu], pages: ['/billing'], files: [] }])
    expect(billing.controls).toEqual([pay])
  })

  it('drops a shared surface control only on the pages that show it', () => {
    const shared = { controls: [pay], pages: ['/billing'], files: [], main: '/app/PayBar.tsx' }
    const pages = withoutSurfaceControls([page([pay]), page([pay], '/team')], [shared])
    expect(pages.map(p => p.controls)).toEqual([[], [pay]])
  })

  it('leaves pages alone without surfaces', () => {
    const pages = [page([menu, pay])]
    expect(withoutSurfaceControls(pages, [])).toBe(pages)
  })
})
