import test from 'node:test'
import assert from 'node:assert/strict'
import { isAllowedSupabaseUrl } from '../../src/lib/supabase-url.ts'

const authorizedRef = 'ngwajtvbnxglaivwnzck'

test('Supabase endpoint allows only loopback or the exact configured project host', () => {
  assert.equal(isAllowedSupabaseUrl('http://127.0.0.1:55321', ''), true)
  assert.equal(isAllowedSupabaseUrl(`https://${authorizedRef}.supabase.co`, authorizedRef), true)
  assert.equal(isAllowedSupabaseUrl(`https://${authorizedRef}.supabase.co.evil.test`, authorizedRef), false)
  assert.equal(isAllowedSupabaseUrl('https://other-project.supabase.co', authorizedRef), false)
  assert.equal(isAllowedSupabaseUrl(`http://${authorizedRef}.supabase.co`, authorizedRef), false)
  assert.equal(isAllowedSupabaseUrl(`https://${authorizedRef}.supabase.co:8443`, authorizedRef), false)
  assert.equal(isAllowedSupabaseUrl(`https://user@${authorizedRef}.supabase.co`, authorizedRef), false)
  assert.equal(isAllowedSupabaseUrl(`https://${authorizedRef}.supabase.co/path`, authorizedRef), false)
  assert.equal(isAllowedSupabaseUrl(`https://${authorizedRef}.supabase.co`, 'wrong-ref'), false)
})
