import assert from 'node:assert/strict'
import { test } from 'node:test'
import { duplicateKey, matchingLeadContact, parseLeadCsv } from '../../src/lib/crm.ts'

const header = 'name,email,phone,company,source,campaign,utm_source,utm_medium,utm_campaign,utm_term,utm_content'

test('CRM CSV parser handles quoted delimiters, embedded newlines, CRLF and normalizes contact fields', () => {
  const rows = parseLeadCsv(`${header}\r\n"Rao, Meera",MEERA@example.test,+91 98765 43210,"Studio\nWorks",event,Launch,qr,offline,diwali,,poster\r\n`)
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0], { row: 2, name: 'Rao, Meera', email: 'meera@example.test', phone: '+91 98765 43210',
    company: 'Studio\nWorks', source: 'event', campaign: 'Launch', utm_source: 'qr', utm_medium: 'offline',
    utm_campaign: 'diwali', utm_term: null, utm_content: 'poster', issue: null })
})

test('CRM CSV parser rejects malformed files and marks rows missing usable contacts', () => {
  assert.throws(() => parseLeadCsv('name,email\nA,a@example.test'), /headers/)
  assert.throws(() => parseLeadCsv(`${header}\n"A,a@example.test`), /unterminated/)
  const [row] = parseLeadCsv(`${header}\nA,,,,manual,,,,,,`)
  assert.equal(row.issue, 'Email or phone is required.')
})

test('CRM import applies byte and row bounds and creates normalized manual-review keys', () => {
  assert.throws(() => parseLeadCsv(`${header}\nA,,,,manual,,,,,,`, 0), /limited to 0/)
  assert.throws(() => parseLeadCsv('x'.repeat(2 * 1024 * 1024 + 1)), /2 MiB/)
  assert.equal(duplicateKey(' Person@Example.test ', null), 'person@example.test')
  assert.equal(duplicateKey(null, '+91 (987) 654-3210'), '+919876543210')
})

test('CRM duplicate matching compares normalized email or phone independently', () => {
  assert.equal(matchingLeadContact({ email: ' PERSON@example.test ', phone: null }, { email: 'person@example.test', phone: null }), true)
  assert.equal(matchingLeadContact({ email: null, phone: '+91 (987) 654-3210' }, { email: null, phone: '+919876543210' }), true)
  assert.equal(matchingLeadContact({ email: 'new@example.test', phone: '+919876543210' },
    { email: 'old@example.test', phone: '+919876543210' }), true)
  assert.equal(matchingLeadContact({ email: 'new@example.test', phone: null }, { email: 'old@example.test', phone: null }), false)
})
