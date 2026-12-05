import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ActionForm, Empty, Notice, Panel, TimezoneField, value } from '../components/forms'
import { bucket, data, done, downloadAssetManifest, listCampaigns, listContent } from '../lib/api'
import type { Db } from '../lib/api'
import type { Client, Content, FinanceSummary, IntegrationConnection, Publication, ReportSnapshot } from '../lib/database'
import { clientSchema, formatLocal, nameSchema, todayInTimezone } from '../lib/domain'
import { formatExactMoney } from '../lib/finance'
import { ContentFields, contentValues, Download, StatusBadge } from './ContentDetail'

export function ClientForm({ db, org, client, onCreated }: { db: Db; org: string; client?: Client; onCreated?: (id: string) => void }) {
  return <ActionForm reset={!client} label={client ? 'Save workspace settings' : 'Create workspace'} onSave={async values => {
    const settings = clientSchema.parse({ name: value(values, 'name'), timezone: value(values, 'timezone') })
    if (client) data(await db.from('clients').update(settings).eq('id', client.id).eq('organization_id', org).select('id').single())
    else {
      const created = data(await db.from('clients').insert({ ...settings, organization_id: org }).select('id').single())
      onCreated?.(created.id)
    }
  }}><label>Workspace name<input name="name" required maxLength={120} defaultValue={client?.name} /></label>
    <TimezoneField initial={client?.timezone} />
  </ActionForm>
}

export function Campaigns({ db, client }: { db: Db; client: Client }) {
  const campaigns = useQuery({ queryKey: ['campaigns', client.id], queryFn: () => listCampaigns(db, client.organization_id, client.id) })
  return <Panel title="Campaigns">
    <ActionForm label="Create campaign" onSave={async form => done(await db.from('campaigns').insert({
      organization_id: client.organization_id, client_id: client.id, name: nameSchema.parse(value(form, 'campaign')),
    }))}><label>Campaign name<input name="campaign" required maxLength={120} /></label></ActionForm>
    <Notice error={campaigns.error} />
    {campaigns.isPending && <p role="status">Loading campaigns…</p>}
    {campaigns.data?.length === 0 && <Empty>No campaigns yet.</Empty>}
    {campaigns.data && <ul className="rows">{campaigns.data.map(campaign => <li key={campaign.id}>
      <details><summary>{campaign.name}</summary><ActionForm label="Rename campaign" reset={false} onSave={async form => {
        data(await db.from('campaigns').update({ name: nameSchema.parse(value(form, 'rename')) })
          .eq('id', campaign.id).eq('client_id', client.id).select('id').single())
      }}><label>New campaign name<input name="rename" required maxLength={120} defaultValue={campaign.name} /></label></ActionForm></details>
    </li>)}</ul>}
  </Panel>
}

export function NewContent({ db, client, onOpen }: { db: Db; client: Client; onOpen: (item: Content) => void }) {
  const campaigns = useQuery({ queryKey: ['campaigns', client.id], queryFn: () => listCampaigns(db, client.organization_id, client.id) })
  return <Panel title="New content">
    <Notice error={campaigns.error} />
    {campaigns.isPending && <p role="status">Loading campaigns…</p>}
    {campaigns.data?.length === 0 && <Empty>Create a campaign first.</Empty>}
    {!!campaigns.data?.length && <ActionForm label="Create content" onSave={async form => {
      const item = data(await db.from('content_items').insert({
        organization_id: client.organization_id, client_id: client.id, campaign_id: value(form, 'campaign'),
        ...contentValues(form, client.timezone),
      }).select('*').single())
      onOpen(item)
    }}><label>Content campaign<select name="campaign" required defaultValue=""><option value="" disabled>Choose campaign</option>
      {campaigns.data.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}</select></label>
      <ContentFields timezone={client.timezone} />
    </ActionForm>}
  </Panel>
}

