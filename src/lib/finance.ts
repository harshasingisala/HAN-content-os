import { z } from 'zod'
import { parseCsvRows } from './crm.ts'

const moneyPattern = /^-?(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/
const uuid = z.string().uuid()
const currency = z.string().regex(/^[A-Z]{3}$/)
const supportedCurrencyCodes = new Set(['INR','USD','EUR','GBP','AED','CAD','AUD'])
const headers = ['type','occurred_at','incurred_on','currency','amount','original_transaction_id','lead_id','campaign_id',
  'source','external_reference','memo']

export function exactMoneyMicros(value: string): bigint {
  if (!moneyPattern.test(value)) throw new Error('Enter a decimal amount with at most six fractional digits.')
  const negative = value.startsWith('-')
  const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.')
  const units = BigInt(whole) * 1000000n + BigInt((fraction + '000000').slice(0,6))
  if (units > 99999999999999999999n) throw new Error('Amount exceeds the supported range.')
  return negative ? -units : units
}

export function formatExactMoney(value: string, code: string): string {
  const micros = exactMoneyMicros(value)
  const negative = micros < 0n
  const absolute = negative ? -micros : micros
  const whole = absolute / 1000000n
  const fraction = (absolute % 1000000n).toString().padStart(6, '0').replace(/0+$/, '')
  return `${negative ? '-' : ''}${code} ${whole}${fraction ? '.' + fraction : ''}`
}

export type FinanceImportRow = { row: number; value: Record<string, string | null>; issue: string | null }
export function parseFinanceCsv(csv: string): FinanceImportRow[] {
  if (new TextEncoder().encode(csv).byteLength > 2*1024*1024) throw new Error('CSV must be 2 MiB or smaller.')
  const rows = parseCsvRows(csv)
  if (!rows.length || rows[0].map(v => v.trim().toLowerCase()).join('|') !== headers.join('|'))
    throw new Error('CSV headers must be: ' + headers.join(', '))
  if (rows.length - 1 > 500) throw new Error('CSV is limited to 500 financial records per import.')
  const refs = new Set<string>()
  return rows.slice(1).map((cells,index) => {
    const get = (key: string) => (cells[headers.indexOf(key)] ?? '').trim()
    const type = get('type'), amount = get('amount'), currencyValue = get('currency')
    const original = get('original_transaction_id'), lead = get('lead_id'), campaign = get('campaign_id')
    let issue: string | null = null
    try {
      if (cells.length > headers.length) throw new Error('Too many columns.')
      if (!['sale','refund','adjustment','cost'].includes(type)) throw new Error('Type must be sale, refund, adjustment or cost.')
      const micros = exactMoneyMicros(amount)
      if (!currency.safeParse(currencyValue).success || !supportedCurrencyCodes.has(currencyValue))
        throw new Error('Currency must be one of the supported ISO codes: INR, USD, EUR, GBP, AED, CAD or AUD.')
      if (['sale','refund','cost'].includes(type) && micros <= 0n) throw new Error(`${type} amount must be greater than zero.`)
      if (type === 'adjustment' && (micros === 0n || !original)) throw new Error('Adjustment needs a nonzero amount and original sale ID.')
      if (type === 'refund' && !original) throw new Error('Refund needs an original sale ID.')
      if (type === 'sale' && original) throw new Error('Sale records cannot reference a parent transaction.')
      if (original && !uuid.safeParse(original).success) throw new Error('Original transaction ID must be a UUID.')
      if (lead && !uuid.safeParse(lead).success) throw new Error('Lead ID must be a UUID.')
      if (campaign && !uuid.safeParse(campaign).success) throw new Error('Campaign ID must be a UUID.')
      const incurredOn=get('incurred_on')
      const validDate=/^\d{4}-\d{2}-\d{2}$/.test(incurredOn) && Number.isFinite(Date.parse(incurredOn+'T00:00:00Z'))
        && new Date(incurredOn+'T00:00:00Z').toISOString().slice(0,10)===incurredOn
      if (type === 'cost' ? !validDate : !Number.isFinite(Date.parse(get('occurred_at')))
        || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(get('occurred_at')))
        throw new Error(type === 'cost' ? 'Cost needs an incurred_on date.' : 'Transaction needs an occurred_at date.')
      const reference = get('external_reference')
      if (!reference) throw new Error('External reference is required for import reconciliation.')
      if (reference && refs.has(reference)) throw new Error('External reference is duplicated in this file.')
      if (reference) refs.add(reference)
      if (get('source').length > 80 || get('memo').length > 1000 || get('external_reference').length > 240)
        throw new Error('Source, external reference or memo exceeds its allowed length.')
    } catch (error) { issue = error instanceof Error ? error.message : 'Invalid financial record.' }
    const value: Record<string,string|null> = { type, amount, currency: currencyValue,
      source: get('source') || 'csv_import', external_reference: get('external_reference') || null,
      memo: get('memo') || null, original_transaction_id: original || null, lead_id: lead || null, campaign_id: campaign || null,
      occurred_at: get('occurred_at') || null, incurred_on: get('incurred_on') || null }
    return { row:index+2,value,issue }
  })
}

type AttributionTouch = { campaignId: string | null; occurredAt: string }
export type AttributionShare = { campaignId: string | null; micros: bigint; touchpointCount: number; unattributed: boolean }

export function allocateAttribution(revenue: bigint,touches: AttributionTouch[],model: 'first_touch'|'last_touch'|'linear'|'position_based'|'campaign_specific',
  focusCampaign: string | null = null): AttributionShare[] {
  if (revenue < 0n) throw new Error('Eligible revenue cannot be negative.')
  if (model === 'campaign_specific' && !focusCampaign) throw new Error('Campaign-specific attribution needs a campaign.')
  let selected = [...touches].sort((a,b) => a.occurredAt.localeCompare(b.occurredAt))
  if (model === 'campaign_specific') selected = selected.filter(row => row.campaignId === focusCampaign)
  if (!selected.length) return [{ campaignId:null,micros:revenue,touchpointCount:0,unattributed:true }]
  let denominator = 1n
  const weights = selected.map((_,index) => {
    if (model === 'first_touch') return index === 0 ? 1n : 0n
    if (model === 'last_touch') return index === selected.length-1 ? 1n : 0n
    if (model === 'position_based' && selected.length === 2) { denominator=5n; return index===0 ? 2n : 3n }
    if (model === 'position_based' && selected.length >= 3) {
      denominator=5n*BigInt(selected.length-2)
      return index===0 || index===selected.length-1 ? 2n*BigInt(selected.length-2) : 1n
    }
    denominator=BigInt(selected.length)
    return 1n
  })
  const grouped = new Map<string,{ campaignId:string|null; numerator:bigint; touchpointCount:number }>()
  selected.forEach((touch,index) => {
    const key=touch.campaignId ?? ''
    const row=grouped.get(key) ?? { campaignId:touch.campaignId,numerator:0n,touchpointCount:0 }
    row.numerator += weights[index]; row.touchpointCount++; grouped.set(key,row)
  })
  const entries=[...grouped.values()].filter(row=>row.numerator>0n).map(row => {
    const raw=revenue*row.numerator
    return { ...row,micros:raw/denominator,remainder:raw%denominator }
  })
  let remaining=revenue-entries.reduce((sum,row)=>sum+row.micros,0n)
  const ranked=[...entries].sort((a,b)=>a.remainder===b.remainder ? (a.campaignId??'').localeCompare(b.campaignId??'') : a.remainder>b.remainder?-1:1)
  for (const row of ranked) { if (remaining===0n) break; row.micros++; remaining-- }
  return entries.map(({campaignId,micros,touchpointCount})=>({campaignId,micros,touchpointCount,unattributed:false}))
    .sort((a,b)=>(a.campaignId??'').localeCompare(b.campaignId??''))
}
