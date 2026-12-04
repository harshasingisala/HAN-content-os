import { z } from 'zod'

export type NormalizedObservation = {
  metric: 'impressions' | 'reach' | 'engagements' | 'likes' | 'comments' | 'shares' | 'clicks' |
    'video_views' | 'watch_time_seconds' | 'followers_gained' | 'followers_lost' | 'profile_visits' |
    'ad_spend' | 'estimated_revenue' | 'conversions'
  value: number
  metricPeriod: string
  paidType: 'organic' | 'paid' | 'unknown' | 'total'
  currency: string | null
  providerMetric: string
}

export class AnalyticsProviderError extends Error {
  readonly reason: 'invalid_response' | 'unsupported_metric' | 'missing_period' | 'permission_denied' | 'rate_limited' | 'provider_unavailable'
  readonly retryAfter: string | null
  constructor(reason: AnalyticsProviderError['reason'], retryAfter: string | null = null) {
    super(reason); this.reason = reason; this.retryAfter = retryAfter
  }
}

const finite = z.number().finite().nonnegative()
const periodDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
function period(value: unknown): string {
  const parsed = periodDate.safeParse(value)
  if (!parsed.success || Number.isNaN(Date.parse(parsed.data + 'T00:00:00Z'))) throw new AnalyticsProviderError('missing_period')
  return parsed.data
}

function mapping(metric: string): NormalizedObservation['metric'] | null {
  if (/uniqueimpressions|reach/i.test(metric)) return 'reach'
  if (/impressioncount|impressions/i.test(metric)) return 'impressions'
  if (/engagements|engagement$/i.test(metric)) return 'engagements'
  if (/likes?|reactions?/i.test(metric)) return 'likes'
  if (/comments?/i.test(metric)) return 'comments'
  if (/shares?|reposts?/i.test(metric)) return 'shares'
  if (/clicks?/i.test(metric)) return 'clicks'
  if (/videoviews|^views$/i.test(metric)) return 'video_views'
  if (/watchtime|estimatedminuteswatched/i.test(metric)) return 'watch_time_seconds'
  if (/followersgained|subscribersgained/i.test(metric)) return 'followers_gained'
  if (/followerslost|subscriberslost/i.test(metric)) return 'followers_lost'
  if (/profilevisits/i.test(metric)) return 'profile_visits'
  if (/estimatedrevenue/i.test(metric)) return 'estimated_revenue'
  if (/adspend|spend/i.test(metric)) return 'ad_spend'
  if (/conversions/i.test(metric)) return 'conversions'
  return null
}

function paidType(metric: string): NormalizedObservation['paidType'] {
  if (/paid|ads/i.test(metric)) return 'paid'
  if (/organic|nonpaid/i.test(metric)) return 'organic'
  if (/total/i.test(metric)) return 'total'
  return 'total'
}

/** Maps current Meta Page Insights rows and ignores provider fields not in the stable metric dictionary. */
export function mapMetaPageInsights(input: unknown): NormalizedObservation[] {
  const response = z.object({ data: z.array(z.object({ name: z.string(), values: z.array(z.object({
    value: z.unknown(), end_time: z.string().optional(),
  }).passthrough()) }).passthrough()) }).safeParse(input)
  if (!response.success) throw new AnalyticsProviderError('invalid_response')
  const supported = new Set(['page_impressions','page_posts_impressions','page_posts_impressions_paid',
    'page_posts_impressions_organic','page_post_engagements','post_clicks'])
  const output: NormalizedObservation[] = []
  for (const row of response.data.data) {
    // Meta deprecated numerous unique-impression metrics in newer Graph API versions.
    if (!supported.has(row.name)) continue
    const metric = mapping(row.name)
    if (!metric) continue
    for (const sample of row.values) {
      const raw = typeof sample.value === 'number' ? sample.value : null
      const value = finite.safeParse(raw)
      if (!value.success) throw new AnalyticsProviderError('invalid_response')
      const end = sample.end_time ? new Date(sample.end_time) : null
      if (!end || Number.isNaN(end.valueOf())) throw new AnalyticsProviderError('missing_period')
      output.push({ metric, value: value.data, metricPeriod: end.toISOString().slice(0, 10),
        paidType: paidType(row.name), currency: null, providerMetric: row.name })
    }
  }
  return output
}

/** Maps documented organization share-statistics fields; engagement ratios are retained as provider data only. */
export function mapLinkedInShareStatistics(input: unknown, metricPeriod: string): NormalizedObservation[] {
  const root = z.object({ elements: z.array(z.object({ totalShareStatistics: z.record(z.string(), z.unknown()).optional() }).passthrough()) })
    .safeParse(input)
  if (!root.success) throw new AnalyticsProviderError('invalid_response')
  const date = period(metricPeriod)
  const output: NormalizedObservation[] = []
  for (const element of root.data.elements) {
    const stats = element.totalShareStatistics
    if (!stats) continue
    for (const [providerMetric, raw] of Object.entries(stats)) {
      const metric = mapping(providerMetric)
      if (!metric || ['ad_spend','estimated_revenue','conversions'].includes(metric) || providerMetric === 'engagement') continue
      const parsed = finite.safeParse(raw)
      if (!parsed.success) continue
      const timeRange = z.object({ start: z.number().int().positive() }).safeParse(element.timeRange)
      const observedPeriod = timeRange.success ? new Date(timeRange.data.start).toISOString().slice(0, 10) : date
      output.push({ metric, value: parsed.data, metricPeriod: observedPeriod, paidType: 'organic',
        currency: null, providerMetric })
    }
  }
  return output
}

