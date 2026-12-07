import { describe, it, expect } from 'vitest'
import { parseGraph } from './load'

describe('parseGraph', () => {
  it('parses a graph and fills defaults', () => {
    expect(parseGraph({ version: '1', pages: [{ path: '/' }] })).toEqual({ version: '1', pages: [{ path: '/' }], surfaces: [], actions: [] })
  })

  it('parses a surface source file and rejects a source that is not an object', () => {
    const surface = (source: unknown) => ({ version: '1', pages: [], surfaces: [{ id: 'left_nav', source, elements: [] }] })
    expect(parseGraph(surface({ file: 'src/LeftNav.tsx' })).surfaces[0].source).toEqual({ file: 'src/LeftNav.tsx' })
    expect(() => parseGraph(surface('src/LeftNav.tsx'))).toThrow()
  })

  it('keeps fields it does not know', () => {
    const graph = parseGraph({ version: '1', 'x-team': 'a', pages: [{ path: '/', 'x-owner': 'b', elements: [{ id: 'e', label: 'E', 'x-k': 1 }] }] }) as unknown as Record<string, unknown> & { pages: Record<string, unknown>[] }
    expect(graph['x-team']).toBe('a')
    expect(graph.pages[0]['x-owner']).toBe('b')
    expect((graph.pages[0].elements as Record<string, unknown>[])[0]['x-k']).toBe(1)
  })

  it('rejects other versions and non-objects', () => {
    expect(() => parseGraph({ version: '2', pages: [] })).toThrow('Unsupported graph version "2"')
    expect(() => parseGraph({ version: 1, pages: [] })).toThrow('Unsupported graph version 1')
    expect(() => parseGraph({ pages: [] })).toThrow('Unsupported graph version (none)')
    expect(() => parseGraph(null)).toThrow()
  })

  it('rejects a parent cycle, naming its paths in walk order from the first page on it', () => {
    const pages = (...list: [string, string?][]) => ({ version: '1', pages: list.map(([path, parent]) => ({ path, ...(parent ? { parent } : {}) })) })
    expect(() => parseGraph(pages(['/a', '/b'], ['/b', '/a']))).toThrow('Parent cycle: /a → /b → /a')
    expect(() => parseGraph(pages(['/c', '/c']))).toThrow('Parent cycle: /c → /c')
    expect(() => parseGraph(pages(['/x', '/a'], ['/b', '/a'], ['/a', '/b']))).toThrow('Parent cycle: /b → /a → /b')
  })

  it('rejects a click action without an element', () => {
    const graph = { version: '1', pages: [], actions: [{ name: 'log_out', description: 'Log out', run: 'click' }] }
    expect(() => parseGraph(graph)).toThrow('Action log_out: run "click" needs an element')
  })

  it.each([
    [{ params: {} }, 'Action add_rule: run "form" needs an element'],
    [{ element: 'save', params: { name: { type: 'string' } } }, 'Action add_rule: param name needs an element'],
  ])('rejects a form action without its submit or field element', (fields, message) => {
    const graph = { version: '1', pages: [], actions: [{ name: 'add_rule', description: 'Add a rule', run: 'form', ...fields }] }
    expect(() => parseGraph(graph)).toThrow(message)
  })

  it('rejects an unknown run kind', () => {
    const graph = { version: '1', pages: [], actions: [{ name: 'a', description: 'A', run: 'submit' }] }
    expect(() => parseGraph(graph)).toThrow()
  })

  it('parses a request action and validates its request spec', () => {
    const graph = parseGraph({
      version: '1',
      app: { name: 'Acme', apiBaseUrl: 'https://api.acme.com' },
      pages: [{ path: '/projects/:projectId' }],
      actions: [{
        name: 'get_project_details',
        description: 'Get details for a project',
        run: 'request',
        readOnly: true,
        returns: 'Project details',
        page: '/projects/:projectId',
        params: { project_id: { type: 'string' } },
        required: ['project_id'],
        request: { method: 'GET', url: '/api/projects/details/{project_id}' },
      }],
    })
    expect(graph.actions[0].request?.url).toBe('/api/projects/details/{project_id}')
    expect(graph.app?.apiBaseUrl).toBe('https://api.acme.com')
  })

  it.each([
    [{}, 'Action a: run "request" needs a request'],
    [{ request: { method: 'GET', url: '/api/../secret' } }, 'Action a: request url cannot contain ".."'],
    [{ request: { method: 'GET', url: '/api/projects/{project_id}' } }, 'Action a: request url param project_id is not in params'],
    [{ request: { method: 'GET', url: '/api/projects', query: { q: 'missing' } } }, 'Action a: request param missing is not in params'],
  ])('rejects invalid request action config', (fields, message) => {
    const graph = { version: '1', pages: [], actions: [{ name: 'a', description: 'A', run: 'request', ...fields }] }
    expect(() => parseGraph(graph)).toThrow(message)
  })

  it('rejects an invalid request after target at schema level', () => {
    const graph = {
      version: '1',
      pages: [],
      actions: [{ name: 'a', description: 'A', run: 'request', request: { method: 'POST', url: '/api/logout', after: '//evil.com' } }],
    }
    expect(() => parseGraph(graph)).toThrow()
  })

  it('allows a parent that names no page and a chain that ends', () => {
    expect(() => parseGraph({ version: '1', pages: [{ path: '/a', parent: '/gone' }, { path: '/b', parent: '/a' }] })).not.toThrow()
  })

  it('rejects an empty enum', () => {
    const graph = { version: '1', pages: [], actions: [{ name: 'a', description: 'A', params: { p: { enum: [] } } }] }
    expect(() => parseGraph(graph)).toThrow()
  })

  it('rejects identifiers, roles and paths that could break a printed line', () => {
    const page = (extra: object) => ({ version: '1', pages: [{ path: '/a', ...extra }] })
    expect(() => parseGraph(page({ elements: [{ id: 'a b', label: 'A' }] }))).toThrow()
    expect(() => parseGraph(page({ elements: [{ id: 'a', label: 'A', role: 'Button' }] }))).toThrow()
    expect(() => parseGraph(page({ parent: '/a b' }))).toThrow()
    expect(() => parseGraph({ version: '1', pages: [{ path: 'a' }] })).toThrow()
    expect(() => parseGraph({ version: '1', pages: [{ path: '//evil.com' }] })).toThrow()
    expect(() => parseGraph({ version: '1', pages: [{ path: '/\\evil.com' }] })).toThrow()
    expect(() => parseGraph({ version: '1', pages: [{ path: '/a\u007f' }] })).toThrow()
    expect(() => parseGraph({ version: '1', pages: [{ path: '/a"b' }] })).toThrow()
    expect(() => parseGraph(page({ elements: [{ id: 'a', label: 'A', to: 'javascript:alert(1)' }] }))).toThrow()
    expect(() => parseGraph(page({ elements: [{ id: 'a', label: 'A', to: '/b\nc' }] }))).toThrow()
  })
})
