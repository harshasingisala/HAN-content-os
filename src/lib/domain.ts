import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import type { Status } from './database.ts'

export const statusNames: Record<Status, string> = {
  draft: 'Draft', planned: 'Planned', in_production: 'In production', internal_review: 'Internal review',
  revision_required: 'Revision required', approved: 'Approved', scheduled: 'Scheduled', publishing: 'Publishing',
  published: 'Published', failed: 'Failed', cancelled: 'Cancelled', archived: 'Archived',
}

export const nextActions: Partial<Record<Status, { status: Status; label: string }[]>> = {
  draft: [{ status: 'planned', label: 'Plan content' }],
  planned: [{ status: 'in_production', label: 'Start production' }],
  in_production: [{ status: 'internal_review', label: 'Submit for review' }],
  internal_review: [{ status: 'approved', label: 'Approve' }, { status: 'revision_required', label: 'Request revision' }],
}

const named = (max: number) => z.string().trim().min(1, 'Enter a name or title.').max(max)
export const nameSchema = named(120)
const timezones = ['UTC', ...Intl.supportedValuesOf('timeZone')]
export const timezoneOptions = [...new Set(timezones)]
export const clientSchema = z.object({ name: nameSchema, timezone: z.string().refine(zone => {
  if (zone !== 'UTC' && !zone.includes('/')) return false
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true } catch { return false }
}, 'Choose a valid timezone.') })
export const contentSchema = z.object({ title: named(160), brief: z.string().trim().max(5000), localTime: z.string().min(1, 'Choose a calendar date and time.') })
export const taskSchema = z.object({ title: named(160), assignee: z.uuid() })

export function utcFromClientTime(value: string, timezone: string) {
  try {
    return Temporal.PlainDateTime.from(value).toZonedDateTime(timezone, { disambiguation: 'reject' }).toInstant().toString()
  } catch {
    throw new Error('Choose a valid, unambiguous time in the client timezone. Clock changes can make some times unavailable.')
  }
}

export function clientTimeInput(utc: string, timezone: string) {
  return Temporal.Instant.from(utc).toZonedDateTimeISO(timezone).toPlainDateTime().toString({ smallestUnit: 'minute' })
}

export function localDate(utc: string, timezone: string) {
  return Temporal.Instant.from(utc).toZonedDateTimeISO(timezone).toPlainDate().toString()
}

export function todayInTimezone(timezone: string) {
  return Temporal.Now.plainDateISO(timezone).toString()
}

export function formatLocal(utc: string, timezone: string) {
  return new Intl.DateTimeFormat(undefined, { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(utc))
}

export function calendarMonth(month: string, timezone: string) {
  const first = Temporal.PlainDate.from(month + '-01')
  const next = first.add({ months: 1 })
  const firstDay = first.subtract({ days: first.dayOfWeek - 1 })
  const cells = Math.ceil((first.daysInMonth + first.dayOfWeek - 1) / 7) * 7
  return {
    start: first.toZonedDateTime(timezone).toInstant().toString(),
    end: next.toZonedDateTime(timezone).toInstant().toString(),
    visibleStart: firstDay.toZonedDateTime(timezone).toInstant().toString(),
    visibleEnd: firstDay.add({ days: cells }).toZonedDateTime(timezone).toInstant().toString(),
    previous: first.subtract({ months: 1 }).toPlainYearMonth().toString(),
    next: next.toPlainYearMonth().toString(),
    days: Array.from({ length: cells }, (_, index) => {
      const date = firstDay.add({ days: index })
      return { key: date.toString(), number: date.day, inMonth: date.month === first.month }
    }),
  }
}

export const assetTypes = ['image/png', 'image/jpeg', 'image/webp', 'video/mp4'] as const
const has = (data: Uint8Array, signature: number[], offset = 0) => signature.every((byte, index) => data[index + offset] === byte)

export async function validateAsset(file: File) {
  const assetLimit = (file.type === 'video/mp4' ? 50 : 20) * 1024 * 1024
  if (!assetTypes.some(type => type === file.type) || file.size < 1 || file.size > assetLimit || !file.name.trim() || file.name.length > 255) {
    throw new Error('Choose a PNG, JPEG or WebP up to 20 MiB or an MP4 up to 50 MiB with a valid filename.')
  }
  const data = await file.arrayBuffer()
  const header = new Uint8Array(data, 0, Math.min(12, data.byteLength))
  const valid = file.type === 'image/png' ? has(header, [137, 80, 78, 71, 13, 10, 26, 10])
    : file.type === 'image/jpeg' ? has(header, [255, 216, 255])
    : file.type === 'video/mp4' ? header.length >= 12 && has(header, [102, 116, 121, 112], 4)
    : has(header, [82, 73, 70, 70]) && has(header, [87, 69, 66, 80], 8)
  if (!valid) throw new Error('The file contents do not match the selected media format.')
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function errorMessage(error: unknown) {
  if (error instanceof z.ZodError) return error.issues[0]?.message ?? 'Check the form.'
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message
  return 'The operation could not be completed.'
}
