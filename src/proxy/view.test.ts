import { describe, it, expect } from 'vitest'
import { buildView } from './view'
import { currentPathname, fillPattern, matchPattern, paramsFromPath } from '../graph/paths'
import type { Route, SpotterConfig } from '../types'

const route = (path: string, extra: Partial<Route> = {}): Route => ({ path, description: path, selectors: {}, ...extra })

const config: SpotterConfig = {
  version: '1',
  actions: [],
  mcpServers: [],
  routes: [
    route('/projects'),
    route('/projects/new'),
    route('/projects/:projectId', { reachableFrom: ['/projects'] }),
    route('/projects/:projectId/settings', { reachableFrom: ['/projects/:projectId'] }),
    route('/projects/:projectId/tasks/:taskId'),
    route('/docs/*'),
    route('/admin'),
    route('/paywall', { navigable: false }),
  ],
}

const paths = (url?: string, allow?: (r: Route) => boolean) => buildView(config, { url, allow }).config.routes.map(r => r.path)

describe('currentPathname', () => {
  it('reads the path from a full URL, a bare path, or a hash route', () => {
    expect(currentPathname('https://app.com/projects/42/?tab=1')).toBe('/projects/42')
    expect(currentPathname('/projects/42')).toBe('/projects/42')
    expect(currentPathname('https://app.com/#/projects/42?x=1')).toBe('/projects/42')
    expect(currentPathname('https://app.com/')).toBe('/')
    expect(currentPathname(undefined)).toBe('')
  })
})

describe('matchPattern', () => {
  it('extracts params and rejects mismatches', () => {
    expect(matchPattern('/projects/:projectId', '/projects/42')).toEqual({ projectId: '42' })
    expect(matchPattern('/projects/:projectId', '/projects/42/settings')).toBeNull()
    expect(matchPattern('/:lang?/about', '/about')).toEqual({})
    expect(matchPattern('/:lang?/about', '/fr/about')).toEqual({ lang: 'fr' })
    expect(matchPattern('/docs/*', '/docs/a/b')).toEqual({})
  })

  it('prefers the most specific route', () => {
    expect(paramsFromPath(config.routes.map(r => r.path), '/projects/new')).toEqual({})
    expect(paramsFromPath(config.routes.map(r => r.path), '/projects/42/tasks/7')).toEqual({ projectId: '42', taskId: '7' })
  })
})

describe('fillPattern', () => {
  it('fills by name, then by position after a matching static prefix', () => {
    expect(fillPattern('/projects/:projectId/settings', '/projects/42', { known: { projectId: '42' } })).toBe('/projects/42/settings')
    expect(fillPattern('/projects/:id/settings', '/projects/42/unknown-page', { known: {} })).toBe('/projects/42/settings')
  })

  it('does not fill when nothing on the current page says which record', () => {
    expect(fillPattern('/projects/:projectId/settings', '/teams/5', { known: {} })).toBeNull()
    expect(fillPattern('/:workspace/billing', '/settings', { known: {} })).toBeNull()
    expect(fillPattern('/docs/*', '/docs/a', { known: {} })).toBeNull()
  })

  it('does not treat a static page as a record id', () => {
    expect(fillPattern('/projects/:id/settings', '/projects/new', { known: {}, staticPaths: new Set(['/projects/new']) })).toBeNull()
  })

  it('drops an optional param it cannot fill', () => {
    expect(fillPattern('/:lang?/about', '/', { known: {} })).toBe('/about')
  })
})

describe('buildView', () => {
  it('leaves out dynamic routes when there is no page context', () => {
    expect(paths()).toEqual(['/projects', '/projects/new', '/admin'])
  })

  it('fills dynamic routes and their parents from the current page', () => {
    const view = buildView(config, { url: 'https://app.com/projects/42' })
    const settings = view.config.routes.find(r => r.path === '/projects/42/settings')
    expect(settings?.reachableFrom).toEqual(['/projects/42'])
    expect(view.patternOf.get('/projects/42/settings')).toBe('/projects/:projectId/settings')
    expect(paths('https://app.com/projects/42')).toEqual(['/projects', '/projects/new', '/projects/42', '/projects/42/settings', '/admin'])
  })

  it('applies the host filter to routes as written in the config', () => {
    const seen: string[] = []
    const allow = (r: Route) => { seen.push(r.path); return r.path !== '/admin' && r.path !== '/projects/:projectId/settings' }
    expect(paths('https://app.com/projects/42', allow)).toEqual(['/projects', '/projects/new', '/projects/42'])
    expect(seen).toContain('/projects/:projectId/settings')
  })

  it('never includes hidden routes', () => {
    expect(paths('https://app.com/paywall')).not.toContain('/paywall')
  })
})
