import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'

function totp(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0, value = 0
  const bytes = []
  for (const character of secret.toUpperCase().replace(/=+$/, '')) {
    const digit = alphabet.indexOf(character)
    assert.ok(digit >= 0)
    value = (value << 5) | digit
    bits += 5
    if (bits >= 8) { bits -= 8; bytes.push((value >>> bits) & 255) }
  }
  const time = Buffer.alloc(8)
  time.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)))
  const digest = createHmac('sha1', Buffer.from(bytes)).update(time).digest()
  const offset = digest.at(-1) & 15
  return ((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).toString().padStart(6, '0')
}

test('a verified TOTP factor blocks direct AAL1 data and RPC access', async () => {
  const env = localEnvironment()
  try {
    const { org, owner } = await provisionFixture(env)
    const authenticator = env.browser()
    const firstFactor = env.browser()
    const credentials = { email: owner.email, password: owner.password }
    expectData(await authenticator.auth.signInWithPassword(credentials))
    expectData(await firstFactor.auth.signInWithPassword(credentials))
    const client = expectData(await firstFactor.from('clients').insert({ organization_id: org, name: 'MFA fixture', timezone: 'UTC' }).select().single())
    const campaign = expectData(await firstFactor.from('campaigns').insert({ organization_id: org, client_id: client.id, name: 'MFA campaign' }).select().single())
    const item = expectData(await firstFactor.from('content_items').insert({
      organization_id: org, client_id: client.id, campaign_id: campaign.id, title: 'MFA content', scheduled_at: '2026-12-04T00:00:00Z',
    }).select().single())
    const enrolled = expectData(await authenticator.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Synthetic test' }))
    const code = totp(enrolled.totp.secret)
    expectData(await authenticator.auth.mfa.challengeAndVerify({ factorId: enrolled.id, code }))

    assert.deepEqual(expectData(await firstFactor.from('clients').select('id')), [])
    const transition = { item: item.id, expected_revision: 1, expected_status: 'draft', next_status: 'planned', review_note: '' }
    assert.ok((await firstFactor.rpc('transition_content', transition)).error)
    assert.deepEqual(expectData(await authenticator.from('clients').select('id')), [{ id: client.id }])
    expectData(await authenticator.rpc('transition_content', transition))
  } finally {
    await env.sql.end()
  }
})
