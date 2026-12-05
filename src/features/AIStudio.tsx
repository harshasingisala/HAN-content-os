import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { z } from 'zod'
import { ActionForm, Empty, Notice, Panel, value } from '../components/forms'
import { data, done } from '../lib/api'
import { sameOriginApiPath } from '../lib/server-api-url'
import type { Db } from '../lib/api'
import type { AiBrandGuidelineVersion, AiGeneration, AnalyticsObservation, AnalyticsSnapshot, Client } from '../lib/database'
import { todayInTimezone } from '../lib/domain'

const generated=z.object({id:z.uuid(),task:z.enum(['caption','adaptation','audit','analysis','strategy','experiment']),promptVersion:z.string(),provider:z.enum(['openai','gemini','anthropic']),
  model:z.string(),usage:z.object({inputTokens:z.number().nullable(),outputTokens:z.number().nullable(),totalTokens:z.number().nullable()}),output:z.record(z.string(),z.unknown()),
  evidence:z.array(z.object({id:z.uuid(),metric:z.string(),value:z.union([z.number(),z.string()]),currency:z.string().nullable(),period:z.string(),paidType:z.string(),
    source:z.string(),sourceLabel:z.string(),sourceStatus:z.string(),collectedAt:z.string(),campaignId:z.string().nullable(),contentId:z.string().nullable(),accountId:z.string().nullable(),publicationId:z.string().nullable().optional()})).optional(),
  estimatedCost:z.object({currency:z.literal('USD'),input:z.string(),output:z.string(),total:z.string()}).nullable(),reviewStatus:z.literal('pending'),
  brandGuidelinesVersionId:z.uuid().nullable().optional(),brandGuidelinesVersion:z.number().int().positive().nullable().optional()})
const capabilityResponse=z.object({providers:z.array(z.object({provider:z.enum(['openai','gemini','anthropic']),configured:z.boolean(),
  model:z.string().nullable(),costTracking:z.boolean(),status:z.enum(['awaiting_configuration','configured_unverified'])}))})
const providerCheckResponse=z.object({provider:z.enum(['openai','gemini','anthropic']),
  status:z.enum(['awaiting_configuration','model_access_verified','credentials_rejected','model_unavailable','rate_limited','provider_unavailable','check_failed']),
  model:z.string().nullable(),costTracking:z.boolean(),checkedAt:z.string().nullable()})
const taskLabel={caption:'Caption assistance',adaptation:'Platform adaptation',audit:'Content audit',analysis:'Performance analysis',
  strategy:'Strategy recommendations',experiment:'Experiment suggestions'}
const providerLabel={openai:'OpenAI',gemini:'Gemini',anthropic:'Claude'}

