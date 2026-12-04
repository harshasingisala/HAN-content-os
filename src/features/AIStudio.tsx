import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { z } from 'zod'
import { ActionForm, Empty, Notice, Panel, value } from '../components/forms'
import type { Db } from '../lib/api'
import type { AiGeneration, Client } from '../lib/database'

const generated=z.object({id:z.uuid(),task:z.enum(['caption','adaptation','audit']),promptVersion:z.string(),provider:z.enum(['openai','gemini','anthropic']),
  model:z.string(),usage:z.object({inputTokens:z.number().nullable(),outputTokens:z.number().nullable(),totalTokens:z.number().nullable()}),output:z.record(z.string(),z.unknown()),
  estimatedCost:z.object({currency:z.literal('USD'),input:z.string(),output:z.string(),total:z.string()}).nullable(),reviewStatus:z.literal('pending')})
const taskLabel={caption:'Caption assistance',adaptation:'Platform adaptation',audit:'Content audit'}
const providerLabel={openai:'OpenAI',gemini:'Gemini',anthropic:'Claude'}

export function AIStudio({db,client}:{db:Db;client:Client}) {
  const cache=useQueryClient(),scope={organizationId:client.organization_id,clientId:client.id}
  const [failure,setFailure]=useState<unknown>(null),[busy,setBusy]=useState(false),[draft,setDraft]=useState<z.infer<typeof generated>|null>(null)
  const generations=useQuery({queryKey:['ai-generations',client.id],queryFn:async()=>{
    const result=await db.from('ai_generations').select('*').eq('organization_id',scope.organizationId).eq('client_id',client.id)
      .order('created_at',{ascending:false}).limit(100)
    if(result.error)throw result.error
    return result.data as AiGeneration[]
  }})
  async function generate(form:FormData) {
    setBusy(true);setFailure(null);setDraft(null)
    try {
      const session=await db.auth.getSession()
      if(session.error||!session.data.session)throw new Error('Sign in again to use the AI studio.')
      const response=await fetch('http://127.0.0.1:8787/api/ai/generate',{method:'POST',redirect:'error',headers:{authorization:'Bearer '+session.data.session.access_token,
        'content-type':'application/json'},body:JSON.stringify({...scope,provider:value(form,'provider'),task:value(form,'task'),platform:value(form,'platform'),
          brandContext:value(form,'brand_context'),brief:value(form,'brief')})})
      const body=await response.json() as unknown
      if(!response.ok)throw new Error(typeof body==='object'&&body!==null&&'error'in body?String(body.error):`AI request failed (${response.status}).`)
      setDraft(generated.parse(body));await generations.refetch()
    } catch(error){setFailure(error)} finally{setBusy(false)}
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
    <ActionForm label={busy?'Generating…':'Generate review draft'} reset={false} onSave={generate}>
      <label>Provider<select name="provider" defaultValue="openai">{Object.entries(providerLabel).map(([key,label])=><option value={key} key={key}>{label}</option>)}</select></label>
      <label>Task<select name="task" defaultValue="caption">{Object.entries(taskLabel).map(([key,label])=><option value={key} key={key}>{label}</option>)}</select></label>
      <label>Platform<input name="platform" maxLength={80} placeholder="Instagram, LinkedIn…" /></label>
      <label>Brand context and guidelines<textarea name="brand_context" maxLength={8000} rows={5} placeholder="Voice, audience, approved claims, forbidden claims" /></label>
      <label>Brief and source material<textarea name="brief" required maxLength={12000} rows={6} placeholder="Describe the content task and provide source material" /></label>
    </ActionForm><Notice error={failure} />
    {draft&&<section className="stack" aria-label="AI draft awaiting review"><h3>{taskLabel[draft.task]} · {providerLabel[draft.provider]} · {draft.model}</h3>
      <p>Prompt {draft.promptVersion} · {draft.usage.inputTokens??'input usage unavailable'} input / {draft.usage.outputTokens??'output usage unavailable'} output tokens · {draft.estimatedCost?`Estimated ${draft.estimatedCost.currency} ${draft.estimatedCost.total}`:'Cost unknown (usage or provider rates unavailable)'} · Pending human review</p>
      <pre className="ai-output">{JSON.stringify(draft.output,null,2)}</pre>
      <div className="button-row"><button className="primary" type="button" onClick={()=>void review(draft.id,'accepted')}>Accept draft</button>
        <button type="button" onClick={()=>void review(draft.id,'rejected')}>Reject draft</button></div>
    </section>}
  </Panel><Panel title="Review history"><Notice error={generations.error} />
    {generations.isPending&&<p role="status">Loading AI review history…</p>}
    {generations.data?.length===0&&<Empty>No AI drafts have been generated for this workspace.</Empty>}
    <ul className="rows">{generations.data?.map(row=><li key={row.id}><div><strong>{taskLabel[row.task]} · {providerLabel[row.provider]}</strong>
      <small>{row.model} · {row.prompt_version} · {row.input_tokens!==null&&row.output_tokens!==null?`${row.input_tokens+row.output_tokens} tokens`:'token usage unavailable'} · {row.total_cost_usd!==null?
        `USD ${row.total_cost_usd} estimated`:'cost unknown'}</small>
      <small>{row.review_status} · {new Date(row.created_at).toLocaleString()}</small></div>
      {row.review_status==='pending'&&<div className="button-row"><button type="button" onClick={()=>setDraft(generated.parse({id:row.id,task:row.task,
        promptVersion:row.prompt_version,provider:row.provider,model:row.model,usage:{inputTokens:row.input_tokens,outputTokens:row.output_tokens,
          totalTokens:row.input_tokens!==null&&row.output_tokens!==null?row.input_tokens+row.output_tokens:null},output:row.output_data,estimatedCost:row.input_cost_usd===null||row.output_cost_usd===null?null:
            {currency:'USD',input:row.input_cost_usd,output:row.output_cost_usd,total:row.total_cost_usd??'0'},
          reviewStatus:'pending'}))}>Review</button>
        <button type="button" onClick={()=>void review(row.id,'rejected')}>Reject</button></div>}</li>)}</ul>
  </Panel></div></div>
}
