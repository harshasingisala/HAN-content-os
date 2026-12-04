import { z } from 'zod'

export const providerName = z.enum([
  'drive', 'instagram', 'facebook', 'linkedin', 'youtube', 'openai', 'gemini', 'anthropic', 'n8n',
])
export type ProviderName = z.infer<typeof providerName>
export type Capability = 'read_files' | 'import_files' | 'publish' | 'post_metrics' |
  'account_metrics' | 'generate' | 'deliver_webhook'

const expectedCapabilities: Record<ProviderName, readonly Capability[]> = {
  drive: ['read_files', 'import_files'],
  instagram: ['publish', 'post_metrics', 'account_metrics'],
  facebook: ['publish', 'post_metrics', 'account_metrics'],
  linkedin: ['publish', 'post_metrics', 'account_metrics'],
  youtube: ['publish', 'post_metrics', 'account_metrics'],
  openai: ['generate'],
  gemini: ['generate'],
  anthropic: ['generate'],
  n8n: ['deliver_webhook'],
}

export type CapabilityStatus = 'not_implemented' | 'awaiting_authorization' | 'restricted' | 'available'
export type IntegrationContext = {
  connectionId: string
  organizationId: string
  clientId: string
}
export type ProviderFailure = {
  status: 'retry' | 'blocked' | 'dead'
  code: string
  retryAfterSeconds?: number
}
export type HealthResult = { status: 'succeeded'; code: 'provider_verified' } | ProviderFailure

export interface ProviderAdapter {
  provider: ProviderName
  apiVersion: string
  capabilities: Partial<Record<Capability, Exclude<CapabilityStatus, 'available'>>>
  check(context: IntegrationContext, signal: AbortSignal): Promise<HealthResult>
}

export class ProviderRegistry {
  private readonly adapters: Map<ProviderName, ProviderAdapter>

  constructor(adapters: readonly ProviderAdapter[] = []) {
    this.adapters = new Map()
    for (const adapter of adapters) {
      if (this.adapters.has(adapter.provider)) throw new Error('Duplicate provider adapter')
      this.adapters.set(adapter.provider, adapter)
    }
  }

  get(provider: ProviderName): ProviderAdapter | undefined {
    return this.adapters.get(provider)
  }

  list() {
    return providerName.options.map(provider => {
      const adapter = this.get(provider)
      return {
        provider,
        apiVersion: adapter?.apiVersion ?? null,
        capabilities: expectedCapabilities[provider].map(capability => ({
          capability,
          status: adapter?.capabilities[capability] ?? 'not_implemented',
        })),
      }
    })
  }
}
