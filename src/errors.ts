type ProviderErrorBody = { metadata?: { provider_name?: unknown; raw?: unknown } }

function providerDetail(err: Error): string {
  const body = (err as { error?: unknown }).error
  const metadata = body && typeof body === 'object' ? (body as ProviderErrorBody).metadata : undefined
  if (!metadata) return ''
  const raw = typeof metadata.raw === 'string' ? metadata.raw : JSON.stringify(metadata.raw ?? '')
  const provider = typeof metadata.provider_name === 'string' ? `${metadata.provider_name}: ` : ''
  return raw ? ` [${provider}${raw.slice(0, 300)}]` : ''
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message + providerDetail(err) : String(err)
}