export function ContentList({ db, client, onOpen, review = false }: { db: Db; client: Client; onOpen: (item: Content) => void; review?: boolean }) {
  const [page, setPage] = useState(0)
  const result = useQuery({ queryKey: ['content', client.id, page, review], queryFn: () => listContent(db, client.organization_id, client.id, page, review) })
  return <Panel title={review ? 'Awaiting internal review' : 'Content in this workspace'}>
    <Notice error={result.error} />
    {result.isPending && <p role="status">Loading content…</p>}
    {result.data?.length === 0 && <Empty>{review ? 'No content awaiting review.' : 'No content on this page.'}</Empty>}
    {result.data && <ul className="rows">{result.data.map(item => <li key={item.id}>
      <div><button className="text-button" onClick={() => onOpen(item)}>{item.title}</button><small>{formatLocal(item.scheduled_at, client.timezone)}</small></div>
      <StatusBadge status={item.status} />
    </li>)}</ul>}
    {(page > 0 || result.data?.length === 25) && <div className="button-row">
      <button disabled={page === 0 || result.isPending} onClick={() => setPage(page - 1)}>Previous page</button>
      <button disabled={result.data?.length !== 25} onClick={() => setPage(page + 1)}>Next page</button>
    </div>}
  </Panel>
}

export function AssetLibrary({ db, client }: { db: Db; client: Client }) {
  const [page, setPage] = useState(0)
  const assets = useQuery({ queryKey: ['assets', client.id, page], queryFn: async () => data(await db.from('asset_versions').select('*')
    .eq('client_id', client.id).not('ready_at', 'is', null).order('created_at', { ascending: false }).order('id').range(page * 25, page * 25 + 24)) })
  const assetIds = assets.data?.map(asset => asset.id) ?? []
  const verification = useQuery({ queryKey: ['asset-verification', client.id, assetIds], enabled: assetIds.length > 0,
    queryFn: async () => data(await db.from('asset_verifications').select('asset_id,scan_status')
      .eq('organization_id', client.organization_id).eq('client_id', client.id).in('asset_id', assetIds)),
  })
  const pending = useQuery({ queryKey: ['pending-assets', client.id],
    queryFn: async () => data(await db.from('asset_versions').select('id,original_name')
      .eq('organization_id', client.organization_id).eq('client_id', client.id)
      .is('ready_at', null).is('cleaned_at', null).order('created_at').limit(50)),
  })
  const scanText = { clean: 'Malware scan passed', infected: 'Malware detected', unavailable: 'Scanner unavailable', failed: 'Scan failed' }
  return <Panel title="Private asset library">
    <Notice error={assets.error} />
    <Notice error={verification.error} />
    <Notice error={pending.error} />
    {!!assets.data?.length && <ActionForm label="Export asset manifest" onSave={() => downloadAssetManifest(db, client)} />}
    {assets.isPending && <p role="status">Loading assets…</p>}
    {assets.data?.length === 0 && <Empty>Attach an image to content to add it here.</Empty>}
    <ul className="rows">{assets.data?.map(asset => {
      const scan = verification.data?.find(row => row.asset_id === asset.id)?.scan_status
      return <li key={asset.id}><div><strong>{asset.original_name}</strong>
      {scan && <small>{scanText[scan]}</small>}
      <small>{asset.mime_type} · {Math.ceil(asset.byte_size / 1024)} KB · revision {asset.attached_revision}</small></div>
      {scan !== 'infected' && <Download db={db} asset={asset} />}
      {scan !== 'infected' && scan !== 'clean' && <ActionForm label="Verify stored file" success="Stored file metadata verified."
        onSave={async () => {
          const resultSession = await db.auth.getSession()
          done(resultSession)
          const { session } = resultSession.data
          if (!session) throw new Error('Sign in to verify the stored file.')
          const result = await fetch('/api/assets/' + asset.id + '/verify', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + session.access_token, 'content-type': 'application/json' },
            body: JSON.stringify({ organizationId: client.organization_id, clientId: client.id }),
          })
          if (!result.ok) {
            const failure = await result.json().catch(() => null)
            throw new Error(failure?.error ?? 'Media verification is currently unavailable.')
          }
        }} />}
    </li>})}</ul>
    {(page > 0 || assets.data?.length === 25) && <div className="button-row"><button disabled={!page || assets.isPending} onClick={() => setPage(page - 1)}>Previous page</button>
      <button disabled={assets.data?.length !== 25} onClick={() => setPage(page + 1)}>Next page</button></div>}
    {!!pending.data?.length && <section>
      <h3>Incomplete uploads</h3>
      <ul className="rows">{pending.data.map(asset => <li key={asset.id}><strong>{asset.original_name}</strong>
        <ActionForm label="Discard incomplete upload" onSave={async () => {
          const key = data(await db.rpc('abandon_asset', { asset: asset.id }))
          done(await db.storage.from(bucket).remove([key]))
          done(await db.rpc('finish_asset_cleanup', { asset: asset.id }))
        }} />
      </li>)}</ul>
    </section>}
  </Panel>
}

