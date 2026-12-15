import { context, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadConformanceGraph } from './test-helpers/conformance'
import { createDevProxy } from './proxy/index'

const exporter = new InMemorySpanExporter()
const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] })

const reply = {
  choices: [{ message: { content: '{"type":"go","page":"/settings/billing"}' } }],
  usage: { prompt_tokens: 100, completion_tokens: 15 },
}
const client = { chat: { completions: { create: vi.fn().mockResolvedValue(reply) } } }

async function askProxy() {
  const res = { json: vi.fn(), status: vi.fn().mockReturnThis() }
  await createDevProxy({ config: loadConformanceGraph(), llm: { apiKey: 'test', model: 'm', client } })(
    { body: { query: 'billing', url: 'https://app.com/projects' } },
    res,
  )
}

describe('tracing', () => {
  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
    trace.setGlobalTracerProvider(provider)
  })
  afterAll(() => provider.shutdown())
  beforeEach(() => exporter.reset())

  it('nests the model call under the request span and records token usage', async () => {
    await askProxy()
    const spans = exporter.getFinishedSpans()
    const request = spans.find(span => span.name === 'spotter.query')
    const chat = spans.find(span => span.name === 'chat m')
    expect(chat?.parentSpanContext?.spanId).toBe(request?.spanContext().spanId)
    expect(chat?.attributes).toMatchObject({ 'gen_ai.usage.input_tokens': 100, 'gen_ai.usage.output_tokens': 15 })
    expect(request?.attributes['spotter.response_type']).toBe('navigate')
  })

  it('records how much of the map the retrieval span sent', async () => {
    await askProxy()
    const spans = exporter.getFinishedSpans()
    const request = spans.find(span => span.name === 'spotter.query')
    const retrieve = spans.find(span => span.name === 'spotter.retrieve')
    expect(retrieve?.parentSpanContext?.spanId).toBe(request?.spanContext().spanId)
    expect(retrieve?.attributes['spotter.map.pages']).toBeLessThanOrEqual(Number(retrieve?.attributes['spotter.map.pages_total']))
    expect(Number(retrieve?.attributes['spotter.prompt.chars'])).toBeGreaterThan(0)
  })

  it('flags truncated page content on the dom_step span', async () => {
    const res = { json: vi.fn(), status: vi.fn().mockReturnThis() }
    const state = { title: '', header: '', content: 'x'.repeat(30_000), footer: '' }
    await createDevProxy({ config: loadConformanceGraph(), llm: { apiKey: 'test', model: 'm', client } })(
      { body: { type: 'dom_step', goal: 'g', url: 'https://a.com', mode: 'do', state } },
      res,
    )
    const span = exporter.getFinishedSpans().find(s => s.name === 'spotter.dom_step')
    expect(span?.attributes).toMatchObject({ 'spotter.dom.content_chars': 24_000, 'spotter.dom.truncated': true })
  })

  it('keeps prompts and replies out of spans unless SPOTTER_TRACE_CONTENT is set', async () => {
    await askProxy()
    expect(exporter.getFinishedSpans().find(span => span.name === 'chat m')?.attributes).not.toHaveProperty('gen_ai.input.messages')
    vi.stubEnv('SPOTTER_TRACE_CONTENT', '1')
    exporter.reset()
    await askProxy()
    vi.unstubAllEnvs()
    const spans = exporter.getFinishedSpans()
    expect(spans.find(span => span.name === 'chat m')?.attributes).toHaveProperty('gen_ai.input.messages')
    expect(spans.find(span => span.name === 'spotter.query')?.attributes).toMatchObject({
      'spotter.input': 'billing',
      'spotter.output': expect.stringContaining('/settings/billing'),
    })
  })
})
