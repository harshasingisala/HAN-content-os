import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calendarMonth, clientSchema, clientTimeInput, localDate, utcFromClientTime, validateAsset } from '../../src/lib/domain.ts'

test('a Kolkata calendar day can start on the previous UTC date', () => {
  const utc = utcFromClientTime('2026-12-01T00:15', 'Asia/Kolkata')
  assert.equal(utc, '2026-11-30T18:45:00Z')
  assert.equal(localDate(utc, 'Asia/Kolkata'), '2026-12-01')
  assert.equal(clientTimeInput(utc, 'Asia/Kolkata'), '2026-12-01T00:15')
  const month = calendarMonth('2026-12', 'Asia/Kolkata')
  assert.equal(month.start, '2026-11-30T18:30:00Z')
  assert.equal(month.end, '2026-12-31T18:30:00Z')
  assert.equal(month.days.filter(day => day.inMonth).length, 31)
})

test('nonexistent and ambiguous wall times are rejected', () => {
  assert.throws(() => utcFromClientTime('2026-03-08T02:30', 'America/New_York'), /unambiguous/)
  assert.throws(() => utcFromClientTime('2026-11-01T01:30', 'America/New_York'), /unambiguous/)
  assert.equal(clientSchema.safeParse({ name: 'Client', timezone: 'GMT-3' }).success, false)
})

test('calendar query boundaries include adjacent month days rendered in the grid', () => {
  const month = calendarMonth('2026-12', 'Asia/Kolkata')
  assert.equal(month.days[0].key, '2026-11-30')
  assert.equal(month.days.at(-1)?.key, '2027-01-03')
  assert.equal(month.visibleStart, '2026-11-29T18:30:00Z')
  assert.equal(month.visibleEnd, '2027-01-03T18:30:00Z')
})

test('image type, signature and size are checked before computing a digest', async () => {
  await assert.rejects(validateAsset(new File(['hello'], 'bad.png', { type: 'image/png' })), /contents/)
  await assert.rejects(validateAsset(new File(['data'], 'bad.svg', { type: 'image/svg+xml' })), /Choose/)
  await assert.rejects(validateAsset(new File([new Uint8Array(20971521)], 'large.png', { type: 'image/png' })), /Choose/)
  const image = new File([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], 'ok.png', { type: 'image/png' })
  assert.match(await validateAsset(image), /^[a-f0-9]{64}$/)
})