const eventName = (event: string) => event.replaceAll('_', ' ').replace('.', ' · ')
export function ActivityHistory({ db, client }: { db: Db; client: Client }) {
  const [page, setPage] = useState(0)
  const logs = useQuery({ queryKey: ['activity', client.id, page], queryFn: async () => data(await db.from('activity_logs')
    .select('*').eq('client_id', client.id).order('created_at', { ascending: false }).order('id').range(page * 25, page * 25 + 24)) })
  return <Panel title="Workspace activity">
    <Notice error={logs.error} />
    {logs.isPending && <p role="status">Loading history…</p>}
    {logs.data?.length === 0 && <Empty>No activity on this page.</Empty>}
    <ul className="rows">{logs.data?.map(entry => <li key={entry.id}>
      <div><strong>{eventName(entry.event)}{entry.revision && ' · revision ' + entry.revision}</strong>
      <small title={entry.actor_id}>Administrator {entry.actor_id}</small>
      <small title={entry.entity_id}>Record {entry.entity_id}</small></div>
      <time dateTime={entry.created_at}>{formatLocal(entry.created_at, client.timezone)}</time>
    </li>)}</ul>
    {(page > 0 || logs.data?.length === 25) && <div className="button-row"><button disabled={!page || logs.isPending} onClick={() => setPage(page - 1)}>Previous page</button>
      <button disabled={logs.data?.length !== 25} onClick={() => setPage(page + 1)}>Next page</button></div>}
  </Panel>
}

export function Directory({ db, org, owner }: { db: Db; org: string; owner: boolean }) {
  const team = useQuery({ queryKey: ['directory', org], queryFn: async () => data(await db.from('team_members').select('*')
    .eq('organization_id', org).order('name').limit(200)) })
  return <Panel title="Team directory">
    {owner && <ActionForm label="Add team member" onSave={async form => done(await db.from('team_members').insert({
      organization_id: org, name: nameSchema.parse(value(form, 'member')),
    }))}><label>Team member name<input name="member" required maxLength={120} /></label></ActionForm>}
    <Notice error={team.error} />
    {team.isPending && <p role="status">Loading directory…</p>}
    {team.data?.length === 0 && <Empty>No team members yet.</Empty>}
    <ul className="rows">{team.data?.map(member => <li key={member.id}>{member.name}</li>)}</ul>
  </Panel>
}

