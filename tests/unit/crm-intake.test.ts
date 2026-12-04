import assert from 'node:assert/strict'
import { createHash,createHmac,randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { createCrmIntakeSecret,signCrmIntakeRequest } from '../../src/lib/crm-intake.ts'

test('website intake secrets are random 256-bit values and only their digest is stored',async()=>{
  const first=await createCrmIntakeSecret(),second=await createCrmIntakeSecret()
  assert.match(first.secret,/^[A-Za-z0-9_-]{43}$/)
  assert.match(first.secretHash,/^[a-f0-9]{64}$/)
  const bytes=Buffer.from(first.secret,'base64url')
  assert.equal(bytes.length,32)
  assert.equal(first.secretHash,createHash('sha256').update(bytes).digest('hex'))
  assert.notEqual(first.secret,second.secret)
})

test('website HMAC signs the exact timestamp, request identity and raw body',async()=>{
  const {secret}=await createCrmIntakeSecret(),sentAt=Date.now(),requestId=randomUUID(),body='{"name":"Example"}'
  const actual=await signCrmIntakeRequest(secret,sentAt,requestId,body)
  const derived=createHash('sha256').update(Buffer.from(secret,'base64url')).digest()
  const expected=createHmac('sha256',derived).update(`${sentAt}.${requestId}.${body}`).digest('hex')
  assert.equal(actual,expected)
  assert.notEqual(await signCrmIntakeRequest(secret,sentAt,requestId,body+' '),expected)
  await assert.rejects(signCrmIntakeRequest('bad',sentAt,requestId,body))
})
