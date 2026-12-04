import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { localCredentialVault } from '../../server/credential-vault.ts'
import { ProviderRegistry } from '../../server/providers.ts'
import { retryDelay } from '../../server/worker.ts'

test('encrypted credentials are scoped, tamper-evident and readable after key rotation', () => {
  const context = { connectionId: randomUUID(), organizationId: randomUUID(), clientId: randomUUID(), provider: 'drive' } as const
  const old = randomBytes(32).toString('base64')
  const next = randomBytes(32).toString('base64')
  assert.throws(() => localCredentialVault('one', {}), /explicit active/)
  const first = localCredentialVault('one', { one: old })
  const envelope = first.seal(context, 'test credential')
  assert.notDeepEqual(envelope.nonce, first.seal(context, 'test credential').nonce)
  const rotated = localCredentialVault('two', { one: old, two: next })
  assert.equal(rotated.open(context, envelope), 'test credential')
  assert.equal(rotated.seal(context, 'test credential').keyVersion, 'two')
  assert.throws(() => rotated.open({ ...context, clientId: randomUUID() }, envelope))
  assert.throws(() => rotated.open(context, { ...envelope, tag: Buffer.alloc(16) }))
  assert.throws(() => localCredentialVault('two', { two: next }).open(context, envelope), /unavailable/)
})

test('provider inventory does not claim unimplemented capabilities or verified connections', () => {
  const registry = new ProviderRegistry()
  assert.equal(registry.list().length, 9)
  assert.ok(registry.list().every(provider => provider.capabilities.every(entry => entry.status === 'not_implemented')))
  assert.ok(retryDelay(1) >= 5)
  assert.ok(retryDelay(20) <= 1800)
  assert.equal(retryDelay(3, 120), 120)
})
