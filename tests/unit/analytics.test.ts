import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AnalyticsProviderError, analyticsCollectors, mapLinkedInShareStatistics, mapMetaPageInsights, mapYouTubeAnalytics } from '../../server/analytics.ts'

test('Meta maps current supported metric names and ignores deprecated unique metrics', () => {
  const result = mapMetaPageInsights({ data: [
    { name: 'page_posts_impressions', values: [{ value: 10, end_time: '2026-12-01T00:00:00+0000' }] },
    { name: 'page_posts_impressions_paid', values: [{ value: 3, end_time: '2026-12-01T00:00:00+0000' }] },
    { name: 'page_posts_impressions_unique', values: [{ value: 2, end_time: '2026-12-01T00:00:00+0000' }] },
  ] })
  assert.deepEqual(result.map(row => [row.metric, row.value, row.paidType]), [
    ['impressions', 10, 'total'], ['impressions', 3, 'paid'],
  ])
})

test('LinkedIn statistics preserve metric mapping and reject malformed provider data', () => {
  const result = mapLinkedInShareStatistics({ elements: [{ totalShareStatistics: {
    impressionCount: 30, uniqueImpressionsCount: 20, likeCount: 4, commentCount: 2, shareCount: 1, engagement: 0.23,
  } }] }, '2026-12-02')
  assert.deepEqual(result.map(row => [row.metric, row.value]), [
    ['impressions', 30], ['reach', 20], ['likes', 4], ['comments', 2], ['shares', 1],
  ])
  assert.throws(() => mapLinkedInShareStatistics({ elements: 'bad' }, '2026-12-02'), AnalyticsProviderError)
})

test('YouTube maps day columns and minutes to seconds without treating missing metrics as zero', () => {
  const result = mapYouTubeAnalytics({ columnHeaders: [{ name: 'day' }, { name: 'views' },
    { name: 'estimatedMinutesWatched' }, { name: 'subscribersGained' }], rows: [['2026-12-03', 12, 2.5, 1]] })
  assert.deepEqual(result.map(row => [row.metric, row.value, row.metricPeriod]), [
    ['video_views', 12, '2026-12-03'], ['watch_time_seconds', 150, '2026-12-03'], ['followers_gained', 1, '2026-12-03'],
  ])
  assert.deepEqual(mapYouTubeAnalytics({ columnHeaders: [{ name: 'day' }, { name: 'unknownFutureMetric' }],
    rows: [['2026-12-03', 1]] }), [])
})

test('YouTube estimated revenue needs a validated ISO currency code', () => {
  const payload = { columnHeaders: [{ name: 'day' }, { name: 'estimatedRevenue' }], rows: [['2026-12-03', 2.75]] }
  assert.throws(() => mapYouTubeAnalytics(payload), AnalyticsProviderError)
  assert.deepEqual(mapYouTubeAnalytics(payload, 'INR').map(row => [row.metric, row.value, row.currency]),
    [['estimated_revenue', 2.75, 'INR']])
})

test('collectors use fixed official hosts, bearer headers, current versions and bounded ranges', async () => {
  const seen: Array<{ url: URL; init: RequestInit }> = []
  const mock: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const requestInit = init ?? {}
    seen.push({ url, init: requestInit })
    if (url.hostname === 'graph.facebook.com') return Response.json({ data: [{ name: 'page_posts_impressions_paid',
      values: [{ value: 7, end_time: '2026-12-03T00:00:00+0000' }] }] })
    if (url.hostname === 'api.linkedin.com') return Response.json({ elements: [{
      timeRange: { start: Date.parse('2026-12-03T00:00:00Z') }, totalShareStatistics: { impressionCount: 8 },
    }] })
    return Response.json({ columnHeaders: [{ name: 'day' }, { name: 'views' }], rows: [['2026-12-03', 9]] })
  }
  const collectors = analyticsCollectors(mock)
  assert.equal((await collectors.metaPage('synthetic-token','12345','2026-12-01','2026-12-03'))[0].paidType, 'paid')
  assert.equal((await collectors.linkedInOrganization('synthetic-token','urn:li:organization:123','2026-12-01','2026-12-03'))[0].paidType, 'organic')
  assert.equal((await collectors.youtubeChannel('synthetic-token','2026-12-01','2026-12-03'))[0].value, 9)
  assert.deepEqual(seen.map(({ url }) => url.hostname), ['graph.facebook.com','api.linkedin.com','youtubeanalytics.googleapis.com'])
  assert.ok(seen.every(({ url, init }) => new Headers(init.headers).get('authorization') === 'Bearer synthetic-token' && !url.search.includes('token')))
  assert.equal(new Headers(seen[1].init.headers).get('linkedin-version'), '202611')
  assert.equal(seen[2].url.searchParams.get('dimensions'), 'day')
  await assert.rejects(collectors.metaPage('synthetic-token','12345','2026-01-01','2026-12-03'), AnalyticsProviderError)
})

test('collector classifies denied authorization and rate limits without inventing measurements', async () => {
  const denied = analyticsCollectors(async () => new Response('{}', { status: 403 }))
  await assert.rejects(denied.youtubeChannel('synthetic-token','2026-12-01','2026-12-03'), error =>
    error instanceof AnalyticsProviderError && error.reason === 'permission_denied')
  const limited = analyticsCollectors(async () => new Response('{}', { status: 429, headers: { 'retry-after': '30' } }))
  await assert.rejects(limited.metaPage('synthetic-token','12345','2026-12-01','2026-12-03'), error =>
    error instanceof AnalyticsProviderError && error.reason === 'rate_limited' && error.retryAfter === '30')
  assert.deepEqual(mapYouTubeAnalytics({ columnHeaders: [{ name: 'day' }, { name: 'views' }] }), [])
})