/** Maps a YouTube Analytics report using its response column names, preserving units and dates. */
export function mapYouTubeAnalytics(input: unknown, currency: string | null = null): NormalizedObservation[] {
  const root = z.object({ columnHeaders: z.array(z.object({ name: z.string() }).passthrough()), rows: z.array(z.array(z.unknown())).optional() })
    .safeParse(input)
  if (!root.success || !root.data.columnHeaders.some(column => column.name === 'day')) throw new AnalyticsProviderError('invalid_response')
  const columns = root.data.columnHeaders.map(column => column.name)
  const dayIndex = columns.indexOf('day')
  const output: NormalizedObservation[] = []
  for (const row of root.data.rows ?? []) {
    if (row.length !== columns.length) throw new AnalyticsProviderError('invalid_response')
    const date = period(row[dayIndex])
    for (let index = 0; index < columns.length; index++) {
      const name = columns[index]
      const metric = mapping(name)
      if (!metric) continue
      const raw = row[index]
      const parsed = typeof raw === 'number' ? finite.safeParse(raw) : finite.safeParse(Number(raw))
      if (!parsed.success) throw new AnalyticsProviderError('invalid_response')
      const value = name === 'estimatedMinutesWatched' ? parsed.data * 60 : parsed.data
      if ((metric === 'ad_spend' || metric === 'estimated_revenue') && !currency?.match(/^[A-Z]{3}$/)) {
        throw new AnalyticsProviderError('invalid_response')
      }
      output.push({ metric, value, metricPeriod: date, paidType: paidType(name),
        currency: metric === 'ad_spend' || metric === 'estimated_revenue' ? currency : null, providerMetric: name })
    }
  }
  return output
}

function verifiedDates(start: string, end: string, maxDays?: number) {
  const from = period(start)
  const to = period(end)
  const days = (Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000 + 1
  // A client's local "today" can start before the UTC date flips on the database host.
  if (from > to || Date.parse(to + 'T00:00:00Z') > Date.now() + 86400000 || (maxDays && days > maxDays))
    throw new AnalyticsProviderError('invalid_response')
  return { from, to, days }
}

async function getProviderJson(transport: typeof fetch, url: URL, provider: 'meta' | 'linkedin' | 'youtube', token: string) {
  if (!token.trim()) throw new AnalyticsProviderError('permission_denied')
  const headers = new Headers({ authorization: 'Bearer ' + token, accept: 'application/json' })
  if (provider === 'linkedin') {
    headers.set('linkedin-version', '202611')
    headers.set('x-restli-protocol-version', '2.0.0')
  }
  let response: Response
  try { response = await transport(url, { headers, signal: AbortSignal.timeout(20000), redirect: 'manual' }) }
  catch { throw new AnalyticsProviderError('provider_unavailable') }
  if (response.status === 401 || response.status === 403) throw new AnalyticsProviderError('permission_denied')
  if (response.status === 429) throw new AnalyticsProviderError('rate_limited', response.headers.get('retry-after'))
  if (response.status >= 500 || response.status === 408) throw new AnalyticsProviderError('provider_unavailable')
  if (!response.ok || response.status >= 300) throw new AnalyticsProviderError('invalid_response')
  try { return await response.json() } catch { throw new AnalyticsProviderError('invalid_response') }
}

export function analyticsCollectors(transport: typeof fetch = fetch) {
  return {
    async metaPage(token: string, pageId: string, start: string, end: string) {
      const range = verifiedDates(start, end, 90)
      const address = new URL('https://graph.facebook.com/v27.0/' + z.string().regex(/^\d{1,64}$/).parse(pageId) + '/insights')
      address.searchParams.set('metric', ['page_impressions','page_posts_impressions','page_posts_impressions_paid',
        'page_posts_impressions_organic','page_post_engagements','post_clicks'].join(','))
      address.searchParams.set('period', 'day')
      address.searchParams.set('since', range.from)
      address.searchParams.set('until', range.to)
      const result = await getProviderJson(transport, address, 'meta', token)
      return mapMetaPageInsights(result)
    },

    async linkedInOrganization(token: string, organization: string, start: string, end: string) {
      const range = verifiedDates(start, end, 366)
      const entity = z.string().regex(/^urn:li:organization:\d{1,64}$/).parse(organization)
      const address = new URL('https://api.linkedin.com/rest/organizationalEntityShareStatistics')
      address.searchParams.set('q', 'organizationalEntity')
      address.searchParams.set('organizationalEntity', entity)
      address.searchParams.set('timeIntervals.timeGranularityType', 'DAY')
      address.searchParams.set('timeIntervals.timeRange.start', String(Date.parse(range.from + 'T00:00:00Z')))
      address.searchParams.set('timeIntervals.timeRange.end', String(Date.parse(range.to + 'T00:00:00Z') + 86400000))
      return mapLinkedInShareStatistics(await getProviderJson(transport,address,'linkedin',token),range.to)
    },

    async youtubeChannel(token: string, start: string, end: string, currency: string | null = null) {
      const range = verifiedDates(start, end)
      const address = new URL('https://youtubeanalytics.googleapis.com/v2/reports')
      address.search = new URLSearchParams({ ids: 'channel==MINE', startDate: range.from, endDate: range.to,
        dimensions: 'day', metrics: 'views,estimatedMinutesWatched,likes,comments,shares,subscribersGained,subscribersLost', sort: 'day',
      }).toString()
      return mapYouTubeAnalytics(await getProviderJson(transport,address,'youtube',token),currency)
    },
  }
}
