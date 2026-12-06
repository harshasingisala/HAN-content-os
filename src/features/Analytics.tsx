import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { ActionForm, Empty, Notice, Panel, value } from '../components/forms'
import { data, done, type Db } from '../lib/api'
import { formatLocal, todayInTimezone } from '../lib/domain'
import type { AnalyticsAggregate, AnalyticsMetric, Campaign, Client, Content, Publication, PublicationVariant, SocialAccount } from '../lib/database'

const rowSchema = z.object({ code: z.string(), label: z.string(), unit: z.enum(['count','seconds','minutes','ratio','currency']),
  aggregation: z.string(), paid_breakdown: z.boolean(), description: z.string(), active: z.boolean() })
const aggregateSchema = z.array(z.object({ metric_code: z.string(), label: z.string(), unit: z.string(), currency_code: z.string().nullable(),
  paid_type: z.string(), total: z.number(), latest_at: z.string(), source_count: z.number(), source_labels: z.array(z.string()) }))
const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export function Analytics({ db, client }: { db: Db; client: Client }) {
  const today = todayInTimezone(client.timezone)
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [dimension, setDimension] = useState('client')
  const [dimensionId, setDimensionId] = useState('')
  const [metric, setMetric] = useState('impressions')
  const metrics = useQuery({ queryKey: ['analytics-metric-dictionary'], queryFn: async () =>
    data(await db.from('analytics_metric_dictionary').select('*').eq('active', true).order('label')).map(row => rowSchema.parse(row) as AnalyticsMetric) })
  const dimensions = useQuery({ queryKey: ['analytics-dimensions', client.id], queryFn: async () => {
    const [campaigns, content, accounts, publications] = await Promise.all([
      db.from('campaigns').select('id,name').eq('organization_id', client.organization_id).eq('client_id', client.id).order('name').limit(200),
      db.from('content_items').select('id,title').eq('organization_id', client.organization_id).eq('client_id', client.id).order('updated_at', { ascending: false }).limit(200),
      db.from('social_accounts').select('id,name,platform,connection_id').eq('organization_id', client.organization_id).eq('client_id', client.id).order('name').limit(200),
      db.from('publications').select('id,variant_id,account_id,status,published_at').eq('organization_id', client.organization_id).eq('client_id', client.id)
        .in('status',['manually_confirmed','provider_confirmed']).order('published_at',{ascending:false}).limit(200),
    ])
    const published=data(publications) as Pick<Publication,'id'|'variant_id'|'account_id'|'status'|'published_at'>[]
    const variants=published.length?data(await db.from('publication_variants').select('id,content_id').eq('organization_id',client.organization_id)
      .eq('client_id',client.id).in('id',published.map(row=>row.variant_id))) as Pick<PublicationVariant,'id'|'content_id'>[]:[]
    const publicationAccounts=published.length?data(await db.from('social_accounts').select('id,name,platform').eq('organization_id',client.organization_id)
      .eq('client_id',client.id).in('id',published.map(row=>row.account_id))) as Pick<SocialAccount,'id'|'name'|'platform'>[]:[]
    const publicationContent=variants.length?data(await db.from('content_items').select('id,title').eq('organization_id',client.organization_id)
      .eq('client_id',client.id).in('id',variants.map(row=>row.content_id))) as Pick<Content,'id'|'title'>[]:[]
    const variantById=new Map(variants.map(row=>[row.id,row])),titleById=new Map(publicationContent.map(row=>[row.id,row.title]))
    const accountById=new Map(publicationAccounts.map(row=>[row.id,row]))
    return { campaigns: data(campaigns) as Pick<Campaign,'id'|'name'>[], content: data(content) as Pick<Content,'id'|'title'>[],
      accounts: data(accounts) as Pick<SocialAccount,'id'|'name'|'platform'|'connection_id'>[],
      publications:published.map(row=>({id:row.id,label:`${titleById.get(variantById.get(row.variant_id)?.content_id??'')??'Published content'} · ${accountById.get(row.account_id)?.name??'Social account'} · ${row.published_at?formatLocal(row.published_at,client.timezone):'time unavailable'}`})) }
  } })
  const connections = useQuery({ queryKey: ['analytics-connections', client.id], queryFn: async () => data(await db.from('integration_connections')
    .select('id,provider,status').eq('organization_id', client.organization_id).eq('client_id', client.id)) })
  const [syncJob, setSyncJob] = useState('')
  const validPeriod = dateString.safeParse(from).success && dateString.safeParse(to).success && from <= to
  const hasScope = dimension === 'client' || Boolean(dimensionId)
  const readyToAggregate = validPeriod && hasScope
  const aggregates = useQuery({ queryKey: ['analytics-aggregate', client.id, from, to, dimension, dimensionId], enabled: readyToAggregate, queryFn: async () =>
      aggregateSchema.parse(data(await db.rpc('analytics_aggregate', { org: client.organization_id, client: client.id,
        period_from: from, period_to: to, dimension, dimension_id: dimension === 'client' ? null : dimensionId }))) as AnalyticsAggregate[] })
  const snapshots = useQuery({ queryKey: ['analytics-snapshots', client.id], queryFn: async () => data(await db.from('analytics_snapshots')
    .select('id,source,source_label,status,period_start,period_end,collected_at').eq('organization_id', client.organization_id)
    .eq('client_id', client.id).order('collected_at', { ascending: false }).limit(20)) })
  const latestSnapshot = snapshots.data?.[0]
  const gaps = useQuery({ queryKey: ['analytics-gaps', client.id, latestSnapshot?.id], enabled: Boolean(latestSnapshot),
    queryFn: async () => data(await db.from('analytics_metric_gaps').select('metric_code,reason')
      .eq('organization_id', client.organization_id).eq('client_id', client.id).eq('snapshot_id', latestSnapshot!.id).order('metric_code')) })
  const syncStatus = useQuery({ queryKey: ['analytics-sync-status', client.id, syncJob], enabled: Boolean(syncJob),
    queryFn: async () => data(await db.rpc('analytics_collection_status', { org: client.organization_id, client: client.id, requested_job: syncJob }))[0] ?? null,
    refetchInterval: query => query.state.data && ['succeeded','blocked','dead'].includes(query.state.data.status) ? false : 3000 })
  const refetchAggregates = aggregates.refetch
  const refetchSnapshots = snapshots.refetch
  useEffect(() => {
    if (syncStatus.data?.status === 'succeeded') {
      if (readyToAggregate) void refetchAggregates()
      void refetchSnapshots()
    }
  }, [syncStatus.data?.status, readyToAggregate, refetchAggregates, refetchSnapshots])
  const selectedMetric = metrics.data?.find(row => row.code === metric)
  const selectedDimensionItems = dimensions.data?.[dimension === 'publication'?'publications':dimension === 'campaign' ? 'campaigns' : dimension === 'content' ? 'content' : 'accounts'] ?? []
  return <div className="stack">
    <Panel title="Analytics overview">
      <Notice error={metrics.error} /><Notice error={aggregates.error} /><Notice error={snapshots.error} />
      <div className="button-row"><label>From<input aria-label="Analytics start date" type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
        <label>Through<input aria-label="Analytics end date" type="date" value={to} onChange={event => setTo(event.target.value)} /></label>
        <label>Scope<select aria-label="Analytics scope" value={dimension} onChange={event => { setDimension(event.target.value); setDimensionId('') }}>
          <option value="client">Workspace</option><option value="campaign">Campaign</option><option value="content">Post</option><option value="account">Social account</option><option value="publication">Published destination</option>
        </select></label>
        {dimension !== 'client' && <label>Record<select aria-label="Analytics scoped record" value={dimensionId} onChange={event => setDimensionId(event.target.value)}>
          <option value="">Select a record</option>{selectedDimensionItems.map(item => <option key={item.id} value={item.id}>{'label' in item?item.label:'name' in item ? item.name : item.title}</option>)}
        </select></label>}
        {dimension==='publication'&&<small>Only confirmed publications appear. Provider account metrics remain account-scoped.</small>}
      </div>
      {!validPeriod && <p role="status">Choose a valid start and end date.</p>}
      {validPeriod && !hasScope && <p role="status">Select a record to view saved measurements.</p>}
      {readyToAggregate && aggregates.isPending && <p role="status">Loading saved measurements…</p>}
      {!aggregates.isPending && aggregates.data?.length === 0 && <Empty>No measurements are available for this period. Missing provider access is not recorded as zero.</Empty>}
      {!!aggregates.data?.length && <ul className="rows">{aggregates.data.map(row => <li key={[row.metric_code,row.currency_code,row.paid_type].join(':')}>
        <div><strong>{row.label}</strong><small>{row.paid_type} · {row.source_labels.join(', ')}</small><small>Last source update {formatLocal(row.latest_at, client.timezone)}</small></div>
        <strong>{row.unit === 'currency' ? new Intl.NumberFormat(undefined, { style: 'currency', currency: row.currency_code ?? 'USD' }).format(row.total) :
          new Intl.NumberFormat().format(row.total)} {row.unit === 'currency' ? '' : row.unit}</strong>
      </li>)}</ul>}
    </Panel>
    <Panel title="Record a manual measurement">
      <p>Manual values retain a clear source label and are stored in a separate immutable snapshot.</p>
      <Notice error={dimensions.error} />
      {dimension==='publication'&&!dimensions.isPending&&!selectedDimensionItems.length&&<Empty>Confirm a publication before recording destination-level measurements.</Empty>}
      <ActionForm label="Save manual measurement" success="Manual measurement saved." onSave={async form => {
        const metricValue = z.coerce.number().finite().nonnegative().safeParse(value(form,'amount'))
        const periodFrom = dateString.safeParse(value(form,'period_from'))
        const periodTo = dateString.safeParse(value(form,'period_to'))
        if (!metricValue.success || !periodFrom.success || !periodTo.success || periodFrom.data > periodTo.data) throw new Error('Enter a valid amount and period.')
        if (!selectedMetric) throw new Error('Choose a known metric.')
        const selectedId = value(form, 'dimension_id') || null
        if (dimension !== 'client' && !selectedId) throw new Error('Choose the record this measurement describes.')
        const common={ org: client.organization_id, client: client.id,
          snapshot: crypto.randomUUID(), idempotency: crypto.randomUUID(), period_from: periodFrom.data, period_to: periodTo.data,
          metric: selectedMetric.code, amount: metricValue.data, currency: selectedMetric.unit === 'currency' ? value(form, 'currency').trim().toUpperCase() : null,
          paid: value(form, 'paid_type') }
        done(dimension==='publication'?await db.rpc('record_manual_publication_analytics',{...common,publication:selectedId!}):
          await db.rpc('record_manual_analytics_snapshot',{...common,dimension,dimension_id:selectedId}))
      }}>
        <label>Metric<select name="metric" value={metric} onChange={event => setMetric(event.target.value)}>{metrics.data?.map(row =>
          <option key={row.code} value={row.code}>{row.label} · {row.unit}</option>)}</select></label>
        {selectedMetric && <small>{selectedMetric.description}</small>}
        <label>Value<input name="amount" type="number" required min="0" step="0.000001" /></label>
        {selectedMetric?.unit === 'currency' && <label>ISO currency code<input name="currency" required minLength={3} maxLength={3} pattern="[A-Za-z]{3}" /></label>}
        <div className="button-row"><label>Period start<input name="period_from" type="date" required defaultValue={today} /></label>
          <label>Period end<input name="period_to" type="date" required defaultValue={today} /></label></div>
        <label>Source classification<select name="paid_type"><option value="unknown">Unspecified</option><option value="organic">Organic</option>
          <option value="paid">Paid</option><option value="total">Total</option></select></label>
        <label>Measurement level<select value={dimension} onChange={event => { setDimension(event.target.value); setDimensionId('') }}><option value="client">Workspace</option>
          <option value="campaign">Campaign</option><option value="content">Post</option><option value="account">Social account</option><option value="publication">Published destination</option></select></label>
        {dimension !== 'client' && <label>{dimension==='publication'?'Confirmed publication':'Record'}<select name="dimension_id" required value={dimensionId} onChange={event => setDimensionId(event.target.value)}><option value="" disabled>Select record</option>
          {selectedDimensionItems.map(item => <option key={item.id} value={item.id}>{'label' in item?item.label:'name' in item ? item.name : item.title}</option>)}</select></label>}
      </ActionForm>
    </Panel>
    <Panel title="Collection and freshness">
      {snapshots.isPending && <p role="status">Loading collection history…</p>}
      {snapshots.data?.length === 0 && <Empty>No provider or manual snapshots exist. Provider collection requires an authorized connection.</Empty>}
      {latestSnapshot?.status === 'partial' && <p role="status">Latest snapshot is partial. Metrics without a recorded value remain missing, not zero.</p>}
      <Notice error={gaps.error} />
      {!!gaps.data?.length && <details><summary>Missing values in latest snapshot ({gaps.data.length})</summary>
        <ul>{gaps.data.map(gap => <li key={gap.metric_code}>{metrics.data?.find(row => row.code === gap.metric_code)?.label ?? gap.metric_code}: {gap.reason.replaceAll('_',' ')}</li>)}</ul>
      </details>}
      <ul className="rows">{snapshots.data?.map(row => <li key={row.id}><div><strong>{row.source_label}</strong>
        <small>{row.source} · {row.status} · {row.period_start} to {row.period_end}</small></div><time dateTime={row.collected_at}>{formatLocal(row.collected_at, client.timezone)}</time></li>)}</ul>
      <Notice error={connections.error} /><Notice error={syncStatus.error} />
      {syncJob && syncStatus.data && <p role="status">Sync {syncStatus.data.status} · {syncStatus.data.provider} · attempt {syncStatus.data.attempt_count}</p>}
      {syncJob && syncStatus.isPending && <p role="status">Loading collection job…</p>}
      <h3>Provider collection</h3>
      {(dimensions.data?.accounts ?? []).filter(account => account.connection_id &&
        connections.data?.some(connection => connection.id === account.connection_id && connection.status === 'authorized')).length === 0 &&
        <Empty>No authorized social accounts are available to collect analytics from.</Empty>}
      <ul className="rows">{(dimensions.data?.accounts ?? []).filter(account => account.connection_id &&
        connections.data?.some(connection => connection.id === account.connection_id && connection.status === 'authorized')).map(account =>
        <li key={account.id}><div><strong>{account.name}</strong><small>{account.platform} · provider authorization is active</small></div>
          <ActionForm label="Queue analytics sync" success="Durable collection job queued." onSave={async () => {
            const start = dateString.parse(from); const end = dateString.parse(to)
            if (start > end) throw new Error('Choose a valid analytics period.')
            const id = data(await db.rpc('request_analytics_sync', { org: client.organization_id, client: client.id, account: account.id,
              request_id: crypto.randomUUID(), period_from: start, period_to: end }))
            setSyncJob(id)
          }} />
        </li>)}
      </ul>
    </Panel>
  </div>
}
