import { z } from 'zod'

export type LeadImportRow = { row: number; name: string; email: string | null; phone: string | null; company: string | null;
  source: string; campaign: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null;
  utm_term: string | null; utm_content: string | null; issue: string | null }

const headers = ['name','email','phone','company','source','campaign','utm_source','utm_medium','utm_campaign','utm_term','utm_content']
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function parseCsvRows(csv: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i]
    if (quoted) {
      if (char === '"' && csv[i + 1] === '"') { cell += '"'; i++ }
      else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"' && cell.length === 0) quoted = true
    else if (char === ',') { row.push(cell); cell = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && csv[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some(value => value.trim())) rows.push(row)
      row = []
    } else cell += char
  }
  if (quoted) throw new Error('CSV contains an unterminated quoted field.')
  row.push(cell)
  if (row.some(value => value.trim())) rows.push(row)
  return rows
}

export function parseLeadCsv(csv: string, maxRows = 500): LeadImportRow[] {
  if (new TextEncoder().encode(csv).byteLength > 2 * 1024 * 1024) throw new Error('CSV must be 2 MiB or smaller.')
  const rows = parseCsvRows(csv)
  if (!rows.length) throw new Error('CSV must include the documented header row.')
  const columns = rows[0].map(value => value.trim().toLowerCase())
  if (columns.join('|') !== headers.join('|')) throw new Error('CSV headers must be: ' + headers.join(', '))
  if (rows.length - 1 > maxRows) throw new Error(`CSV is limited to ${maxRows} leads per import.`)
  return rows.slice(1).map((values, index) => {
    const read = (key: string) => (values[columns.indexOf(key)] ?? '').trim()
    const name = read('name'), rawEmail = read('email'), rawPhone = read('phone'), source = read('source') || 'csv_import'
    const email = rawEmail ? rawEmail.toLowerCase() : null
    const phone = rawPhone || null
    let issue: string | null = null
    if (values.length > columns.length) issue = 'Too many columns.'
    else if (!name || name.length > 160) issue = 'Name is required and limited to 160 characters.'
    else if (email && (email.length > 320 || !emailPattern.test(email))) issue = 'Email address is invalid.'
    else if (phone && phone.length > 40) issue = 'Phone is limited to 40 characters.'
    else if (!email && !phone) issue = 'Email or phone is required.'
    else if (source.length > 80) issue = 'Source is limited to 80 characters.'
    else if (read('company').length > 160) issue = 'Company is limited to 160 characters.'
    else if (headers.slice(6).some(key => read(key).length > 200)) issue = 'UTM values are limited to 200 characters.'
    return { row: index + 2, name, email, phone, company: read('company') || null, source, campaign: read('campaign') || null,
      utm_source: read('utm_source') || null, utm_medium: read('utm_medium') || null, utm_campaign: read('utm_campaign') || null,
      utm_term: read('utm_term') || null, utm_content: read('utm_content') || null, issue }
  })
}

export function duplicateKey(email: string | null | undefined, phone: string | null | undefined) {
  return [email?.trim().toLowerCase() || '', phone?.replace(/[^+\d]/g, '') || ''].filter(Boolean).join('|')
}

export function matchingLeadContact(left: { email?: string | null; phone?: string | null }, right: { email?: string | null; phone?: string | null }) {
  const leftEmail = left.email?.trim().toLowerCase()
  const rightEmail = right.email?.trim().toLowerCase()
  const leftPhone = left.phone?.replace(/[^+\d]/g, '')
  const rightPhone = right.phone?.replace(/[^+\d]/g, '')
  return Boolean((leftEmail && rightEmail && leftEmail === rightEmail) || (leftPhone && rightPhone && leftPhone === rightPhone))
}

export const intakeSchema = z.object({ name: z.string().trim().min(1).max(160), email: z.string().trim().email().max(320).optional(),
  phone: z.string().trim().min(3).max(40).optional() }).refine(value => Boolean(value.email || value.phone))
