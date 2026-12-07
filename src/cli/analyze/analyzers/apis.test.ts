import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fsp from 'fs/promises'
import os from 'os'
import path from 'path'
import {
  dedupeApiCandidates,
  extractApiCallsFromSource,
  extractBackendRoutes,
  extractOpenApiCandidates,
  type ApiCandidate,
} from './apis'

let dir: string

async function write(file: string, content: string) {
  await fsp.mkdir(path.dirname(path.join(dir, file)), { recursive: true })
  await fsp.writeFile(path.join(dir, file), content)
}

beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'spotter-apis-')) })
afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }) })

describe('extractApiCallsFromSource', () => {
  it('extracts fetch calls with base URL constants, template params, methods, and JSON body keys', () => {
    const src = `
      const API_BASE = '/api'
      export async function listProjects(search: string) {
        return fetch(\`\${API_BASE}/projects?search=\${encodeURIComponent(search)}\`)
      }
      export async function getProject(projectId: string) {
        return fetch(\`\${API_BASE}/projects/details/\${projectId}\`)
      }
      export async function updatePrefs(theme: string, compact: boolean) {
        return fetch(\`\${API_BASE}/preferences\`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ theme, compactMode: compact }),
        })
      }
      export async function logout() {
        return fetch('/api/auth/logout', { method: 'POST' })
      }
    `
    const found = extractApiCallsFromSource(src, '/app/src/api/projects.ts')
    expect(found.map(c => ({
      method: c.method,
      url: c.url,
      pathParams: c.pathParams,
      queryParams: c.queryParams,
      bodyParams: c.bodyParams,
    }))).toEqual([
      { method: 'GET', url: '/api/projects', pathParams: [], queryParams: ['search'], bodyParams: [] },
      { method: 'GET', url: '/api/projects/details/{project_id}', pathParams: ['project_id'], queryParams: [], bodyParams: [] },
      { method: 'PATCH', url: '/api/preferences', pathParams: [], queryParams: [], bodyParams: ['theme', 'compactMode'] },
      { method: 'POST', url: '/api/auth/logout', pathParams: [], queryParams: [], bodyParams: [] },
    ])
    expect(found[0].snippet).toContain('listProjects')
  })

  it('extracts axios and HTTP client method calls with baseURL prepending and generic type args', () => {
    const src = `
      import axios from 'axios'
      const api = axios.create({ baseURL: '/api/v2' })
      export const getClients = (status: string) => api.get<Client[]>('/clients', { params: { status, page: 1 } })
      export const createClient = (name: string) => api.post('/clients', { name, active: true })
      export const patchClient = (client: { id: string }, name: string) => api.patch(\`/clients/\${client.id}\`, { name })
      export const deleteClient = (id: string) => axios.delete(\`/api/v2/clients/\${id}\`)
    `
    const found = extractApiCallsFromSource(src, '/app/src/api/clients.ts')
    expect(found.map(c => ({
      method: c.method,
      url: c.url,
      pathParams: c.pathParams,
      queryParams: c.queryParams,
      bodyParams: c.bodyParams,
    }))).toEqual([
      { method: 'GET', url: '/api/v2/clients', pathParams: [], queryParams: ['status', 'page'], bodyParams: [] },
      { method: 'POST', url: '/api/v2/clients', pathParams: [], queryParams: [], bodyParams: ['name', 'active'] },
      { method: 'PATCH', url: '/api/v2/clients/{client_id}', pathParams: ['client_id'], queryParams: [], bodyParams: ['name'] },
      { method: 'DELETE', url: '/api/v2/clients/{id}', pathParams: ['id'], queryParams: [], bodyParams: [] },
    ])
  })

  it('skips external URLs, static assets, and non-HTTP .get/.delete calls like Map and URLSearchParams', () => {
    const src = `
      const map = new Map<string, string>()
      map.get('/users')
      const searchParams = new URLSearchParams()
      searchParams.get('/api/fake')
      searchParams.delete('/api/fake')
      fetch('https://fonts.googleapis.com/css2?family=Inter')
      fetch('http://example.com/api/external')
      fetch('/assets/logo.svg')
      fetch(\`\${window.location.origin}/api/me\`)
    `
    const found = extractApiCallsFromSource(src, '/app/src/util.ts')
    expect(found.map(c => [c.method, c.url])).toEqual([['GET', '/api/me']])
  })

  it('normalizes :param segments and string concatenation URLs', () => {
    const src = `
      const BASE_URL = '/api'
      fetch(BASE_URL + '/teams/' + teamId + '/members')
      http.delete('/api/teams/:teamId/members/:memberId')
    `
    const found = extractApiCallsFromSource(src, '/app/src/teams.ts')
    expect(found.map(c => ({ method: c.method, url: c.url, pathParams: c.pathParams }))).toEqual([
      { method: 'GET', url: '/api/teams/{team_id}/members', pathParams: ['team_id'] },
      { method: 'DELETE', url: '/api/teams/{team_id}/members/{member_id}', pathParams: ['team_id', 'member_id'] },
    ])
  })
})

