import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sameOriginApiPath } from '../../src/lib/server-api-url.ts'

test('server API routes remain same-origin before sending session credentials', () => {
  assert.equal(sameOriginApiPath('/api/ai/generate'), '/api/ai/generate')
  assert.equal(sameOriginApiPath('/api/integrations?client=123'), '/api/integrations?client=123')
  assert.throws(() => sameOriginApiPath('https://attacker.example/api/ai/generate'), /same-origin/)
  assert.throws(() => sameOriginApiPath('https://user:pass@han.invalid/api/ai/generate'), /same-origin/)
  assert.throws(() => sameOriginApiPath('//attacker.example/api/ai/generate'), /same-origin/)
  assert.throws(() => sameOriginApiPath('/rest/v1/rpc/anything'), /same-origin/)
  assert.throws(() => sameOriginApiPath('/api/ai/generate#token'), /same-origin/)
})
