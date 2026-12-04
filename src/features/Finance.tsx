import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ActionForm, Empty, Notice, Panel, value } from '../components/forms'
import { data, done, type Db } from '../lib/api'
import { exactMoneyMicros, formatExactMoney, parseFinanceCsv, type FinanceImportRow } from '../lib/finance'
import { todayInTimezone, utcFromClientTime } from '../lib/domain'
import type { Campaign, Client, FinanceAttributionTotal, FinanceLedgerEntry, FinanceReconciliation, FinanceSummary, Lead } from '../lib/database'

const sourceNames: Record<string,string> = { first_touch:'First touch',last_touch:'Last touch',linear:'Linear',
  position_based:'Position-based',campaign_specific:'Campaign-specific' }

export function Finance({ db, client }: { db: Db; client: Client }) {
  const cache=useQueryClient()
  const scope={org:client.organization_id,client:client.id}
  const today=todayInTimezone(client.timezone)
  const [from,setFrom]=useState(today)
  const [to,setTo]=useState(today)
  const [currency,setCurrency]=useState('INR')
  const [model,setModel]=useState('last_touch')
  const [runModel,setRunModel]=useState('')
  const [focusCampaign,setFocusCampaign]=useState('')
  const [runId,setRunId]=useState('')
  const [failure,setFailure]=useState<unknown>(null)
  const [csvRows,setCsvRows]=useState<FinanceImportRow[]>([])
  const [importing,setImporting]=useState(false)
  const [batch,setBatch]=useState(()=>crypto.randomUUID())
  const [importedCount,setImportedCount]=useState(0)
  const [completedBatch,setCompletedBatch]=useState('')
  const campaigns=useQuery({queryKey:['finance-campaigns',client.id],queryFn:async()=>data(await db.from('campaigns')
    .select('id,name').eq('organization_id',scope.org).eq('client_id',client.id).order('name').limit(200)) as Pick<Campaign,'id'|'name'>[]})
  const leads=useQuery({queryKey:['finance-leads',client.id],queryFn:async()=>data(await db.from('leads').select('id,full_name,email,phone')
    .eq('organization_id',scope.org).eq('client_id',client.id).order('created_at',{ascending:false}).limit(500)) as Pick<Lead,'id'|'full_name'|'email'|'phone'>[]})
  const valid= /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from<=to
  const summary=useQuery({queryKey:['finance-summary',client.id,from,to],enabled:valid,queryFn:async()=>data(await db.rpc('finance_period_summary',
    {...scope,period_from:from,period_to:to})) as FinanceSummary[]})
  const ledger=useQuery({queryKey:['finance-ledger',client.id,from,to],enabled:valid,queryFn:async()=>data(await db.rpc('finance_ledger_entries',
    {...scope,period_from:from,period_to:to})) as FinanceLedgerEntry[]})
  const totals=useQuery({queryKey:['finance-attribution',client.id,runId],enabled:Boolean(runId),queryFn:async()=>data(await db.rpc('finance_attribution_totals',
    {...scope,requested_run:runId})) as FinanceAttributionTotal[]})
  const reconciliation=useQuery({queryKey:['finance-reconciliation',client.id,completedBatch],enabled:Boolean(completedBatch),
    queryFn:async()=>data(await db.rpc('finance_reconciliation_history',{...scope,batch:completedBatch})) as FinanceReconciliation[]})
  async function importReviewed() {
    setImporting(true);setFailure(null)
    try {
      const records=csvRows.filter(row=>!row.issue).map(row=>row.value)
      const result=data(await db.rpc('import_finance_records',{...scope,batch,records}))
      setImportedCount(result.length);setCompletedBatch(batch);setBatch(crypto.randomUUID());setCsvRows([])
      await Promise.all([summary.refetch(),ledger.refetch()])
    } catch(error) {setFailure(error)} finally {setImporting(false);await cache.invalidateQueries()}
  }
  async function calculate() {
    setFailure(null)
    try {
      const id=crypto.randomUUID()
      done(await db.rpc('run_revenue_attribution',{...scope,run:id,model,period_from:from,period_to:to,
        focus_campaign:model==='campaign_specific'?focusCampaign:null}))
      setRunId(id);setRunModel(model)
      await summary.refetch()
    } catch(error) {setFailure(error)}
  }
  return <div className="stack">
    <Panel title="Client sales and marketing"><p>Exact client transaction records and marketing costs. These are client business results, separate from HAN service revenue.</p>
      <div className="button-row"><label>From<input type="date" aria-label="Finance start date" value={from} onChange={e=>setFrom(e.target.value)} /></label>
        <label>Through<input type="date" aria-label="Finance end date" value={to} onChange={e=>setTo(e.target.value)} /></label>
        <label>Entry currency<select value={currency} onChange={e=>setCurrency(e.target.value)}><option>INR</option><option>USD</option><option>EUR</option>
          <option>GBP</option><option>AED</option><option>CAD</option><option>AUD</option></select></label></div>
      <Notice error={summary.error} />
      {!summary.isPending && !summary.data?.length && <Empty>No client sales or marketing costs are recorded for this period. Attribution is reported only after a calculation runs.</Empty>}
      {!!summary.data?.length && <div className="table-wrap"><table><thead><tr><th>Currency</th><th>Gross sales</th><th>Refunds</th><th>Adjustments</th><th>Net sales</th><th>Marketing cost</th><th>Attributed</th><th>Unattributed</th></tr></thead>
        <tbody>{summary.data.map(row=><tr key={row.currency_code}><td>{row.currency_code}</td><td>{formatExactMoney(row.gross_sales,row.currency_code)}</td>
          <td>{formatExactMoney(row.refunds,row.currency_code)}</td><td>{formatExactMoney(row.adjustments,row.currency_code)}</td>
          <td>{formatExactMoney(row.net_sales,row.currency_code)}</td><td>{formatExactMoney(row.marketing_cost,row.currency_code)}</td>
          <td>{row.attributed_revenue===null?'Not calculated':formatExactMoney(row.attributed_revenue,row.currency_code)}</td>
          <td>{row.unattributed_revenue===null?'Not calculated':formatExactMoney(row.unattributed_revenue,row.currency_code)}</td></tr>)}</tbody></table></div>}
    </Panel>
    <div className="columns"><Panel title="Record sale, refund or adjustment"><ActionForm label="Save transaction" onSave={async form=>{
      const type=value(form,'record_type'),amount=value(form,'amount').trim()
      exactMoneyMicros(amount)
      done(await db.rpc('record_financial_transaction',{...scope,transaction_type:type,
        occurred:utcFromClientTime(value(form,'occurred_at'),client.timezone),currency:value(form,'currency'),amount_value:amount,
        original:value(form,'original_transaction_id').trim()||null,lead:value(form,'lead_id')||null,campaign:value(form,'campaign_id')||null,
        source:value(form,'source').trim()||'manual',external_ref:value(form,'external_reference').trim()||null,memo:value(form,'memo').trim()}))
    }} success="Transaction recorded in the client ledger.">
      <label>Record type<select name="record_type"><option value="sale">Sale</option><option value="refund">Refund</option><option value="adjustment">Adjustment</option></select></label>
      <label>Client-local date and time<input name="occurred_at" type="datetime-local" defaultValue={today+'T12:00'} required /></label>
      <div className="button-row"><label>Amount<input name="amount" inputMode="decimal" placeholder="0.00" required /></label>
        <label>Currency<select name="currency" defaultValue={currency}><option>INR</option><option>USD</option><option>EUR</option><option>GBP</option><option>AED</option><option>CAD</option><option>AUD</option></select></label></div>
      <label>Original sale ID for refund/adjustment<input name="original_transaction_id" placeholder="UUID of original sale" /></label>
      <label>Lead<select name="lead_id"><option value="">No linked lead</option>{leads.data?.map(row=><option key={row.id} value={row.id}>{row.full_name} · {row.email??row.phone}</option>)}</select></label>
      <label>Campaign<select name="campaign_id"><option value="">No campaign</option>{campaigns.data?.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      <label>Source<input name="source" defaultValue="manual" maxLength={80} required /></label>
      <label>External reference<input name="external_reference" maxLength={240} /></label><label>Memo<textarea name="memo" maxLength={1000} /></label>
    </ActionForm></Panel>
    <Panel title="Record lead touchpoint"><ActionForm label="Save touchpoint" onSave={async form=>done(await db.rpc('record_lead_touchpoint',{
      ...scope,lead:value(form,'lead_id'),campaign:value(form,'campaign_id')||null,
      occurred:utcFromClientTime(value(form,'occurred_at'),client.timezone),source:value(form,'source').trim(),
      utm_source:value(form,'utm_source').trim()||null,utm_medium:value(form,'utm_medium').trim()||null,
      utm_campaign:value(form,'utm_campaign').trim()||null,utm_term:value(form,'utm_term').trim()||null,
      utm_content:value(form,'utm_content').trim()||null
    }))} success="Touchpoint recorded for attribution.">
      <label>Lead<select name="lead_id" required><option value="">Select a lead</option>{leads.data?.map(row=><option key={row.id} value={row.id}>{row.full_name} · {row.email??row.phone}</option>)}</select></label>
      <label>Campaign<select name="campaign_id"><option value="">No campaign</option>{campaigns.data?.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      <label>Client-local touch time<input name="occurred_at" type="datetime-local" defaultValue={today+'T12:00'} required /></label>
      <label>Source<input name="source" defaultValue="manual" maxLength={80} required /></label>
      <details><summary>UTM values</summary><div className="stack">{['utm_source','utm_medium','utm_campaign','utm_term','utm_content'].map(key=><label key={key}>{key}<input name={key} maxLength={200} /></label>)}</div></details>
    </ActionForm></Panel>
    <Panel title="Record marketing cost"><ActionForm label="Save cost" onSave={async form=>{
      const amount=value(form,'amount').trim();if(exactMoneyMicros(amount)<=0n)throw new Error('Cost must be greater than zero.')
      done(await db.rpc('record_marketing_cost',{...scope,incurred:value(form,'incurred_on'),currency:value(form,'currency'),amount_value:amount,
        source:value(form,'source').trim()||'manual',campaign:value(form,'campaign_id')||null,
        external_ref:value(form,'external_reference').trim()||null,memo:value(form,'memo').trim()}))
    }} success="Marketing cost recorded."><label>Date<input name="incurred_on" type="date" defaultValue={today} required /></label>
      <label>Amount<input name="amount" inputMode="decimal" required /></label><label>Currency<select name="currency" defaultValue={currency}><option>INR</option><option>USD</option>
        <option>EUR</option><option>GBP</option><option>AED</option><option>CAD</option><option>AUD</option></select></label>
      <label>Source<input name="source" defaultValue="manual" required maxLength={80} /></label>
      <label>Campaign<select name="campaign_id"><option value="">Unassigned</option>{campaigns.data?.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      <label>External reference<input name="external_reference" maxLength={240} /></label><label>Memo<textarea name="memo" maxLength={1000} /></label>
    </ActionForm></Panel></div>
    <div className="columns"><Panel title="Import and reconcile CSV"><p>Header: type, occurred_at, incurred_on, currency, amount, original_transaction_id, lead_id, campaign_id, source, external_reference, memo. Sale, refund, adjustment and cost rows are validated then committed atomically. Amounts retain up to six decimal places.</p>
      <label>Finance CSV<input type="file" accept=".csv,text/csv" onChange={async e=>{
        const file=e.currentTarget.files?.[0];setFailure(null);setCsvRows([]);if(!file)return
        try {
          if(file.size>2*1024*1024)throw new Error('CSV must be 2 MiB or smaller.')
          const parsed=parseFinanceCsv(await file.text())
          const matches=data(await db.rpc('finance_import_preview',{...scope,records:parsed.map(row=>row.value)}))
          setCsvRows(parsed.map(row=>{const match=matches.find(item=>item.row_number===row.row-1)
            return match?{...row,issue:[row.issue,`Reference already exists as ${match.existing_kind} (${match.existing_record}).`].filter(Boolean).join(' ')}:row}))
        }
        catch(error){setFailure(error)}
      }} /></label>
      {!!importedCount&&<p role="status" className="notice success">Imported {importedCount} records. The selected range refreshes when the rows fall inside it.</p>}
      {!!csvRows.length&&<><p>{csvRows.length} rows: {csvRows.filter(row=>!row.issue).length} valid and {csvRows.filter(row=>row.issue).length} requiring correction.</p>
        <div className="table-wrap"><table><thead><tr><th>Row</th><th>Type</th><th>Amount</th><th>Reference</th><th>Validation</th></tr></thead><tbody>{csvRows.map(row=><tr key={row.row}>
          <td>{row.row}</td><td>{row.value.type}</td><td>{row.value.amount} {row.value.currency}</td><td>{row.value.external_reference??'—'}</td><td>{row.issue??'Ready'}</td></tr>)}</tbody></table></div>
        <button type="button" className="primary" disabled={importing||!csvRows.some(row=>!row.issue)} onClick={()=>void importReviewed()}>{importing?'Importing…':'Import valid rows atomically'}</button></>}
      <Notice error={failure} /></Panel>
      <Panel title="Revenue attribution"><p>Calculation snapshots are immutable and versioned. Each run uses original sale dates for its selected period, then applies linked refunds and adjustments recorded through now to eligible revenue. Ledger net sales follow transaction dates, so date windows can differ. Allocations reconcile exactly by sale and currency.</p>
        <label>Method<select value={model} onChange={e=>setModel(e.target.value)}><option value="first_touch">First touch</option><option value="last_touch">Last touch</option>
          <option value="linear">Linear</option><option value="position_based">Position-based (40/20/40)</option><option value="campaign_specific">Campaign-specific</option></select></label>
        {model==='campaign_specific'&&<label>Campaign<select value={focusCampaign} onChange={e=>setFocusCampaign(e.target.value)}><option value="">Select a campaign</option>
          {campaigns.data?.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}</select></label>}
        <button type="button" className="primary" disabled={!valid||model==='campaign_specific'&&!focusCampaign} onClick={()=>void calculate()}>Calculate attribution snapshot</button>
        <Notice error={failure} />
        {totals.data?.map((row,index)=><p key={index}><strong>{row.unattributed?'Unattributed':campaigns.data?.find(c=>c.id===row.campaign_id)?.name??'Touchpoint without campaign'}</strong>
          <small>{formatExactMoney(row.allocated_revenue,row.currency_code)} · {row.transaction_count} transactions · {sourceNames[runModel]}</small></p>)}
        {runId&&!totals.data?.length&&!totals.isPending&&<Empty>The calculation snapshot has no eligible revenue allocations in this period.</Empty>}
      </Panel></div>
    <Panel title="Reconcile import control totals"><p>Compare each imported category and currency with its original statement. New reconciliation versions preserve every match and mismatch.</p>
      {completedBatch?<><div className="columns">{(['client_sales','marketing_cost'] as const).map(category=><ActionForm key={category}
        label={`Reconcile ${category==='client_sales'?'client sales':'marketing costs'}`} onSave={async form=>{
          const sourceTotal=value(form,'source_total').trim();exactMoneyMicros(sourceTotal)
          const sourceCount=Number(value(form,'source_count'))
          if(!Number.isSafeInteger(sourceCount)||sourceCount<0)throw new Error('Enter a whole, nonnegative source row count.')
          done(await db.rpc('reconcile_finance_import',{...scope,batch:completedBatch,category,currency:value(form,'currency'),
            source_total:sourceTotal,source_count:sourceCount,note:value(form,'note').trim()}))
        }} success="Reconciliation snapshot saved.">
          <label>Currency<select name="currency"><option>INR</option><option>USD</option><option>EUR</option><option>GBP</option><option>AED</option><option>CAD</option><option>AUD</option></select></label>
          <label>Statement total<input name="source_total" inputMode="decimal" required /></label>
          <label>Statement row count<input name="source_count" type="number" min="0" step="1" required /></label>
          <label>Statement or note<input name="note" maxLength={1000} /></label>
        </ActionForm>)}</div><Notice error={reconciliation.error} />
        {reconciliation.data?.map(row=><p key={row.id}><strong>{row.matched?'Matched':'Mismatch'} · {row.category} · {row.currency_code}</strong>
          <small>Source {formatExactMoney(row.source_total,row.currency_code)} ({row.source_count}) · Imported {formatExactMoney(row.imported_total,row.currency_code)} ({row.imported_count}) · Difference {formatExactMoney(row.discrepancy,row.currency_code)} · v{row.version}</small></p>)}
      </>:<Empty>Import a financial CSV batch before entering source control totals.</Empty>}
    </Panel>
    <Panel title="Client financial ledger"><Notice error={ledger.error} />{ledger.data?.length?<div className="table-wrap"><table><thead><tr><th>When</th><th>Type</th><th>Amount</th><th>Source</th><th>Reference</th><th>Memo</th></tr></thead>
      <tbody>{ledger.data.map(row=><tr key={row.entry_id}><td>{new Intl.DateTimeFormat(undefined,{timeZone:client.timezone,dateStyle:'medium',timeStyle:'short'}).format(new Date(row.occurred_at))}</td>
        <td>{row.entry_type.replace('_',' ')}</td><td>{formatExactMoney(row.amount,row.currency_code)}</td><td>{row.source}</td><td>{row.external_reference??'—'}</td><td>{row.memo??'—'}</td></tr>)}</tbody></table></div>
      :<Empty>No financial ledger entries in this period.</Empty>}</Panel>
  </div>
}
