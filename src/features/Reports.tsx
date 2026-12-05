import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { z } from 'zod'
import { ActionForm, Empty, Notice, Panel, value } from '../components/forms'
import { data, type Db } from '../lib/api'
import type { Client, ReportSnapshot } from '../lib/database'
import { reportCsv } from '../lib/report'
import { formatExactMoney } from '../lib/finance'

const reportData=z.object({schema_version:z.number(),period:z.object({start:z.string(),end:z.string(),timezone:z.string()}),analytics:z.array(z.record(z.string(),z.unknown())),
  missing_metrics:z.array(z.record(z.string(),z.unknown())),freshness:z.array(z.record(z.string(),z.unknown())),publishing:z.array(z.record(z.string(),z.unknown())),
  finance:z.array(z.record(z.string(),z.unknown())),attribution:z.array(z.record(z.string(),z.unknown())),attribution_run_id:z.string().nullable(),
  attribution_model:z.string().nullable(),disclosures:z.array(z.string()),
  lead_funnel:z.array(z.object({campaign_id:z.string().nullable(),campaign_name:z.string(),lead_count:z.number(),converted_count:z.number(),conversion_rate_percent:z.string().nullable()})).optional(),
  campaign_roi:z.array(z.object({campaign_id:z.string(),campaign_name:z.string(),currency_code:z.string(),attributed_revenue:z.string().nullable(),
    marketing_cost:z.string(),attributed_transactions:z.number(),roi_percent:z.string().nullable()})).optional(),
  content_attribution:z.array(z.object({campaign_id:z.string().nullable(),campaign_name:z.string(),utm_content:z.string().nullable(),content_label:z.string(),
    currency_code:z.string(),unattributed:z.boolean(),allocated_revenue:z.string(),transaction_count:z.number()})).optional()})
const thisMonth=(timezone:string)=>{
  const values=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date())
  const part=(type:Intl.DateTimeFormatPartTypes)=>values.find(item=>item.type===type)?.value??''
  return `${part('year')}-${part('month')}`
}
function MetricRows({rows}:{rows:Record<string,unknown>[]}) {
  return rows.length?<div className="table-wrap"><table><thead><tr><th>Metric</th><th>Value</th><th>Unit</th><th>Source</th><th>Latest data</th></tr></thead><tbody>{rows.map((row,index)=><tr key={index}>
    <td>{String(row.label??row.metric_code??'')}</td><td>{String(row.value??'')}</td><td>{String(row.unit??'')}</td>
    <td>{Array.isArray(row.sources)?row.sources.map(String).join(', '):String(row.source_count??'')}</td><td>{String(row.latest_at??'')}</td></tr>)}</tbody></table></div>
    :<Empty>No measured analytics are available for this period. Missing provider data is not shown as zero.</Empty>
}