export function CommandCenter({ db, client, onOpen, onNavigate }: { db: Db; client: Client; onOpen: (item: Pick<Content,'id'>) => void;
  onNavigate:(page:'Content'|'Calendar'|'Assets'|'Approvals'|'Publishing'|'Analytics'|'CRM'|'Finance'|'AI Studio'|'Reports'|'Integrations')=>void }) {
  const dashboardDate=todayInTimezone(client.timezone),monthStart=dashboardDate.slice(0,7)+'-01'
  const overview=useQuery({queryKey:['command-center',client.organization_id,client.id,monthStart,dashboardDate],queryFn:async()=>{
    const now=new Date().toISOString(),scope=(query:ReturnType<typeof db.from>)=>query.eq('organization_id',client.organization_id).eq('client_id',client.id)
    const [campaigns,content,review,assets,scheduled,leads,convertedLeads,followUps,pendingAi,snapshots,connections,recentContent,recentPublications,reports,finance]=await Promise.all([
      scope(db.from('campaigns').select('id',{count:'exact',head:true})),
      scope(db.from('content_items').select('id',{count:'exact',head:true})),
      scope(db.from('content_items').select('id',{count:'exact',head:true}).eq('status','internal_review')),
      scope(db.from('asset_versions').select('id',{count:'exact',head:true}).not('ready_at','is',null)),
      scope(db.from('publications').select('id',{count:'exact',head:true}).in('status',['scheduled','queued'])),
      scope(db.from('leads').select('id',{count:'exact',head:true})),
      scope(db.from('leads').select('id',{count:'exact',head:true}).not('converted_at','is',null)),
      scope(db.from('lead_activities').select('id',{count:'exact',head:true}).eq('kind','follow_up').is('completed_at',null).lte('due_at',now)),
      scope(db.from('ai_generations').select('id',{count:'exact',head:true}).eq('review_status','pending')),
      scope(db.from('analytics_snapshots').select('id,source_label,status,collected_at,period_start,period_end').order('collected_at',{ascending:false}).limit(1)),
      scope(db.from('integration_connections').select('id,provider,status,health').neq('status','disconnected').order('provider')),
      scope(db.from('content_items').select('id,title,status,scheduled_at,updated_at').eq('status','internal_review').order('updated_at',{ascending:true}).limit(5)),
      scope(db.from('publications').select('id,status,scheduled_at').in('status',['scheduled','queued','provider_failed','reconcile_required'])
        .order('scheduled_at',{ascending:true}).limit(5)),
      scope(db.from('report_snapshots').select('*').order('created_at',{ascending:false}).limit(1)),
      db.rpc('finance_period_summary',{org:client.organization_id,client:client.id,period_from:monthStart,period_to:dashboardDate}),
    ])
    for(const result of [campaigns,content,review,assets,scheduled,leads,convertedLeads,followUps,pendingAi,snapshots,connections,recentContent,recentPublications,reports,finance])done(result)
    return {campaigns:campaigns.count??0,content:content.count??0,review:review.count??0,assets:assets.count??0,scheduled:scheduled.count??0,
      leads:leads.count??0,convertedLeads:convertedLeads.count??0,followUps:followUps.count??0,pendingAi:pendingAi.count??0,
      monthlyFinance:(finance.data??[]) as FinanceSummary[],latestSnapshot:snapshots.data?.[0]??null,
      latestReport:(reports.data?.[0]??null) as ReportSnapshot|null,
      reviewItems:(recentContent.data??[]) as Pick<Content,'id'|'title'|'status'|'scheduled_at'|'updated_at'>[],
      publicationItems:(recentPublications.data??[]) as Pick<Publication,'id'|'status'|'scheduled_at'>[],
      connections:(connections.data??[]) as Pick<IntegrationConnection,'id'|'provider'|'status'|'health'>[]}
  }})
  return <div className="stack">
    <Notice error={overview.error} />
    {overview.isPending&&<p role="status">Loading saved workspace activity…</p>}
    {overview.data&&<><dl className="metrics">{[
      {label:'Campaigns',value:overview.data.campaigns,page:'Content' as const},
      {label:'Content items',value:overview.data.content,page:'Calendar' as const},
      {label:'Awaiting review',value:overview.data.review,page:'Approvals' as const},
      {label:'Scheduled publishing',value:overview.data.scheduled,page:'Publishing' as const},
      {label:'Private assets',value:overview.data.assets,page:'Assets' as const},
      {label:'CRM leads',value:overview.data.leads,page:'CRM' as const},
      {label:'Converted leads (all time)',value:overview.data.convertedLeads,page:'CRM' as const},
      {label:'Overdue follow-ups',value:overview.data.followUps,page:'CRM' as const},
      {label:'AI drafts awaiting review',value:overview.data.pendingAi,page:'AI Studio' as const},
    ].map(metric=><div key={metric.label}><dt>{metric.label}</dt><dd><button className="metric-link" type="button" onClick={()=>onNavigate(metric.page)}>{metric.value}</button></dd></div>)}</dl>
    <div className="columns">
      <Panel title="Needs attention"><h3>Content approvals</h3>{overview.data.reviewItems.length?<ul className="rows">{overview.data.reviewItems.map(item=><li key={item.id}>
        <button className="text-button" onClick={()=>onOpen(item)}>{item.title}</button><small>Updated {formatLocal(item.updated_at,client.timezone)}</small></li>)}</ul>:<Empty>No content is waiting for review.</Empty>}
        <button type="button" onClick={()=>onNavigate('Approvals')}>Open approvals</button>
        <h3>Publishing queue</h3>{overview.data.publicationItems.length?<ul className="rows">{overview.data.publicationItems.map(item=><li key={item.id}><div><strong>{item.status.replaceAll('_',' ')}</strong>
          <small>{item.scheduled_at?formatLocal(item.scheduled_at,client.timezone):'Schedule unavailable'} · record {item.id}</small></div><button type="button" onClick={()=>onNavigate('Publishing')}>Review</button></li>)}</ul>:
          <Empty>No scheduled, queued or failed publishing records.</Empty>}
      </Panel>
      <Panel title="Connected data freshness"><h3>Analytics</h3>{overview.data.latestSnapshot?<p>{overview.data.latestSnapshot.source_label} · {overview.data.latestSnapshot.status} · collected {formatLocal(overview.data.latestSnapshot.collected_at,client.timezone)} · period {overview.data.latestSnapshot.period_start} to {overview.data.latestSnapshot.period_end}</p>:
        <Empty>No analytics snapshots are saved. Unconnected sources are not shown as zero.</Empty>}<button type="button" onClick={()=>onNavigate('Analytics')}>Open analytics</button>
        <h3>Client finances · {monthStart} to {dashboardDate}</h3>{overview.data.monthlyFinance.length?<ul className="rows">{overview.data.monthlyFinance.map(row=><li key={row.currency_code}>
          <div><strong>{row.currency_code} · net sales {formatExactMoney(row.net_sales,row.currency_code)}</strong>
            <small>Marketing cost {formatExactMoney(row.marketing_cost,row.currency_code)} · attributed {row.attributed_revenue===null?'not calculated':formatExactMoney(row.attributed_revenue,row.currency_code)} ·
              unattributed {row.unattributed_revenue===null?'not calculated':formatExactMoney(row.unattributed_revenue,row.currency_code)}</small></div></li>)}</ul>:
          <Empty>No client sales or marketing costs are recorded this month. This is not a zero revenue claim.</Empty>}
        <button type="button" onClick={()=>onNavigate('Finance')}>Open client finance</button>
        <h3>Latest report</h3>{overview.data.latestReport?<p>{overview.data.latestReport.report_kind.replaceAll('_',' ')} · {overview.data.latestReport.period_start} to {overview.data.latestReport.period_end} · saved {formatLocal(overview.data.latestReport.created_at,client.timezone)}</p>:
          <Empty>No report snapshots have been saved.</Empty>}<button type="button" onClick={()=>onNavigate('Reports')}>Open reports</button>
        <h3>Integrations</h3>{overview.data.connections.length?<ul>{overview.data.connections.map(connection=><li key={connection.id}>{connection.provider}: {connection.status.replaceAll('_',' ')} · {connection.health}</li>)}</ul>:
          <Empty>No integration accounts have been connected.</Empty>}<button type="button" onClick={()=>onNavigate('Integrations')}>Manage integrations</button>
      </Panel>
    </div><div className="button-row"><button type="button" onClick={()=>onNavigate('Finance')}>Review finance and attribution</button>
      <button type="button" onClick={()=>onNavigate('Reports')}>Open saved reports</button><button type="button" onClick={()=>onNavigate('AI Studio')}>Open AI studio</button></div></>}
    <ContentList db={db} client={client} onOpen={onOpen} />
  </div>
}
