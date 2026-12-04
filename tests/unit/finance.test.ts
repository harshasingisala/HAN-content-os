import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allocateAttribution, exactMoneyMicros, formatExactMoney, parseFinanceCsv } from '../../src/lib/finance.ts'

test('financial amounts remain exact to six decimals and reject exponent or excess precision', () => {
  assert.equal(exactMoneyMicros('12500000000000.000001'), 12500000000000000001n)
  assert.equal(exactMoneyMicros('-0.000001'), -1n)
  assert.equal(formatExactMoney('1.230000','INR'), 'INR 1.23')
  assert.throws(() => exactMoneyMicros('1e3'), /decimal amount/)
  assert.throws(() => exactMoneyMicros('1.0000001'), /decimal amount/)
  assert.throws(() => exactMoneyMicros('100000000000000'), /decimal amount/)
})

test('financial CSV import validates ISO currency, record identity and exact decimal amounts', () => {
  const header='type,occurred_at,incurred_on,currency,amount,original_transaction_id,lead_id,campaign_id,source,external_reference,memo'
  const parsed=parseFinanceCsv(`${header}\nsale,2026-12-04T09:00:00Z,,INR,120.250001,,,,pos,ref-1,"December sale"\ncost,,2026-12-04,INR,2.5,,,,ads,ref-2,"Paid social"`)
  assert.equal(parsed.length,2)
  assert.equal(parsed[0].value.amount,'120.250001')
  assert.equal(parsed[1].value.incurred_on,'2026-12-04')
  assert.equal(parsed[0].issue,null)
  assert.equal(parseFinanceCsv(`${header}\nrefund,2026-12-04T09:00:00Z,,INR,3,,,,pos,,`)[0].issue,'Refund needs an original sale ID.')
  assert.match(parseFinanceCsv(`${header}\nsale,2026-12-04T09:00:00Z,,INR,3,,,,pos,,`)[0].issue??'',/External reference is required/)
  assert.match(parseFinanceCsv(`${header}\nsale,2026-12-04T09:00:00Z,,ZZZ,1,,,,pos,,`)[0].issue??'',/supported ISO codes/)
})

test('attribution allocates exact micro-units for every model and preserves unattributed revenue', () => {
  const touches=[{campaignId:'a',occurredAt:'2026-01-01T00:00:00Z'}, {campaignId:'b',occurredAt:'2026-01-02T00:00:00Z'},
    {campaignId:'c',occurredAt:'2026-01-03T00:00:00Z'}, {campaignId:'d',occurredAt:'2026-01-04T00:00:00Z'}]
  for (const model of ['first_touch','last_touch','linear','position_based'] as const) {
    const rows=allocateAttribution(2n,touches,model)
    assert.equal(rows.reduce((sum,row)=>sum+row.micros,0n),2n)
    assert.ok(rows.every(row=>row.micros>=0n && row.micros<=2n))
  }
  assert.equal(allocateAttribution(100000000n,touches,'first_touch').find(row=>row.campaignId==='a')?.micros,100000000n)
  assert.equal(allocateAttribution(100000000n,touches,'last_touch').find(row=>row.campaignId==='d')?.micros,100000000n)
  const campaign=allocateAttribution(100000000n,touches,'campaign_specific','b')
  assert.equal(campaign.length,1)
  assert.deepEqual(campaign[0],{campaignId:'b',micros:100000000n,touchpointCount:1,unattributed:false})
  assert.deepEqual(allocateAttribution(100n,[],'linear'),[{campaignId:null,micros:100n,touchpointCount:0,unattributed:true}])
})
