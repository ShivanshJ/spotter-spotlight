import { describe, it, expect } from 'vitest'
import { withoutShellControls } from './analyze'
import type { InspectedRoute } from './page-inspect'
import type { Control } from './analyzers/extract'

const menu: Control = { key: 'openMenu', selector: 'role=button[name="Menu"]', label: 'Menu', role: 'button' }
const pay: Control = { key: 'payButton', selector: 'role=button[name="Pay"]', label: 'Pay', role: 'button' }

const page = (controls: Control[]): InspectedRoute =>
  ({ path: '/billing', componentFile: '/app/billing.tsx', files: [], controls, selectors: {}, resourceOnly: false })

describe('withoutShellControls', () => {
  it('drops a page control the shell already has', () => {
    const [billing] = withoutShellControls([page([{ ...menu, key: 'menu' }, pay])], { controls: [menu], pages: ['/billing'], files: [] })
    expect(billing.controls).toEqual([pay])
  })

  it('leaves pages alone without a shell', () => {
    const pages = [page([menu, pay])]
    expect(withoutShellControls(pages, null)).toBe(pages)
  })
})