describe('extractOpenApiCandidates', () => {
  it('auto-detects OpenAPI 3.x JSON and extracts paths, params, enums, required, descriptions, and returns', async () => {
    await write('openapi.json', JSON.stringify({
      openapi: '3.0.3',
      servers: [{ url: '/api' }],
      components: {
        schemas: {
          Project: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              status: { type: 'string' },
            },
          },
        },
      },
      paths: {
        '/projects': {
          get: {
            operationId: 'listProjects',
            summary: 'List all projects',
            parameters: [
              { name: 'status', in: 'query', description: 'Filter by status', schema: { type: 'string', enum: ['active', 'archived'] } },
            ],
            responses: {
              '200': {
                description: 'Project list',
                content: {
                  'application/json': {
                    schema: { type: 'array', items: { $ref: '#/components/schemas/Project' } },
                  },
                },
              },
            },
          },
          post: {
            operationId: 'createProject',
            summary: 'Create a project',
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['name'],
                    properties: {
                      name: { type: 'string', description: 'Project name' },
                      budget: { type: 'integer' },
                    },
                  },
                },
              },
            },
            responses: { '201': { description: 'Created' } },
          },
        },
        '/projects/{projectId}': {
          get: {
            operationId: 'getProject',
            parameters: [{ name: 'projectId', in: 'path', required: true, schema: { type: 'string' } }],
            responses: {
              '200': {
                description: 'Project details',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/Project' } } },
              },
            },
          },
        },
      },
    }))

    const found = extractOpenApiCandidates(dir)
    expect(found).toHaveLength(3)
    expect(found[0]).toMatchObject({
      method: 'GET',
      url: '/api/projects',
      operationId: 'listProjects',
      description: 'List all projects',
      queryParams: ['status'],
      paramDetails: { status: { type: 'string', enum: ['active', 'archived'], description: 'Filter by status' } },
      returns: 'Project list (Array of items with id, name, status)',
    })
    expect(found[1]).toMatchObject({
      method: 'POST',
      url: '/api/projects',
      bodyParams: ['name', 'budget'],
      required: ['name'],
      paramDetails: {
        name: { type: 'string', description: 'Project name' },
        budget: { type: 'number' },
      },
    })
    expect(found[2]).toMatchObject({
      method: 'GET',
      url: '/api/projects/{project_id}',
      pathParams: ['project_id'],
      required: ['project_id'],
      returns: 'Project details (Object with id, name, status)',
    })
  })

  it('reads Swagger 2.0 from an explicit --openapi path', async () => {
    await write('spec/custom-swagger.json', JSON.stringify({
      swagger: '2.0',
      basePath: '/api/v1',
      paths: {
        '/preferences': {
          patch: {
            operationId: 'updatePreferences',
            summary: 'Update user preferences',
            parameters: [{
              name: 'body',
              in: 'body',
              schema: {
                type: 'object',
                required: ['theme'],
                properties: { theme: { type: 'string', enum: ['light', 'dark'] } },
              },
            }],
            responses: { '200': { description: 'Updated' } },
          },
        },
      },
    }))

    const found = extractOpenApiCandidates(dir, 'spec/custom-swagger.json')
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      method: 'PATCH',
      url: '/api/v1/preferences',
      bodyParams: ['theme'],
      required: ['theme'],
      paramDetails: { theme: { type: 'string', enum: ['light', 'dark'] } },
    })
  })
})