export function Reports({db,client}:{db:Db;client:Client}) {
  const cache=useQueryClient(),[failure,setFailure]=useState<unknown>(null),[selected,setSelected]=useState('')
  const scope={org:client.organization_id,client:client.id},month=thisMonth(client.timezone)
  const reports=useQuery({queryKey:['report-snapshots',client.id],queryFn:async()=>data(await db.from('report_snapshots').select('*')
    .eq('organization_id',scope.org).eq('client_id',client.id).order('created_at',{ascending:false}).limit(100)) as ReportSnapshot[]})
  const active=reports.data?.find(row=>row.id===selected)??reports.data?.[0]
  const parsed=active?reportData.safeParse(active.data):null
  async function create(form:FormData) {
    const periodStart=value(form,'period_from'),periodEnd=value(form,'period_to')
    if(periodStart>periodEnd)throw new Error('The report start date must be on or before its end date.')
    const reportKind=value(form,'report_kind')
    if(reportKind!=='internal'&&reportKind!=='client_safe')throw new Error('Select a supported report audience.')
    setFailure(null)
    const id=data(await db.rpc('create_report_snapshot',{...scope,report:crypto.randomUUID(),report_kind:reportKind,
      period_from:periodStart,period_to:periodEnd}))
    setSelected(id);await cache.invalidateQueries({queryKey:['report-snapshots',client.id]})
  }
  async function exportFile(format:'csv'|'pdf') {
    if(!active||!parsed?.success)return
    setFailure(null)
    try {
      const log=await db.rpc('record_report_export',{...scope,report:active.id,format});if(log.error)throw log.error
      if(format==='pdf'){window.print();return}
      const csv=reportCsv(parsed.data),blob=new Blob([csv],{type:'text/csv;charset=utf-8'})
      const url=URL.createObjectURL(blob),anchor=document.createElement('a');anchor.href=url
      anchor.download=`han-report-${client.id}-${active.period_start}-${active.period_end}.csv`;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
    } catch(error){setFailure(error)}
  }
  return <div className="stack"><div className="columns no-print"><Panel title="Create a report snapshot">
    <p>Report calculations read persisted workspace data when you create the snapshot. The saved report does not change when later records arrive.</p>
    <ActionForm label="Generate report" onSave={create} success="Report snapshot generated from workspace data.">
      <label>Audience<select name="report_kind"><option value="client_safe">Client-safe</option><option value="internal">Internal agency</option></select></label>
      <div className="button-row"><label>From<input type="date" name="period_from" defaultValue={`${month}-01`} required /></label>
        <label>Through<input type="date" name="period_to" defaultValue={new Intl.DateTimeFormat('en-CA',{timeZone:client.timezone}).format(new Date())} required /></label></div>
    </ActionForm><Notice error={failure} /></Panel>
    <Panel title="Saved report snapshots"><Notice error={reports.error} />
      {reports.isPending&&<p role="status">Loading reports…</p>}
      {reports.data?.length===0&&<Empty>No reports have been generated for this workspace.</Empty>}
      <ul className="rows">{reports.data?.map(report=><li key={report.id}><div><strong>{report.report_kind==='client_safe'?'Client-safe report':'Internal report'}</strong>
        <small>{report.period_start} to {report.period_end} · {report.client_timezone}</small><small>{new Date(report.created_at).toLocaleString()}</small></div>
        <button type="button" onClick={()=>setSelected(report.id)}>{report.id===active?.id?'Selected':'Open snapshot'}</button></li>)}</ul>
    </Panel></div>
    {active&&parsed?.success?<article className="panel report-print">
      <header className="report-heading"><div><p className="eyebrow">HAN CONTENT OS</p><h2>{client.name} · {active.report_kind==='client_safe'?'Client report':'Internal agency report'}</h2>
        <p>{active.period_start} to {active.period_end} · {active.client_timezone}</p></div><p>Snapshot created {new Date(active.created_at).toLocaleString()}</p></header>
      <section><h3>Publishing</h3>{parsed.data.publishing.length?<ul>{parsed.data.publishing.map((row,index)=><li key={index}>{String(row.status)}: {String(row.publication_count)} publications</li>)}</ul>
        :<Empty>No publication records in this period.</Empty>}</section>
      <section><h3>Analytics</h3><MetricRows rows={parsed.data.analytics} /></section>
      <section><h3>Data freshness and missing metrics</h3>{parsed.data.freshness.length?<ul>{parsed.data.freshness.map((row,index)=><li key={index}>{String(row.source)} · latest collection {String(row.last_collected_at)} · {String(row.freshness_days)} days old</li>)}</ul>
        :<Empty>No analytics source has supplied a snapshot for this period.</Empty>}
        {parsed.data.missing_metrics.map((row,index)=><p key={index}>Missing {String(row.metric_code)} · {String(row.reason)} ({String(row.count)})</p>)}</section>
      <section><h3>Client sales and marketing costs</h3>{parsed.data.finance.length?<div className="table-wrap"><table><thead><tr><th>Currency</th><th>Gross sales</th><th>Refunds</th><th>Adjustments</th><th>Net sales</th><th>Marketing costs</th></tr></thead><tbody>
        {parsed.data.finance.map((row,index)=><tr key={index}><td>{String(row.currency_code)}</td><td>{String(row.gross_sales)}</td><td>{String(row.refunds)}</td><td>{String(row.adjustments)}</td><td>{String(row.net_sales)}</td><td>{String(row.marketing_cost)}</td></tr>)}</tbody></table></div>
        :<Empty>No client finance records are available for this period.</Empty>}<p>Client sales are not HAN Media Factory service revenue.</p></section>
      <section><h3>Lead conversion</h3>{parsed.data.lead_funnel===undefined?<p>This older snapshot predates CRM conversion reporting.</p>:parsed.data.lead_funnel.length?<div className="table-wrap"><table><thead><tr><th>Campaign</th><th>Lead cohort</th><th>Converted by period end</th><th>Conversion rate</th></tr></thead><tbody>
        {parsed.data.lead_funnel.map((row,index)=><tr key={index}><td>{row.campaign_name}</td><td>{row.lead_count}</td><td>{row.converted_count}</td>
          <td>{row.conversion_rate_percent===null?'—':`${row.conversion_rate_percent}%`}</td></tr>)}</tbody></table></div>:<Empty>No leads entered this client-local reporting period.</Empty>}
        <p>Conversion rate uses leads created during the period and counts conversion through its final client-local day.</p></section>
      <section><h3>Campaign return on marketing cost</h3><p>Client sales and client marketing costs only. Unassigned costs are excluded from campaign ROI.</p>
        {parsed.data.campaign_roi===undefined?<p>This older snapshot predates campaign ROI reporting.</p>:parsed.data.campaign_roi.length?<div className="table-wrap"><table><thead><tr><th>Campaign</th><th>Currency</th><th>Attributed client sales</th><th>Campaign marketing cost</th><th>ROI</th><th>Transactions</th></tr></thead><tbody>
          {parsed.data.campaign_roi.map((row,index)=><tr key={index}><td>{row.campaign_name}</td><td>{row.currency_code}</td>
            <td>{row.attributed_revenue===null?'Not calculated':formatExactMoney(row.attributed_revenue,row.currency_code)}</td><td>{formatExactMoney(row.marketing_cost,row.currency_code)}</td>
            <td>{row.roi_percent===null?'Not calculated':`${row.roi_percent}%`}</td><td>{row.attributed_transactions}</td></tr>)}</tbody></table></div>
          :<Empty>No campaign-tagged marketing costs or attributed campaign sales exist for this period.</Empty>}</section>
      <section><h3>Content attribution</h3><p>Revenue is grouped by saved UTM content labels. Costs are only tagged at campaign level, so content-level ROI is not calculated.</p>
        {parsed.data.content_attribution===undefined?<p>This older snapshot predates content attribution.</p>:parsed.data.content_attribution.length?<div className="table-wrap"><table><thead><tr><th>Campaign</th><th>Content label</th><th>Currency</th><th>Allocated client revenue</th><th>Transactions</th></tr></thead><tbody>
          {parsed.data.content_attribution.map((row,index)=><tr key={index}><td>{row.unattributed?'Unattributed':row.campaign_name}</td><td>{row.content_label}</td>
            <td>{row.currency_code}</td><td>{formatExactMoney(row.allocated_revenue,row.currency_code)}</td><td>{row.transaction_count}</td></tr>)}</tbody></table></div>
          :<Empty>No content-level allocations are recorded for the selected attribution run.</Empty>}</section>
      <section><h3>Modeled revenue attribution</h3><p>{parsed.data.attribution_run_id?`Calculation ${parsed.data.attribution_run_id} · ${parsed.data.attribution_model}`:'Not calculated for an overlapping period.'}</p>
        {parsed.data.attribution.length?<div className="table-wrap"><table><thead><tr><th>Campaign</th><th>Currency</th><th>Allocated revenue</th><th>Transactions</th></tr></thead><tbody>
          {parsed.data.attribution.map((row,index)=><tr key={index}><td>{row.unattributed?'Unattributed':String(row.campaign_id??'Touchpoint without campaign')}</td>
            <td>{String(row.currency_code)}</td><td>{String(row.allocated_revenue)}</td><td>{String(row.transaction_count)}</td></tr>)}</tbody></table></div>
          :<Empty>No attribution allocations were saved for the selected period.</Empty>}</section>
      <section><h3>Definitions and disclosures</h3><ul>{parsed.data.disclosures.map(item=><li key={item}>{item}</li>)}</ul></section>
      <div className="button-row no-print"><button type="button" className="primary" onClick={()=>void exportFile('pdf')}>Print / Save as PDF</button>
        <button type="button" onClick={()=>void exportFile('csv')}>Download CSV</button></div>
    </article>:active?<Notice error={new Error('Saved report snapshot data is invalid.')}/>:null}
  </div>
}