export function AIStudio({db,client}:{db:Db;client:Client}) {
  const cache=useQueryClient(),scope={organizationId:client.organization_id,clientId:client.id}
  const today=todayInTimezone(client.timezone),[taskChoice,setTaskChoice]=useState('caption')
  const [providerChoice,setProviderChoice]=useState<'openai'|'gemini'|'anthropic'>('openai')
  const [providerCheck,setProviderCheck]=useState<z.infer<typeof providerCheckResponse>|null>(null)
  const [checkingProvider,setCheckingProvider]=useState(false)
  const [failure,setFailure]=useState<unknown>(null),[busy,setBusy]=useState(false),[draft,setDraft]=useState<z.infer<typeof generated>|null>(null)
  const capabilities=useQuery({queryKey:['ai-provider-capabilities',client.id],queryFn:async()=>{
    const session=await db.auth.getSession()
    if(session.error||!session.data.session)throw new Error('Sign in again to check AI configuration.')
    const query=new URLSearchParams(scope)
    const response=await fetch(sameOriginApiPath(`/api/ai/capabilities?${query}`),{redirect:'error',headers:{authorization:'Bearer '+session.data.session.access_token}})
    const body=await response.json() as unknown
    if(!response.ok)throw new Error(typeof body==='object'&&body!==null&&'error'in body?String(body.error):`AI status request failed (${response.status}).`)
    return capabilityResponse.parse(body)
  }})
  const brandGuidelines=useQuery({queryKey:['ai-brand-guidelines',client.id],queryFn:async()=>data(await db.from('client_brand_guideline_versions').select('*')
    .eq('organization_id',scope.organizationId).eq('client_id',client.id).order('version',{ascending:false}).limit(100)) as AiBrandGuidelineVersion[]})
  const [brandContextOverride,setBrandContextOverride]=useState<{client:string;value:string}|null>(null)
  const currentGuidelines=brandGuidelines.data?.[0]
  const brandContext=brandContextOverride?.client===client.id?brandContextOverride.value:currentGuidelines?.guidelines??''
  const readyProviders=useMemo(()=>new Set((capabilities.data?.providers??[]).filter(row=>row.configured).map(row=>row.provider)),[capabilities.data])
  const defaultProvider=readyProviders.has('openai')?'openai':readyProviders.has('gemini')?'gemini':readyProviders.has('anthropic')?'anthropic':'openai'
  useEffect(()=>{if(!readyProviders.has(providerChoice))setProviderChoice(defaultProvider)},[readyProviders,providerChoice,defaultProvider])
  const generations=useQuery({queryKey:['ai-generations',client.id],queryFn:async()=>{
    const result=await db.from('ai_generations').select('*').eq('organization_id',scope.organizationId).eq('client_id',client.id)
      .order('created_at',{ascending:false}).limit(100)
    if(result.error)throw result.error
    return result.data as AiGeneration[]
  }})
  const draftEvidence=useQuery({queryKey:['ai-generation-evidence',client.id,draft?.id],enabled:Boolean(draft&&['analysis','strategy','experiment'].includes(draft.task)&&!draft.evidence),queryFn:async()=>{
    const refs=data(await db.from('ai_generation_evidence').select('observation_id').eq('organization_id',scope.organizationId).eq('client_id',client.id).eq('generation_id',draft!.id))
    if(!refs.length)return []
    const rows=data(await db.from('analytics_observations').select('*').eq('organization_id',scope.organizationId).eq('client_id',client.id)
      .in('id',refs.map(row=>row.observation_id))) as AnalyticsObservation[]
    const snapshots=data(await db.from('analytics_snapshots').select('id,source,source_label,status,collected_at').eq('organization_id',scope.organizationId)
      .eq('client_id',client.id).in('id',[...new Set(rows.map(row=>row.snapshot_id))])) as Pick<AnalyticsSnapshot,'id'|'source'|'source_label'|'status'|'collected_at'>[]
    return rows.map(row=>({...row,snapshot:snapshots.find(snapshot=>snapshot.id===row.snapshot_id)}))
  }})
  const citedRows=draft?.evidence?.length?draft.evidence:(draftEvidence.data??[]).map(row=>({id:row.id,metric:row.metric_code,value:row.metric_value,
    currency:row.currency_code,period:row.metric_period,paidType:row.paid_type,source:row.snapshot?.source??'unknown',
    sourceLabel:row.snapshot?.source_label??'source unavailable',sourceStatus:row.snapshot?.status??'unknown',
    collectedAt:row.snapshot?.collected_at??'',campaignId:row.campaign_id,contentId:row.content_id,accountId:row.account_id}))
  async function generate(form:FormData) {
    setBusy(true);setFailure(null);setDraft(null)
    try {
      const session=await db.auth.getSession()
      if(session.error||!session.data.session)throw new Error('Sign in again to use the AI studio.')
      const selectedTask=value(form,'task'),analysis=['analysis','strategy','experiment'].includes(selectedTask)
      const provider=value(form,'provider')
      if(!readyProviders.has(provider as 'openai'|'gemini'|'anthropic'))throw new Error('This AI provider is awaiting server configuration.')
      const response=await fetch(sameOriginApiPath(`/api/ai/${analysis?'analyze':'generate'}`),{method:'POST',redirect:'error',headers:{authorization:'Bearer '+session.data.session.access_token,
        'content-type':'application/json'},body:JSON.stringify(analysis?{...scope,provider,task:selectedTask,periodFrom:value(form,'period_from'),periodTo:value(form,'period_to')}:
          {...scope,provider,task:selectedTask,platform:value(form,'platform'),brief:value(form,'brief')})})
      const body=await response.json() as unknown
      if(!response.ok)throw new Error(typeof body==='object'&&body!==null&&'error'in body?String(body.error):`AI request failed (${response.status}).`)
      setDraft(generated.parse(body));await generations.refetch()
    } catch(error){setFailure(error)} finally{setBusy(false)}
  }
  async function checkProvider() {
    setCheckingProvider(true);setFailure(null)
    try {
      const session=await db.auth.getSession()
      if(session.error||!session.data.session)throw new Error('Sign in again to check provider access.')
      const response=await fetch(sameOriginApiPath('/api/ai/providers/check'),{method:'POST',redirect:'error',headers:{authorization:'Bearer '+session.data.session.access_token,
        'content-type':'application/json'},body:JSON.stringify({...scope,provider:providerChoice})})
      const body=await response.json() as unknown
      if(!response.ok)throw new Error(typeof body==='object'&&body!==null&&'error'in body?String(body.error):`Provider check failed (${response.status}).`)
      setProviderCheck(providerCheckResponse.parse(body))
    } catch(error){setFailure(error);setProviderCheck(null)} finally{setCheckingProvider(false)}
  }
  async function review(generation:string,decision:'accepted'|'rejected') {
    setFailure(null)
    try { const result=await db.rpc('review_ai_generation',{org:scope.organizationId,client:client.id,generation,decision})
      if(result.error)throw result.error
      await cache.invalidateQueries({queryKey:['ai-generations',client.id]})
      if(draft?.id===generation)setDraft(null)
    } catch(error){setFailure(error)}
  }
  return <div className="stack"><div className="columns"><Panel title="AI Content Studio">
    <p>Generated drafts are stored in this client workspace and require a human review decision. Use only material this team is authorized to send to the selected provider. No provider key is stored in the browser.</p>
    <Panel title="Client brand guidelines">
      <p>Saved guidance is versioned per client. Each content draft uses the latest saved version, which is recorded with the draft for later review.</p>
      {brandGuidelines.isPending&&<p role="status">Loading saved brand guidelines…</p>}
      <Notice error={brandGuidelines.error}/>
      {brandGuidelines.isError&&<button type="button" onClick={()=>void brandGuidelines.refetch()}>Retry loading brand guidelines</button>}
      {currentGuidelines&&<small>Current version {currentGuidelines.version} · saved {new Date(currentGuidelines.created_at).toLocaleString()}</small>}
      {!brandGuidelines.isPending&&!brandGuidelines.isError&&!currentGuidelines&&<p className="empty">No brand guidelines saved. AI drafts will be generated without client-specific brand guidance.</p>}
      <ActionForm label="Save new guideline version" success="Brand guidelines saved as a new version." reset={false} disabled={brandGuidelines.isPending||brandGuidelines.isError}
        onSave={async form=>{const guidelines=value(form,'guidelines');done(await db.rpc('save_client_brand_guidelines',{org:scope.organizationId,client:client.id,guidelines}));
          setBrandContextOverride({client:client.id,value:guidelines});await brandGuidelines.refetch()}}>
        <label>Voice, audience, approved claims, and forbidden claims<textarea name="guidelines" value={brandContext}
          onChange={event=>setBrandContextOverride({client:client.id,value:event.target.value})} maxLength={8000} rows={5} /></label>
      </ActionForm>
    </Panel>
    {capabilities.isPending&&<p role="status">Checking server-side AI provider configuration…</p>}
    <Notice error={capabilities.error}/>
    {capabilities.isError&&<button type="button" onClick={()=>void capabilities.refetch()}>Retry AI configuration check</button>}
    {!!capabilities.data&&!readyProviders.size&&<Empty>Live AI is awaiting server-side provider credentials and model configuration. Saved drafts remain available for review.</Empty>}
    <ActionForm label={busy?'Generating…':'Generate review draft'} reset={false} onSave={generate}
      disabled={busy||capabilities.isPending||capabilities.isError||readyProviders.size===0}>
      <label>Provider and configured model<select name="provider" value={providerChoice} onChange={event=>{setProviderChoice(event.target.value as 'openai'|'gemini'|'anthropic');setProviderCheck(null)}}>{Object.entries(providerLabel).map(([key,label])=>{
        const provider=capabilities.data?.providers.find(row=>row.provider===key)
        return <option value={key} key={key} disabled={!provider?.configured}>{label}{provider?.configured?` · ${provider.model}`:' · awaiting configuration'}</option>})}</select></label>
      <label>Task<select name="task" value={taskChoice} onChange={event=>setTaskChoice(event.target.value)}>{Object.entries(taskLabel).map(([key,label])=><option value={key} key={key}>{label}</option>)}</select></label>
      {['analysis','strategy','experiment'].includes(taskChoice)?<div className="button-row"><label>Analytics from<input name="period_from" type="date" defaultValue={today} required /></label>
        <label>Analytics through<input name="period_to" type="date" defaultValue={today} required /></label></div>:<>
        <label>Platform<input name="platform" maxLength={80} placeholder="Instagram, LinkedIn…" /></label>
        <label>Brief and source material<textarea name="brief" required maxLength={12000} rows={6} placeholder="Describe the content task and provide source material" /></label></>}
    </ActionForm><Notice error={failure} />
    <section className="stack" aria-label="Selected AI provider status"><p>{capabilities.data?.providers.find(row=>row.provider===providerChoice)?.configured?
      `Configured on server · ${capabilities.data.providers.find(row=>row.provider===providerChoice)?.costTracking?'estimated cost tracking configured':'cost rates unavailable; cost will remain unknown'}`:
      'Awaiting server-side provider key and model configuration.'}</p>
      {providerCheck&&<p role="status">{providerCheck.status==='model_access_verified'?`Model metadata access verified for ${providerCheck.model}; this does not verify generation permission.`:
        providerCheck.status==='awaiting_configuration'?'Provider configuration is incomplete.':providerCheck.status==='credentials_rejected'?'The provider rejected the configured credentials.':
        providerCheck.status==='model_unavailable'?'The provider could not find or expose the configured model.':providerCheck.status==='rate_limited'?'The provider rate-limited the status check.':
        providerCheck.status==='provider_unavailable'?'The provider is unavailable or could not be reached.':'The provider returned an invalid status response.'}
        {providerCheck.checkedAt?` Checked ${new Date(providerCheck.checkedAt).toLocaleString()}.`:''}</p>}
      <button type="button" disabled={checkingProvider||!readyProviders.has(providerChoice)} onClick={()=>void checkProvider()}>
        {checkingProvider?'Checking model access…':'Check provider model access'}</button>
    </section>
    {draft&&<section className="stack" aria-label="AI draft awaiting review"><h3>{taskLabel[draft.task]} · {providerLabel[draft.provider]} · {draft.model}</h3>
      <p>Prompt {draft.promptVersion}{draft.brandGuidelinesVersion?` · Brand guidelines v${draft.brandGuidelinesVersion}`:''} · {draft.usage.inputTokens??'input usage unavailable'} input / {draft.usage.outputTokens??'output usage unavailable'} output tokens · {draft.estimatedCost?`Estimated ${draft.estimatedCost.currency} ${draft.estimatedCost.total}`:'Cost unknown (usage or provider rates unavailable)'} · Pending human review</p>
      <pre className="ai-output">{JSON.stringify(draft.output,null,2)}</pre>
      {!!citedRows.length&&<section><h4>Persisted source observations cited</h4><ul>{citedRows.map(row=><li key={row.id}><strong>{row.metric}</strong>: {row.value}{row.currency?` ${row.currency}`:''} · {row.period} · {row.paidType} · {row.sourceLabel} · {row.sourceStatus} · observed {row.collectedAt||'time unavailable'} · observation <code>{row.id}</code></li>)}</ul></section>}
      {draftEvidence.isPending&&<p role="status">Loading cited observations…</p>}<Notice error={draftEvidence.error}/>
      <div className="button-row"><button className="primary" type="button" onClick={()=>void review(draft.id,'accepted')}>Accept draft</button>
        <button type="button" onClick={()=>void review(draft.id,'rejected')}>Reject draft</button></div>
    </section>}
  </Panel><Panel title="Review history"><Notice error={generations.error} />
    {generations.isPending&&<p role="status">Loading AI review history…</p>}
    {generations.data?.length===0&&<Empty>No AI drafts have been generated for this workspace.</Empty>}
    <ul className="rows">{generations.data?.map(row=><li key={row.id}><div><strong>{taskLabel[row.task]} · {providerLabel[row.provider]}</strong>
      <small>{row.model} · {row.prompt_version} · {row.input_tokens!==null&&row.output_tokens!==null?`${row.input_tokens+row.output_tokens} tokens`:'token usage unavailable'} · {row.total_cost_usd!==null?
        `USD ${row.total_cost_usd} estimated`:'cost unknown'}</small>
      <small>{row.review_status} · {new Date(row.created_at).toLocaleString()} · {row.brand_guidelines_version_id?
        `Brand guidelines v${brandGuidelines.data?.find(version=>version.id===row.brand_guidelines_version_id)?.version??'unavailable'}`:'No saved brand guidelines'}</small></div>
      {row.review_status==='pending'&&<div className="button-row"><button type="button" onClick={()=>setDraft(generated.parse({id:row.id,task:row.task,
        promptVersion:row.prompt_version,provider:row.provider,model:row.model,usage:{inputTokens:row.input_tokens,outputTokens:row.output_tokens,
          totalTokens:row.input_tokens!==null&&row.output_tokens!==null?row.input_tokens+row.output_tokens:null},output:row.output_data,estimatedCost:row.input_cost_usd===null||row.output_cost_usd===null?null:
            {currency:'USD',input:row.input_cost_usd,output:row.output_cost_usd,total:row.total_cost_usd??'0'},
          reviewStatus:'pending',brandGuidelinesVersionId:row.brand_guidelines_version_id,brandGuidelinesVersion:brandGuidelines.data?.find(version=>version.id===row.brand_guidelines_version_id)?.version??null}))}>Review</button>
        <button type="button" onClick={()=>void review(row.id,'rejected')}>Reject</button></div>}</li>)}</ul>
  </Panel></div></div>
}
