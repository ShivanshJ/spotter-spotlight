import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import { analyze, withoutSurfaceControls } from './analyze'
import { loadGraph } from '../../graph/load'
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

describe('analyze end-to-end API discovery', () => {
  let tmpDir: string

  async function write(rel: string, content: string) {
    await fsp.mkdir(path.dirname(path.join(tmpDir, rel)), { recursive: true })
    await fsp.writeFile(path.join(tmpDir, rel), content)
  }

  beforeEach(async () => { tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'spotter-analyze-')) })
  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('discovers APIs from source and --openapi, writes valid request actions, and prints API counts', async () => {
    await write('package.json', JSON.stringify({ dependencies: { 'react-router-dom': '^6.0.0' } }))
    await write('src/router.tsx', `
      import { createBrowserRouter } from 'react-router-dom'
      import Projects from './pages/Projects'
      export const router = createBrowserRouter([{ path: '/projects', element: <Projects /> }])
    `)
    await write('src/api/projects.ts', `
      export const listProjects = () => fetch('/api/projects')
      export const logout = () => fetch('/api/auth/logout', { method: 'POST' })
    `)
    await write('src/pages/Projects.tsx', `
      import { listProjects, logout } from '../api/projects'
      export default function Projects() {
        return <div><button onClick={listProjects}>Refresh</button><button onClick={logout}>Log out</button></div>
      }
    `)
    await write('specs/api.json', JSON.stringify({
      openapi: '3.0.3',
      paths: {
        '/api/projects': {
          get: {
            operationId: 'listProjects',
            summary: 'List all projects',
            responses: { '200': { description: 'Projects list' } },
          },
        },
      },
    }))

    const outputPath = path.join(tmpDir, 'spotter.config.json')
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation(msg => { logs.push(String(msg)) })

    await analyze({
      rootDir: tmpDir,
      outputPath,
      llmConfig: null,
      openapi: 'specs/api.json',
    })

    const graph = await loadGraph(outputPath)
    expect(graph.actions.map(a => ({ name: a.name, run: a.run, url: a.request?.url, after: a.request?.after }))).toEqual([
      { name: 'list_projects', run: 'request', url: '/api/projects', after: undefined },
      { name: 'sign_out', run: 'request', url: '/api/auth/logout', after: 'reload' },
    ])
    expect(logs.some(l => l.includes('2 API actions, 0 click actions, 0 form actions'))).toBe(true)
  })

  it('writes the HTML preview file when preview: true and logs its path', async () => {
    await write('package.json', JSON.stringify({ dependencies: { 'react-router-dom': '^6.0.0' } }))
    await write('src/router.tsx', `
      import { createBrowserRouter } from 'react-router-dom'
      import Projects from './pages/Projects'
      export const router = createBrowserRouter([{ path: '/projects', element: <Projects /> }])
    `)
    await write('src/pages/Projects.tsx', `
      export default function Projects() {
        return <div><button>Create</button></div>
      }
    `)

    const outputPath = path.join(tmpDir, 'spotter.config.json')
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation(msg => { logs.push(String(msg)) })

    await analyze({
      rootDir: tmpDir,
      outputPath,
      llmConfig: null,
      preview: true,
    })

    const previewPath = path.join(tmpDir, 'spotter-preview.html')
    const html = await fsp.readFile(previewPath, 'utf8')
    expect(html).toContain('<!doctype html>')
    expect(html).toContain('/projects')
    expect(html).toContain('Create')
    expect(logs.some(l => l.includes('✓ Preview written to') && l.includes('spotter-preview.html'))).toBe(true)
  })
})
