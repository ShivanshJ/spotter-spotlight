import { SpanStatusCode, trace, type Attributes, type Span } from '@opentelemetry/api'

// Spans are no-ops until the host app registers an OpenTelemetry SDK (Sentry does this for you).
const tracer = trace.getTracer('spotter-sdk')

// Prompts and replies carry the user's page content, so they are only recorded on request.
export const traceContent = (): boolean => process.env.SPOTTER_TRACE_CONTENT === '1'

// The request's input and the reply the widget got, on the active request span.
export function recordExchange(input: string, output: unknown): void {
  if (traceContent()) trace.getActiveSpan()?.setAttributes({ 'spotter.input': input, 'spotter.output': JSON.stringify(output) })
}

export async function withSpan<T>(name: string, attributes: Attributes, run: (span: Span) => Promise<T>): Promise<T> {
  return tracer.startActiveSpan(name, { attributes }, async span => {
    try {
      return await run(span)
    } catch (err) {
      span.recordException(err as Error)
      span.setStatus({ code: SpanStatusCode.ERROR })
      throw err
    } finally {
      span.end()
    }
  })
}
