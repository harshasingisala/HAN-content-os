import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ActionForm, Empty, Notice, Panel, value } from '../components/forms'
import { data, done, type Db } from '../lib/api'
import { matchingLeadContact, parseLeadCsv, type LeadImportRow } from '../lib/crm'
import { createCrmIntakeSecret } from '../lib/crm-intake'
import type { Campaign, CampaignLinkDailyVisit, CampaignTrackingLink, Client, CrmIntakeKey, CrmStage, Lead, LeadActivity, LeadAssignee, LeadAssignmentHistory, LeadDuplicateReview, LeadTouchpoint, SalesTransaction } from '../lib/database'
import { qrSvg } from '../lib/qr'
import { formatExactMoney } from '../lib/finance'
import { formatLocal, utcFromClientTime } from '../lib/domain'

export function CRM({ db, client }: { db: Db; client: Client }) {
  const cache = useQueryClient()
  const scope = { org: client.organization_id, client: client.id }
  const stages = useQuery({ queryKey: ['crm-stages', client.id], queryFn: async () => data(await db.from('crm_pipeline_stages')
    .select('*').eq('organization_id', scope.org).eq('client_id', client.id).eq('active', true).order('position')) as CrmStage[] })
  const leads = useQuery({ queryKey: ['crm-leads', client.id], queryFn: async () => data(await db.from('leads').select('*')
    .eq('organization_id', scope.org).eq('client_id', client.id).order('updated_at', { ascending: false }).limit(500)) as Lead[] })
  const campaigns = useQuery({ queryKey: ['crm-campaigns', client.id], queryFn: async () => data(await db.from('campaigns')
    .select('id,name').eq('organization_id', scope.org).eq('client_id', client.id).order('name').limit(200)) as Pick<Campaign,'id'|'name'>[] })
  const assignees=useQuery({queryKey:['crm-assignees',client.organization_id,client.id],queryFn:async()=>data(await db.rpc('crm_assignment_directory',scope)) as LeadAssignee[]})
  const intakeKeys=useQuery({queryKey:['crm-intake-keys',client.id],queryFn:async()=>data(await db.from('crm_intake_keys')
    .select('*').eq('organization_id',scope.org).eq('client_id',client.id).order('created_at',{ascending:false}).limit(50)) as CrmIntakeKey[]})
  const trackingLinks=useQuery({queryKey:['crm-tracking-links',client.id],queryFn:async()=>{
    const links=data(await db.from('campaign_tracking_links').select('*').eq('organization_id',scope.org).eq('client_id',client.id)
      .order('created_at',{ascending:false}).limit(100)) as CampaignTrackingLink[]
    if(!links.length)return {links,visits:[] as CampaignLinkDailyVisit[]}
    const visits=data(await db.from('campaign_link_daily_visits').select('*').eq('organization_id',scope.org).eq('client_id',client.id)
      .in('link_id',links.map(link=>link.id))) as CampaignLinkDailyVisit[]
    return {links,visits}
  }})
  const duplicateReviews=useQuery({queryKey:['crm-duplicate-reviews',client.id],queryFn:async()=>data(await db.from('lead_duplicate_reviews')
    .select('*').eq('organization_id',scope.org).eq('client_id',client.id).order('reviewed_at',{ascending:false}).limit(500)) as LeadDuplicateReview[]})
  const assigneeLabel=(id:string|null)=>id?(assignees.data?.find(row=>row.user_id===id)?.display_label??`Inactive member ${id.slice(0,8)}`):'Unassigned'
  const [selected, setSelected] = useState('')
  const [failure, setFailure] = useState<unknown>(null)
  const [importRows, setImportRows] = useState<LeadImportRow[]>([])
  const [includeDuplicates, setIncludeDuplicates] = useState<number[]>([])
  const [importing, setImporting] = useState(false)
  const [importBatch, setImportBatch] = useState(() => crypto.randomUUID())
  const [importedCount, setImportedCount] = useState(0)
  const [newIntakeSecret,setNewIntakeSecret]=useState('')
  const duplicateRows = useMemo(() => {
    return new Set(importRows.filter(row => {
      const foundInSavedLeads = (leads.data ?? []).some(lead => matchingLeadContact(row, lead))
      const foundEarlierInFile = importRows.some(previous => previous.row < row.row && !previous.issue && matchingLeadContact(row, previous))
      return foundInSavedLeads || foundEarlierInFile
    }).map(row => row.row))
  }, [importRows, leads.data])
  const detail = useQuery({ queryKey: ['crm-lead-detail', client.id, selected], enabled: Boolean(selected), queryFn: async () => {
    const [activities, history, assignments, touchpoints, transactions] = await Promise.all([
      db.from('lead_activities').select('*').eq('organization_id', scope.org).eq('client_id', client.id).eq('lead_id', selected)
        .order('created_at', { ascending: false }).limit(100),
      db.from('lead_stage_history').select('id,from_stage_id,to_stage_id,note,created_at').eq('organization_id', scope.org)
        .eq('client_id', client.id).eq('lead_id', selected).order('created_at', { ascending: false }).limit(100),
      db.from('lead_assignment_history').select('*').eq('organization_id',scope.org).eq('client_id',client.id).eq('lead_id',selected)
        .order('created_at',{ascending:false}).limit(100),
      db.from('lead_touchpoints').select('*').eq('organization_id',scope.org).eq('client_id',client.id).eq('lead_id',selected)
        .order('occurred_at',{ascending:false}).order('id',{ascending:false}).limit(100),
      db.from('sales_transactions').select('*').eq('organization_id',scope.org).eq('client_id',client.id).eq('lead_id',selected)
        .order('occurred_at',{ascending:false}).order('id',{ascending:false}).limit(100),
    ])
    return { activities: data(activities) as LeadActivity[], history: data(history), assignments:data(assignments) as LeadAssignmentHistory[],
      touchpoints:data(touchpoints) as LeadTouchpoint[],transactions:data(transactions) as SalesTransaction[] }
  } })
  async function addLead(values: FormData) {
    const leadEmail = value(values, 'email').trim(), leadPhone = value(values, 'phone').trim()
    if (!leadEmail && !leadPhone) throw new Error('Enter an email address or phone number for this lead.')
    const response = await db.rpc('crm_create_lead', { ...scope, lead_name: value(values, 'name').trim(),
      lead_email: leadEmail || null, lead_phone: leadPhone || null,
      lead_company: value(values, 'company').trim() || null, lead_source: value(values, 'source').trim() || 'manual',
      lead_notes: value(values, 'notes').trim(), campaign: value(values, 'campaign') || null,
      utm_source: value(values, 'utm_source').trim() || null, utm_medium: value(values, 'utm_medium').trim() || null,
      utm_campaign: value(values, 'utm_campaign').trim() || null, utm_term: value(values, 'utm_term').trim() || null,
      utm_content: value(values, 'utm_content').trim() || null })
    const id = data(response)
    setSelected(id)
  }
  async function move(lead: Lead, next: string) {
    setFailure(null)
    try { done(await db.rpc('crm_move_lead', { ...scope, lead: lead.id, next_stage: next, note: '' })) }
    catch (error) { setFailure(error) }
    finally { await cache.invalidateQueries({ queryKey: ['crm-leads', client.id] }); await cache.invalidateQueries({ queryKey: ['crm-lead-detail', client.id, lead.id] }) }
  }
  async function assign(lead:Lead, assignee:string) {
    setFailure(null)
    try {
      done(await db.rpc('crm_assign_lead',{...scope,lead:lead.id,assigned:assignee||null}))
      await cache.invalidateQueries({queryKey:['crm-leads',client.id]})
      await cache.invalidateQueries({queryKey:['crm-lead-detail',client.id,lead.id]})
    } catch(error) { setFailure(error) }
  }
  async function importSelected() {
    setImporting(true); setFailure(null)
    try {
      const campaignNames = new Map((campaigns.data ?? []).map(item => [item.name.trim().toLowerCase(), item.id]))
      const campaignIds = new Map((campaigns.data ?? []).map(item => [item.id, item.id]))
      const selectedRows = importRows.filter(row => !row.issue && (!duplicateRows.has(row.row) || includeDuplicates.includes(row.row)))
      const unresolved = selectedRows.find(row => row.campaign && !campaignNames.has(row.campaign.toLowerCase()) && !campaignIds.has(row.campaign))
      if (unresolved) throw new Error(`CSV row ${unresolved.row} names a campaign that is not in this workspace.`)
      const records = selectedRows.map(row => ({ name: row.name, email: row.email, phone: row.phone, company: row.company,
        source: row.source, campaign: row.campaign ? campaignNames.get(row.campaign.toLowerCase()) ?? campaignIds.get(row.campaign) ?? null : null,
        utm_source: row.utm_source, utm_medium: row.utm_medium, utm_campaign: row.utm_campaign, utm_term: row.utm_term,
        utm_content: row.utm_content, duplicate_reviewed: duplicateRows.has(row.row) && includeDuplicates.includes(row.row) }))
      const result = data(await db.rpc('crm_import_leads', { ...scope, batch: importBatch, records }))
      setImportedCount(result.length); setImportBatch(crypto.randomUUID())
      setImportRows([]); setIncludeDuplicates([])
    } catch (error) { setFailure(error) }
    finally { setImporting(false); await cache.invalidateQueries({ queryKey: ['crm-leads', client.id] }) }
  }
  async function createIntakeKey(form:FormData){
    const {secret,secretHash}=await createCrmIntakeSecret(),keyId=crypto.randomUUID()
    done(await db.rpc('create_crm_intake_key',{...scope,key_id:keyId,secret_hash:secretHash,key_label:value(form,'key_label').trim(),campaign:value(form,'intake_campaign')||null}))
    setNewIntakeSecret(`${keyId}.${secret}`);await intakeKeys.refetch()
  }
  async function createTrackingLink(form:FormData){
    const channel=value(form,'channel'),campaignId=value(form,'tracking_campaign')
    const campaign=campaigns.data?.find(item=>item.id===campaignId)
    if(!campaign)throw new Error('Choose a campaign in this workspace.')
    const label=value(form,'link_label').trim(),target=new URL(value(form,'destination_url').trim())
    if(target.protocol!=='https:'||target.username||target.password||target.hash)throw new Error('Use a secure HTTPS destination without credentials or fragments.')
    const utmSource=value(form,'utm_source').trim()||(channel==='qr'?'qr':'whatsapp')
    const utmMedium=value(form,'utm_medium').trim()||(channel==='qr'?'offline':'messaging')
    target.searchParams.set('utm_source',utmSource);target.searchParams.set('utm_medium',utmMedium)
    target.searchParams.set('utm_campaign',value(form,'utm_campaign').trim()||campaign.name)
    target.searchParams.set('utm_content',label)
    const bytes=crypto.getRandomValues(new Uint8Array(18)),binary=Array.from(bytes,item=>String.fromCharCode(item)).join('')
    const slug=btoa(binary).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
    done(await db.rpc('create_campaign_tracking_link',{...scope,link_id:crypto.randomUUID(),slug_value:slug,campaign:campaignId,
      link_label:label,selected_channel:channel,target_url:target.href}))
    await trackingLinks.refetch()
  }
  return <div className="stack">
    <div className="columns">
      <Panel title="Add a lead"><ActionForm label="Save lead" onSave={addLead} success="Lead saved with source and campaign attribution.">
        <label>Name<input name="name" required maxLength={160} /></label>
        <div className="button-row"><label>Email<input name="email" type="email" maxLength={320} /></label><label>Phone<input name="phone" type="tel" maxLength={40} /></label></div>
        <label>Company<input name="company" maxLength={160} /></label>
        <div className="button-row"><label>Lead source<input name="source" defaultValue="manual" required maxLength={80} /></label>
          <label>Campaign<select name="campaign"><option value="">No campaign</option>{campaigns.data?.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}</select></label></div>
        <label>Notes<textarea name="notes" maxLength={4000} /></label>
        <details><summary>Campaign tracking details</summary><div className="stack">
          {['utm_source','utm_medium','utm_campaign','utm_term','utm_content'].map(key => <label key={key}>{key.replace('utm_','UTM ').replace('_',' ')}<input name={key} maxLength={200} /></label>)}
        </div></details>
      </ActionForm></Panel>
      <Panel title="Import leads from CSV"><p>Use columns: name, email, phone, company, source, campaign, utm_source, utm_medium, utm_campaign, utm_term, utm_content.</p>
        {leads.isPending && <p role="status">Loading existing leads to check for possible matches…</p>}
        {leads.isError && <div><Notice error={leads.error} /><button type="button" onClick={() => void leads.refetch()}>Retry lead check</button></div>}
        <label>CSV file<input type="file" accept=".csv,text/csv" onChange={async event => {
          setFailure(null); setImportRows([]); setIncludeDuplicates([])
          const file = event.currentTarget.files?.[0]
          if (!file) return
          try {
            if (file.size > 2 * 1024 * 1024) throw new Error('CSV must be 2 MiB or smaller.')
            setImportRows(parseLeadCsv(await file.text()))
          } catch (error) { setFailure(error) }
        }} /></label>
        {!!importedCount && <p className="notice success" role="status">{importedCount} leads imported atomically.</p>}
        {!!importRows.length && <><p>{importRows.length} rows parsed. Review and include a possible duplicate to retain a link to its matching lead for follow-up review. The server verifies the match and imports selected rows atomically; ambiguous matches are rejected.</p>
          <div className="table-wrap"><table><thead><tr><th>Row</th><th>Lead</th><th>Review</th><th>Import</th></tr></thead><tbody>
            {importRows.map(row => { const duplicate = duplicateRows.has(row.row); return <tr key={row.row}><td>{row.row}</td><td>{row.name}<small>{row.email ?? row.phone}</small></td>
              <td>{row.issue ?? (duplicate ? 'Possible duplicate' : 'Ready')}</td><td>{!row.issue && duplicate && <label><input type="checkbox"
                checked={includeDuplicates.includes(row.row)} onChange={() => setIncludeDuplicates(current => current.includes(row.row) ? current.filter(id => id !== row.row) : [...current,row.row])} /> Review and include</label>}
                {!row.issue && !duplicate && 'Included'}</td></tr>})}
          </tbody></table></div><button className="primary" type="button" disabled={importing || leads.isPending || leads.isError || !importRows.some(row => !row.issue && (!duplicateRows.has(row.row) || includeDuplicates.includes(row.row)))}
            onClick={() => void importSelected()}>{importing ? 'Importing…' : 'Import reviewed rows'}</button></>}
        <Notice error={failure} />
      </Panel>
    </div>
    <Notice error={stages.error} />
    <Panel title="Duplicate lead review"><p>Website intake and reviewed CSV imports retain possible matches without merging or deleting either record. Each decision is recorded with reviewer and timestamp; a later review appends a new decision.</p>
      {leads.data?.filter(lead=>lead.duplicate_of).length ? <ul className="rows">{leads.data.filter(lead=>lead.duplicate_of).map(lead=>{
        const latest=duplicateReviews.data?.find(review=>review.candidate_lead_id===lead.id)
        const matched=leads.data?.find(item=>item.id===lead.duplicate_of)
        return <li key={lead.id}><div><strong>{lead.full_name} · possible match for {matched?.full_name??'another lead'}</strong>
          <small>{lead.email??lead.phone} · {latest?`${latest.decision==='same_person'?'Same person':'Distinct people'} reviewed ${new Date(latest.reviewed_at).toLocaleString()}`:'Review pending'}</small>
          {latest?.note&&<small>{latest.note}</small>}</div><div className="button-row">
          <button type="button" onClick={async()=>{try{done(await db.rpc('crm_review_duplicate',{...scope,candidate:lead.id,decision:'same_person',note:''}));await duplicateReviews.refetch()}catch(error){setFailure(error)}}}>Same person</button>
          <button type="button" onClick={async()=>{try{done(await db.rpc('crm_review_duplicate',{...scope,candidate:lead.id,decision:'distinct_people',note:''}));await duplicateReviews.refetch()}catch(error){setFailure(error)}}}>Distinct people</button>
        </div></li>
      })}</ul>:<Empty>No duplicate candidates are waiting for review.</Empty>}
      <Notice error={duplicateReviews.error}/>
    </Panel>
    <Panel title="Signed website intake"><p>Create a client scoped HMAC key for a website backend. The raw key is shown once; it is never stored or sent to the database. Requests are replay protected, idempotent per request ID and limited to 30 accepted leads per minute per key. Duplicate email or phone matches are retained with a manual review link.</p>
      <ActionForm label="Create signing key" success="Signing key created. Copy it into the website server's secret store now." onSave={createIntakeKey}>
        <label>Key label<input name="key_label" required maxLength={80} placeholder="Website contact form" /></label>
        <label>Campaign binding<select name="intake_campaign"><option value="">Allow campaign ID in signed payload</option>{campaigns.data?.map(campaign=><option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}</select></label>
      </ActionForm>
      {newIntakeSecret&&<div className="notice"><strong>Copy this value now. It cannot be recovered.</strong><p><code>{newIntakeSecret}</code></p><label>Supabase RPC endpoint<input readOnly value={`${import.meta.env.VITE_SUPABASE_URL}/rest/v1/rpc/ingest_signed_crm_lead`} /></label></div>}
      <Notice error={intakeKeys.error}/><ul className="rows">{intakeKeys.data?.map(key=><li key={key.id}><div><strong>{key.label}</strong><small>{key.campaign_id?campaigns.data?.find(c=>c.id===key.campaign_id)?.name??'Bound campaign':'Any accessible signed campaign'}</small>
        <small>{key.revoked_at?'Revoked':key.last_used_at?`Last used ${new Date(key.last_used_at).toLocaleString()}`:'No accepted leads yet'}</small></div>
        {!key.revoked_at&&<button type="button" onClick={async()=>{done(await db.rpc('revoke_crm_intake_key',{...scope,key_id:key.id}));await intakeKeys.refetch()}}>Revoke</button>}</li>)}</ul>
      <details><summary>Website backend signing example</summary><pre><code>{`const rawBody = JSON.stringify({name:'Example',email:'lead@example.test',utm_source:'website'});
const [keyId, secret] = process.env.HAN_CRM_INTAKE_KEY.split('.');
const derivedKey = createHash('sha256').update(Buffer.from(secret, 'base64url')).digest();
const sentAt = Date.now(), requestId = randomUUID();
const signature = createHmac('sha256', derivedKey).update(sentAt + '.' + requestId + '.' + rawBody).digest('hex');
await fetch(process.env.SUPABASE_URL + '/rest/v1/rpc/ingest_signed_crm_lead', {method:'POST',headers:{apikey:process.env.SUPABASE_PUBLISHABLE_KEY,'content-type':'application/json'},body:JSON.stringify({p_key_id:keyId,p_sent_at:sentAt,p_request_id:requestId,p_signature:signature,p_raw_body:rawBody})});`}</code></pre></details>
    </Panel>
    <Panel title="QR and WhatsApp campaign links"><p>Each link records raw visits by UTC day without IP addresses or device fingerprints. Visits are opens, not unique people or confirmed leads. Appending campaign UTMs lets later signed, manual or imported CRM leads and sales retain campaign attribution.</p>
      <ActionForm label="Create tracked campaign link" success="Tracked link created with campaign UTMs." onSave={createTrackingLink}>
        <label>Link label<input name="link_label" required maxLength={100} placeholder="Spring flyer QR" /></label>
        <div className="button-row"><label>Campaign<select name="tracking_campaign" required defaultValue=""><option value="" disabled>Select campaign</option>{campaigns.data?.map(campaign=><option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}</select></label>
          <label>Channel<select name="channel" defaultValue="qr"><option value="qr">QR code</option><option value="whatsapp">WhatsApp share</option></select></label></div>
        <label>HTTPS landing page<input name="destination_url" type="url" required placeholder="https://example.com/landing" /></label>
        <div className="button-row"><label>UTM source<input name="utm_source" maxLength={200} placeholder="Set by channel" /></label>
          <label>UTM medium<input name="utm_medium" maxLength={200} placeholder="Set by channel" /></label></div>
        <label>UTM campaign override<input name="utm_campaign" maxLength={200} placeholder="Defaults to selected campaign name" /></label>
      </ActionForm>
      <Notice error={trackingLinks.error}/>
      {(location.protocol!=='https:'||['localhost','127.0.0.1','[::1]'].includes(location.hostname))&&<p role="status">This workspace is on a local development host. QR and WhatsApp links will only open on this computer; deploy the app on a public HTTPS host before sharing them.</p>}
      {!trackingLinks.data?.links.length&&<Empty>No tracked QR or WhatsApp links exist for this workspace.</Empty>}
      <ul className="rows">{trackingLinks.data?.links.map(link=>{const trackedUrl=new URL(`/r/${link.slug}`,location.origin).href
        const publicShareReady=location.protocol==='https:'&&!['localhost','127.0.0.1','[::1]'].includes(location.hostname)
        const totalVisits=trackingLinks.data?.visits.filter(row=>row.link_id===link.id).reduce((sum,row)=>sum+Number(row.visit_count),0)??0
        let svg='';try{svg=qrSvg(trackedUrl)}catch{/* A long app hostname can still use the tracked WhatsApp/text URL. */}
        const shareUrl=`https://wa.me/?text=${encodeURIComponent(`${link.label}: ${trackedUrl}`)}`
        return <li key={link.id}><div><strong>{link.label}</strong><small>{campaigns.data?.find(item=>item.id===link.campaign_id)?.name??'Campaign'} · {link.channel} · {link.status}</small>
          <small>{totalVisits} raw visits · {link.last_clicked_at?`last opened ${new Date(link.last_clicked_at).toLocaleString()}`:'not opened yet'}</small>
          <label>Tracked URL<input readOnly value={trackedUrl}/></label><label>Attributed destination<input readOnly value={link.destination_url}/></label>
          {publicShareReady&&link.channel==='qr'&&svg&&<a href={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} download={`${link.label.replaceAll(/[^A-Za-z0-9_-]/g,'_')}.svg`} aria-label={`Download QR code for ${link.label}`}>
            <img className="tracking-qr" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt={`QR code for ${link.label}`}/><span>Download QR code (SVG)</span></a>}
          {publicShareReady&&link.channel==='qr'&&!svg&&<small>QR generation supports app URLs up to 78 UTF-8 bytes; use copy/share for this longer host.</small>}
          {publicShareReady&&link.channel==='whatsapp'&&<a href={shareUrl} target="_blank" rel="noreferrer">Open WhatsApp share</a>}</div>
          <div className="button-row">{publicShareReady&&<button type="button" onClick={async()=>{try{await navigator.clipboard.writeText(trackedUrl);setFailure(null)}catch(error){setFailure(error)}}}>Copy tracked URL</button>}
            <button type="button" onClick={async()=>{done(await db.rpc('set_campaign_tracking_link',{...scope,link_id:link.id,selected_status:link.status==='active'?'paused':'active'}));await trackingLinks.refetch()}}>
              {link.status==='active'?'Pause':'Reactivate'}</button></div></li>})}</ul>
    </Panel>
    <Panel title="Configure pipeline"><p>Stages apply only to this workspace. Renaming or ordering existing stages is reserved to preserve lead history; new stages are appended.</p>
      <ActionForm label="Add stage" onSave={async form => done(await db.rpc('crm_add_stage', { ...scope, stage_label: value(form, 'stage_label').trim() }))}
        success="Pipeline stage added."><label>Stage name<input name="stage_label" required maxLength={60} /></label></ActionForm></Panel>
    <Panel title="Lead pipeline"><Notice error={assignees.error}/>{assignees.isPending&&<p role="status">Loading workspace assignees…</p>}{leads.data?.length ? <div className="table-wrap"><table><thead><tr><th>Lead</th><th>Source</th><th>Campaign</th><th>Stage</th><th>Assignee</th><th>Updated</th></tr></thead>
      <tbody>{leads.data.map(lead => <tr key={lead.id}><td><button className="text-button" onClick={() => setSelected(lead.id)}>{lead.full_name}</button>
        <small>{lead.email ?? lead.phone}{lead.company ? ` · ${lead.company}` : ''}</small></td><td>{lead.source}</td>
        <td>{campaigns.data?.find(campaign => campaign.id === lead.campaign_id)?.name ?? '—'}<small>{lead.utm_campaign ? `utm_campaign=${lead.utm_campaign}` : ''}</small></td>
        <td><select aria-label={`Stage for ${lead.full_name}`} value={lead.stage_id} onChange={event => void move(lead,event.target.value)}>
          {stages.data?.map(stage => <option key={stage.id} value={stage.id}>{stage.label}</option>)}</select></td>
        <td><select aria-label={`Assignee for ${lead.full_name}`} value={lead.assigned_to??''} disabled={assignees.isPending||assignees.isError}
          onChange={event=>void assign(lead,event.target.value)}><option value="">Unassigned</option>
          {lead.assigned_to&&!assignees.data?.some(row=>row.user_id===lead.assigned_to)&&<option value={lead.assigned_to}>{assigneeLabel(lead.assigned_to)}</option>}
          {assignees.data?.map(member=><option key={member.user_id} value={member.user_id}>{member.display_label} · {member.role}</option>)}</select></td>
        <td>{new Date(lead.updated_at).toLocaleString()}</td></tr>)}</tbody></table></div>
      : <Empty>No leads are recorded in this workspace. Add one manually or import a reviewed CSV.</Empty>}</Panel>
    <Notice error={failure} />
    {selected && <div className="columns"><Panel title="Lead history"><button type="button" onClick={() => setSelected('')}>Close lead detail</button>
      <Notice error={detail.error}/>{detail.isPending&&<p role="status">Loading lead history…</p>}
      {detail.data?.assignments.map(row=><p key={row.id}><strong>Assignment changed</strong> · {assigneeLabel(row.from_user_id)} → {assigneeLabel(row.to_user_id)}
        <small>{formatLocal(row.created_at,client.timezone)}</small></p>)}
      {detail.data?.history.map(row => <p key={row.id}><strong>{stages.data?.find(stage => stage.id === row.to_stage_id)?.label ?? 'Stage updated'}</strong> {row.note}<small>{formatLocal(row.created_at,client.timezone)}</small></p>)}
      <h3>Attribution touchpoints</h3>{detail.data?.touchpoints.length?<ul className="rows">{detail.data.touchpoints.map(row=><li key={row.id}><div>
        <strong>{row.source} · {row.campaign_id?campaigns.data?.find(item=>item.id===row.campaign_id)?.name??'Campaign':'No campaign'}</strong>
        <small>{formatLocal(row.occurred_at,client.timezone)} · {[row.utm_source&&`source=${row.utm_source}`,row.utm_medium&&`medium=${row.utm_medium}`,
          row.utm_campaign&&`campaign=${row.utm_campaign}`,row.utm_content&&`content=${row.utm_content}`].filter(Boolean).join(' · ')||'No UTM values recorded'}</small>
      </div></li>)}</ul>:detail.data&&!detail.isPending?<Empty>No attribution touchpoints are recorded for this lead.</Empty>:null}
      <h3>Client transactions</h3>{detail.data?.transactions.length?<ul className="rows">{detail.data.transactions.map(row=><li key={row.id}><div>
        <strong>{row.record_type.replace('_',' ')} · {formatExactMoney(row.amount,row.currency_code)}</strong>
        <small>{formatLocal(row.occurred_at,client.timezone)} · {campaigns.data?.find(item=>item.id===row.campaign_id)?.name??'No campaign'} · {row.source}</small>
        {row.external_reference&&<small>Reference {row.external_reference}</small>}
      </div></li>)}</ul>:detail.data&&!detail.isPending?<Empty>No client sales, refunds or adjustments are linked to this lead.</Empty>:null}
      {detail.data?.activities.map(row => <p key={row.id}><strong>{row.kind}</strong> · {row.body}<small>{row.due_at ? `Due ${formatLocal(row.due_at,client.timezone)} · ` : ''}{row.completed_at ? `Completed ${formatLocal(row.completed_at,client.timezone)} · ` : ''}{formatLocal(row.created_at,client.timezone)}</small>
        {row.kind === 'follow_up' && !row.completed_at && <button type="button" onClick={async () => {
          try { setFailure(null); done(await db.rpc('crm_complete_activity', { ...scope, lead: selected, activity: row.id })); await detail.refetch() }
          catch (error) { setFailure(error) }
        }}>Mark follow-up complete</button>}</p>)}
      {!detail.data?.history.length && !detail.data?.activities.length && <Empty>No activity has been recorded yet.</Empty>}
    </Panel><Panel title="Record activity"><ActionForm label="Save activity" onSave={async form => {
      const dueValue = value(form, 'due_at')
      done(await db.rpc('crm_record_activity', { ...scope, lead: selected, activity_kind: value(form, 'kind'), body: value(form, 'body'),
        due: dueValue ? utcFromClientTime(dueValue, client.timezone) : null }))
    }}><label>Activity<select name="kind"><option value="note">Note</option><option value="call">Call</option><option value="email">Email</option>
      <option value="meeting">Meeting</option><option value="follow_up">Follow-up</option></select></label>
      <label>Details<textarea name="body" required maxLength={4000} /></label><label>Follow-up due ({client.timezone})<input name="due_at" type="datetime-local" /></label>
    </ActionForm></Panel></div>}
  </div>
}