describe('extractBackendRoutes', () => {
  it('extracts Next.js App Router API routes and Express/Fastify/Hono routes', async () => {
    await write('app/api/projects/[projectId]/route.ts', `
      export async function GET(req: Request) {
        const search = new URL(req.url).searchParams.get('include')
        return Response.json({ ok: true, search })
      }
      export const DELETE = async () => Response.json({ deleted: true })
    `)
    await write('server/routes.ts', `
      app.get('/api/clients', (req, res) => {
        const { active } = req.query
        res.json([])
      })
      router.post('/api/auth/logout', (req, res) => res.json({ ok: true }))
      router.patch('/api/projects/:projectId', (req, res) => {
        const { name, status } = req.body
        res.json({ name, status })
      })
    `)

    const found = extractBackendRoutes(dir)
    expect(found.map(c => ({
      method: c.method,
      url: c.url,
      pathParams: c.pathParams,
      queryParams: c.queryParams,
      bodyParams: c.bodyParams,
    }))).toEqual([
      { method: 'GET', url: '/api/projects/{project_id}', pathParams: ['project_id'], queryParams: ['include'], bodyParams: [] },
      { method: 'DELETE', url: '/api/projects/{project_id}', pathParams: ['project_id'], queryParams: [], bodyParams: [] },
      { method: 'GET', url: '/api/clients', pathParams: [], queryParams: ['active'], bodyParams: [] },
      { method: 'POST', url: '/api/auth/logout', pathParams: [], queryParams: [], bodyParams: [] },
      { method: 'PATCH', url: '/api/projects/{project_id}', pathParams: ['project_id'], queryParams: [], bodyParams: ['name', 'status'] },
    ])
  })
})

describe('dedupeApiCandidates', () => {
  it('merges pages and params and prefers OpenAPI metadata over frontend calls', () => {
    const frontend: ApiCandidate = {
      method: 'GET',
      url: '/api/projects/{id}',
      pathParams: ['id'],
      queryParams: ['search'],
      bodyParams: [],
      pages: ['/projects'],
      sourceFile: '/app/src/api/projects.ts',
      snippet: 'fetch(`/api/projects/${id}`)',
    }
    const openapi: ApiCandidate = {
      method: 'GET',
      url: '/api/projects/{project_id}',
      pathParams: ['project_id'],
      queryParams: [],
      bodyParams: [],
      paramDetails: { project_id: { type: 'string', description: 'Project ID' } },
      required: ['project_id'],
      description: 'Fetch project details',
      returns: 'Object with id, name, owner',
      operationId: 'getProject',
      pages: [],
      sourceFile: '/app/openapi.json',
    }

    const [merged] = dedupeApiCandidates([frontend, openapi])
    expect(merged).toEqual({
      method: 'GET',
      url: '/api/projects/{project_id}',
      pathParams: ['project_id'],
      queryParams: ['search'],
      bodyParams: [],
      paramDetails: { project_id: { type: 'string', description: 'Project ID' } },
      required: ['project_id'],
      description: 'Fetch project details',
      returns: 'Object with id, name, owner',
      operationId: 'getProject',
      pages: ['/projects'],
      sourceFile: '/app/openapi.json',
      snippet: 'fetch(`/api/projects/${id}`)',
    })
  })
})
