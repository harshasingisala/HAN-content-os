import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { IntegrationContext, ProviderName } from './providers.ts'

type CredentialContext = IntegrationContext & { provider: ProviderName; purpose?: 'oauth_verifier' | 'provider_token' }
type Envelope = { keyVersion: string; nonce: Buffer; ciphertext: Buffer; tag: Buffer }
const versionPattern = /^[a-zA-Z0-9_-]{1,64}$/
const keyPattern = /^[A-Za-z0-9+/]{43}=$/

export interface CredentialVault {
  seal(context: CredentialContext, secret: string): Envelope
  open(context: CredentialContext, envelope: Envelope): string
}

function binding(context: CredentialContext, keyVersion: string) {
  return Buffer.from(JSON.stringify([
    'han-integration-credential', keyVersion, context.organizationId,
    context.clientId, context.connectionId, context.provider, context.purpose ?? 'provider_token',
  ]))
}

export function localCredentialVault(activeVersion: string, configuredKeys: Record<string, string>): CredentialVault {
  const keys = new Map<string, Buffer>()
  for (const [version, encoded] of Object.entries(configuredKeys)) {
    if (!versionPattern.test(version) || typeof encoded !== 'string' || !keyPattern.test(encoded)) {
      throw new Error('Invalid local credential key configuration')
    }
    const key = Buffer.from(encoded, 'base64')
    if (key.length !== 32 || key.toString('base64') !== encoded) throw new Error('Invalid local credential key')
    keys.set(version, key)
  }
  const activeKey = keys.get(activeVersion)
  if (!activeKey) throw new Error('Supply an explicit active local credential key')

  return {
    seal(context, secret) {
      if (!secret) throw new Error('A credential is required')
      const nonce = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', activeKey, nonce)
      cipher.setAAD(binding(context, activeVersion))
      const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
      return { keyVersion: activeVersion, nonce, ciphertext, tag: cipher.getAuthTag() }
    },
    open(context, envelope) {
      const key = keys.get(envelope.keyVersion)
      if (!key) throw new Error('Credential key version unavailable')
      const decipher = createDecipheriv('aes-256-gcm', key, envelope.nonce, { authTagLength: 16 })
      decipher.setAAD(binding(context, envelope.keyVersion))
      decipher.setAuthTag(envelope.tag)
      return Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()]).toString('utf8')
    },
  }
}
