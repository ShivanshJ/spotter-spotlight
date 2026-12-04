import { describe, it, expect } from 'vitest'
import { respond, MODEL_FAILED } from './respond'
import { buildView, type View } from './view'
import { parseGraph } from '../graph/load'
import { loadConformanceGraph } from '../test-helpers/conformance'

const go = (page: string, element: string) => ({ type: 'go' as const, page, element })
const respondIn = (view: View, decision: ReturnType<typeof go>) => respond(decision, { view, query: 'x', actions: [], fileActions: [] })

describe('respond', () => {
  it('turns a failed model call into an error with the cause', () => {
    const view = buildView(parseGraph({ version: '1', pages: [] }), {})
    expect(respond({ type: 'failed', error: '400 bad' }, { view, query: 'x', actions: [], fileActions: [] }))
      .toEqual({ response: { type: 'error', message: MODEL_FAILED }, error: '400 bad' })
  })
  it('navigates as usual when the user is on a page the view leaves out', () => {
    const options = { url: 'https://app.com/alerts', allow: (p: { path: string }) => p.path !== '/alerts' }
    const responded = respondIn(buildView(loadConformanceGraph(), options), go('/reports', 'add_rule_button'))
    expect(responded).toMatchObject({ routePath: '/reports', response: { path: '/reports', message: 'Taking you to Reports.' } })
  })
  it('navigates as usual when the in-place control shares its id with another control on the page', () => {
    const graph = parseGraph({
      version: '1',
      pages: [
        { path: '/a', elements: [{ id: 'add', label: 'Something else', role: 'button' }] },
        { path: '/b', elements: [{ id: 'add', label: 'Add', role: 'button' }] },
      ],
      surfaces: [{ id: 'shell', elements: [{ id: 'add', label: 'Add', role: 'button' }] }],
    })
    const responded = respondIn(buildView(graph, { url: 'https://app.com/a' }), go('/b', 'add'))
    expect(responded).toMatchObject({ routePath: '/b', response: { path: '/b', message: 'Taking you to B.' } })
  })
  describe('with a message from the model', () => {
    const graph = parseGraph({
      version: '1',
      pages: [{ path: '/rules', elements: [{ id: 'add', label: 'Add Rule', role: 'button', selector: '#add' }] }],
    })
    const view = buildView(graph, { url: 'https://app.com/rules' })
    const said = (decision: object) => respond({ type: 'go', page: '/rules', ...decision }, { view, query: 'x', actions: [], fileActions: [] })

    it('says it instead of the fixed text', () => {
      expect(said({ element: 'add', message: "You're on Rules. Add Rule is in the toolbar." }))
        .toMatchObject({ response: { type: 'navigate', message: "You're on Rules. Add Rule is in the toolbar." } })
    })
    it('keeps the fixed text when the control it describes is not in the map', () => {
      expect(said({ element: 'made_up', message: 'Add Rule is highlighted.' }))
        .toMatchObject({ response: { message: "You're already on Rules." } })
    })
  })
})
