import { useMemo, useState } from 'react'
import { Temporal } from '@js-temporal/polyfill'
import { useQuery } from '@tanstack/react-query'
import type { Db } from '../lib/api'
import { data } from '../lib/api'
import type { Campaign, Client, Content, Publication, PublicationVariant, SocialAccount, SocialPlatform } from '../lib/database'
import { calendarMonth, formatLocal, localDate, todayInTimezone } from '../lib/domain'
import { Empty, Notice } from '../components/forms'

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const dateFormatter = new Intl.DateTimeFormat(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric',timeZone:'UTC'})
const dateLabel = (date: string) => dateFormatter.format(new Date(`${date}T00:00:00Z`))
const pageLimit = 500
type Entry = { id: string; content: Content; at: string; status: string; platform: SocialPlatform|null; account: string|null; source: 'content'|'publication' }
const platformNames: Record<SocialPlatform,string> = { instagram:'Instagram',facebook:'Facebook Pages',linkedin:'LinkedIn',youtube:'YouTube' }
const platformMarks: Record<SocialPlatform,string> = { instagram:'IG',facebook:'f',linkedin:'in',youtube:'YT' }
const statusNames: Record<string,string> = { internal_review:'In review',revision_required:'Needs revision',approved:'Approved',scheduled:'Scheduled',
  queued:'Queued',published:'Published',manually_confirmed:'Manually confirmed',provider_confirmed:'Published',provider_failed:'Failed',reconcile_required:'Reconcile' }

function shiftMonth(month: string, amount: number) {
  const date = new Date(`${month}-01T00:00:00Z`)
  date.setUTCMonth(date.getUTCMonth()+amount)
  return date.toISOString().slice(0,7)
}

function weekFor(date: string) {
  const first = new Date(`${date}T00:00:00Z`)
  first.setUTCDate(first.getUTCDate()-((first.getUTCDay()+6)%7))
  return Array.from({length:7},(_,index)=>{ const day=new Date(first);day.setUTCDate(first.getUTCDate()+index);return day.toISOString().slice(0,10) })
}

async function fetchByIds<T>(ids: Iterable<string>, fetchBatch: (ids: string[]) => Promise<T[]>) {
  const unique = [...new Set(ids)]
  const batches = Array.from({length: Math.ceil(unique.length / 100)}, (_, index) => unique.slice(index * 100, (index + 1) * 100))
  return (await Promise.all(batches.map(fetchBatch))).flat()
}

export function Calendar({ db, client, onOpen, onCreate, onNavigate }: { db: Db; client: Client; onOpen: (item: Content) => void;
  onCreate:()=>void;onNavigate:(page:'Content'|'CRM')=>void }) {
  const today = todayInTimezone(client.timezone)
  const [month,setMonth] = useState(today.slice(0,7))
  const [selectedDay,setSelectedDay] = useState(today)
  const [view,setView] = useState<'month'|'week'|'day'>('month')
  const [platform,setPlatform] = useState<'all'|SocialPlatform>('all')
  const [campaignId,setCampaignId] = useState('all')
  const calendar = calendarMonth(month,client.timezone)
  const { visibleStart, visibleEnd } = calendar
  const campaigns = useQuery({queryKey:['calendar-campaigns',client.id],queryFn:async()=>data(await db.from('campaigns').select('id,name')
    .eq('organization_id',client.organization_id).eq('client_id',client.id).order('name').limit(200)) as Pick<Campaign,'id'|'name'>[]})
  const result = useQuery({queryKey:['calendar',client.id,client.timezone,month],queryFn:async()=>{
    const [contentResponse,publicationResponse]=await Promise.all([
      db.from('content_items').select('*').eq('organization_id',client.organization_id).eq('client_id',client.id)
        .gte('scheduled_at',visibleStart).lt('scheduled_at',visibleEnd).not('status','in','(draft,archived,cancelled)')
        .order('scheduled_at').order('id').limit(pageLimit+1),
      db.from('publications').select('*').eq('organization_id',client.organization_id).eq('client_id',client.id)
        .gte('scheduled_at',visibleStart).lt('scheduled_at',visibleEnd).neq('status','cancelled').order('scheduled_at').order('id').limit(pageLimit+1),
    ])
    const allContent=data(contentResponse) as Content[],allPublications=data(publicationResponse) as Publication[]
    const content=allContent.slice(0,pageLimit),publications=allPublications.slice(0,pageLimit)
    const variants=await fetchByIds(publications.map(row=>row.variant_id),async ids=>data(await db.from('publication_variants').select('*')
      .eq('organization_id',client.organization_id).eq('client_id',client.id).in('id',ids)) as PublicationVariant[])
    const variantMap=new Map(variants.map(row=>[row.id,row]))
    const contentMap=new Map(content.map(row=>[row.id,row]))
    const [linkedContent,accounts]=await Promise.all([
      fetchByIds(variants.map(row=>row.content_id).filter(id=>!contentMap.has(id)),async ids=>data(await db.from('content_items').select('*')
        .eq('organization_id',client.organization_id).eq('client_id',client.id).in('id',ids)) as Content[]),
      fetchByIds(variants.map(row=>row.account_id),async ids=>data(await db.from('social_accounts').select('*')
        .eq('organization_id',client.organization_id).eq('client_id',client.id).in('id',ids)) as SocialAccount[]),
    ])
    for(const item of linkedContent)contentMap.set(item.id,item)
    const accountMap=new Map(accounts.map(row=>[row.id,row]))
    const publishedContent=new Set(variants.map(row=>row.content_id))
    const entries:Entry[]=[...content.filter(row=>!publishedContent.has(row.id)).map(row=>({id:row.id,content:row,at:row.scheduled_at,
      status:row.status,platform:null,account:null,source:'content' as const}))]
    for(const publication of publications){
      const variant=variantMap.get(publication.variant_id),item=variant&&contentMap.get(variant.content_id),account=variant&&accountMap.get(variant.account_id)
      if(item)entries.push({id:publication.id,content:item,at:publication.scheduled_at,status:publication.status,
        platform:account?.platform??null,account:account?.name??null,source:'publication'})
    }
    return {
      content:content.filter(row=>localDate(row.scheduled_at,client.timezone).startsWith(month)),
      publications:publications.filter(row=>localDate(row.scheduled_at,client.timezone).startsWith(month)),
      entries:entries.sort((left,right)=>Date.parse(left.at)-Date.parse(right.at)),
      truncated:allContent.length>pageLimit||allPublications.length>pageLimit,
    }
  }})
  const filteredEntries=useMemo(()=>(result.data?.entries??[]).filter(entry=>(platform==='all'||entry.platform===platform)&&
    (campaignId==='all'||entry.content.campaign_id===campaignId)),[result.data?.entries,platform,campaignId])
  const byDay=new Map<string,Entry[]>()
  for(const entry of filteredEntries){const key=localDate(entry.at,client.timezone),items=byDay.get(key)??[];items.push(entry);byDay.set(key,items)}
  const week=weekFor(selectedDay)
  const selectedEntries=byDay.get(selectedDay)??[]
  const scheduledCount=result.data?.publications.filter(row=>row.status==='scheduled'||row.status==='queued').length??0
  const publishedCount=result.data?.publications.filter(row=>row.status==='manually_confirmed'||row.status==='provider_confirmed').length??0
  const reviewCount=result.data?.content.filter(row=>row.status==='internal_review').length??0
  const title=new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(`${month}-01T00:00:00Z`))
  const dayTitle=dateLabel(selectedDay)
  const periodTitle=view==='month'?title:view==='week'?`${dateLabel(week[0])} to ${dateLabel(week[6])}`:dayTitle
  function chooseDay(date:string){setSelectedDay(date);setMonth(date.slice(0,7))}
  function movePeriod(amount:number){
    if(view==='month')chooseDay(`${shiftMonth(month,amount)}-01`)
    else chooseDay(Temporal.PlainDate.from(selectedDay).add({days:amount*(view==='week'?7:1)}).toString())
  }
  const dayButtonLabel=(date:string)=>{
    const count=byDay.get(date)?.length??0
    return `${dateLabel(date)}, ${count} ${count===1?'item':'items'}`
  }
  function eventCard(entry:Entry){return <button className={`calendar-event status-${entry.status.replaceAll('_','-')}`} key={entry.id} onClick={()=>onOpen(entry.content)}>
    <span className="event-type">{entry.source==='publication'?'Publication':'Content'}</span><strong>{entry.content.title}</strong>
    <small className="event-platform">{entry.platform&&<><span aria-hidden="true">{platformMarks[entry.platform]}</span> {entry.account??platformNames[entry.platform]} · </>}<time dateTime={entry.at}>{formatLocal(entry.at,client.timezone)}</time></small>
    <span className="event-status">{statusNames[entry.status]??entry.status.replaceAll('_',' ')}</span>
  </button>}
  return <section className="calendar-page">
    <header className="calendar-hero"><div><p className="calendar-eyebrow">Content ecosystem</p><h2>Content Calendar</h2>
      <p>Plan · Create · Approve · Publish · Measure</p></div><div className="calendar-hero-actions">
      <button type="button" className="calendar-secondary-action" onClick={()=>onNavigate('CRM')}>Pipeline</button>
      <button type="button" className="calendar-primary-action" aria-label="Create content" onClick={onCreate}>＋ <span>Create content</span></button>
    </div></header>
    <div className="calendar-shortcuts" aria-label="Content workspace shortcuts">
      <span className="selected" aria-current="page">▦ <span>Calendar</span></span>
      <button type="button" onClick={()=>onNavigate('CRM')}>▱ <span>Pipeline</span></button>
      <button type="button" onClick={onCreate}>▷ <span>Content</span></button>
      <button type="button" onClick={()=>onNavigate('Content')}>▥ <span>Campaigns</span></button>
    </div>
    <Notice error={result.error??campaigns.error}/>
    {result.isPending&&<p role="status">Loading saved calendar content…</p>}
    {result.data&&<dl className="calendar-metrics">
        <div><dt>{result.data.content.length}</dt><dd>Content this month</dd></div>
        <div><dt>{scheduledCount}</dt><dd>Scheduled</dd></div>
        <div><dt>{publishedCount}</dt><dd>Published</dd></div>
        <div><dt>{reviewCount}</dt><dd>In review</dd></div>
      </dl>}
      <div className="calendar-toolbar"><button type="button" aria-label={`Previous ${view}`} onClick={()=>movePeriod(-1)}>‹</button>
        <h3 aria-live="polite">{periodTitle}</h3><button type="button" aria-label={`Next ${view}`} onClick={()=>movePeriod(1)}>›</button>
        <button type="button" className="today-button" onClick={()=>chooseDay(today)}>Today</button>
        <select aria-label="Calendar view" value={view} onChange={event=>setView(event.target.value as typeof view)}>
          <option value="month">Month</option><option value="week">Week</option><option value="day">Day</option>
        </select>
      </div>
      <div className="calendar-filters"><label>Platform<select value={platform} onChange={event=>setPlatform(event.target.value as typeof platform)}>
        <option value="all">All platforms</option>{Object.entries(platformNames).map(([id,name])=><option value={id} key={id}>{name}</option>)}</select></label>
        <label>Campaign<select value={campaignId} onChange={event=>setCampaignId(event.target.value)}><option value="all">All campaigns</option>
          {campaigns.data?.map(campaign=><option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}</select></label>
        <span className="calendar-timezone">Times shown in {client.timezone}</span>
      </div>
      {result.data&&<>
      {view!=='week'&&<div className="calendar-week-strip" role="group" aria-label="Selected week">
        {week.map((date,index)=>{const current=new Date(`${date}T00:00:00Z`);return <button key={date} type="button" aria-pressed={selectedDay===date}
          aria-label={dayButtonLabel(date)} className={selectedDay===date?'selected':''} onClick={()=>chooseDay(date)}><small>{weekdays[index]}</small><strong>{current.getUTCDate()}</strong>
          {!!byDay.get(date)?.length&&<span className="calendar-dot" aria-hidden="true"/>}</button>})}
      </div>}
      <div className={`calendar-layout view-${view}`}>
        {view==='month'&&<div className="calendar-scroll"><div className="calendar-grid">
          {weekdays.map(day=><span className="weekday" key={day}>{day}</span>)}
          {calendar.days.map(day=><button type="button" key={day.key} aria-pressed={selectedDay===day.key} aria-label={dayButtonLabel(day.key)}
            className={`calendar-day ${day.inMonth?'':'inactive'} ${selectedDay===day.key?'selected':''}`} onClick={()=>chooseDay(day.key)}>
            <time dateTime={day.key}>{day.number}</time><span className="calendar-day-events">{byDay.get(day.key)?.length??0}</span>
            {byDay.get(day.key)?.slice(0,2).map(entry=><span className={`calendar-dot status-dot-${entry.status.replaceAll('_','-')}`} key={entry.id} aria-hidden="true"/>)}
          </button>)}
        </div></div>}
        {view==='week'&&<div className="calendar-week-grid">{week.map((date,index)=><section className="calendar-week-column" key={date}>
          <button type="button" className={selectedDay===date?'selected':''} aria-label={dayButtonLabel(date)} aria-pressed={selectedDay===date} onClick={()=>chooseDay(date)}><small>{weekdays[index]}</small>
            <strong>{new Date(`${date}T00:00:00Z`).getUTCDate()}</strong></button>
          {(byDay.get(date)??[]).length?(byDay.get(date)??[]).map(eventCard):<p className="empty">No items</p>}
        </section>)}</div>}
        {view!=='week'&&<section className="calendar-agenda" aria-live="polite"><div className="section-row"><h3>{dayTitle}</h3><span>{selectedEntries.length} {selectedEntries.length===1?'content item':'content items'}</span></div>
          {selectedEntries.length?<div className="calendar-agenda-list">{selectedEntries.map(eventCard)}</div>:<Empty>No content or publications are scheduled for this day.</Empty>}
        </section>}
      </div>
      {result.data.truncated&&<p role="status">Showing up to {pageLimit} content items and {pageLimit} publications in the calendar window.</p>}
    </>}
    <button type="button" className="calendar-fab" aria-label="Create content" onClick={onCreate}>＋</button>
  </section>
}
