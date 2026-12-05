import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AiProviderError, aiPrompts, aiProviderReadiness, aiRegistry, anthropicAdapter, exactTokenCostUsd, geminiAdapter, openAiAdapter, sumExactUsd } from '../../server/ai.ts'

const schema={type:'object',additionalProperties:false,properties:{caption:{type:'string'},hashtags:{type:'array',items:{type:'string'}}},required:['caption','hashtags']}
const request={model:'test-model',system:'System instruction',prompt:'Synthetic fixture only',outputSchema:schema}

test('AI provider readiness requires both a configured server adapter and a model',()=>{
  const empty=aiProviderReadiness(aiRegistry({}),{})
  assert.deepEqual(empty.map(row=>row.configured),[false,false,false])
  const configured=aiProviderReadiness(aiRegistry({openai:'fixture-key',gemini:'fixture-key'}),{openai:'gpt-fixture'})
  assert.deepEqual(configured,[{provider:'openai',configured:true,model:'gpt-fixture',costTracking:false,status:'configured_unverified'},
    {provider:'gemini',configured:false,model:null,costTracking:false,status:'awaiting_configuration'},
    {provider:'anthropic',configured:false,model:null,costTracking:false,status:'awaiting_configuration'}])
  assert.equal(aiProviderReadiness(aiRegistry({openai:'fixture-key'}),{openai:'gpt-fixture'},
    {openai:{input:'0.20',output:'0.80'}})[0]?.costTracking,true)
})

test('provider access checks retrieve only the configured model from fixed hosts using server credentials',async()=>{
  const seen:Array<{url:string;init:RequestInit|undefined}> = []
  const transport=async(input:string|URL|Request,init?:RequestInit)=>{
    seen.push({url:String(input),init})
    return Response.json(String(input).includes('generativelanguage.googleapis.com')?{name:'models/gemini-fixture'}:
      String(input).includes('anthropic.com')?{id:'claude-fixture'}:{id:'gpt-fixture'})
  }
  await aiRegistry({openai:'openai-secret',gemini:'gemini-secret',anthropic:'anthropic-secret'},transport).get('openai')!.checkModel('gpt-fixture')
  await aiRegistry({openai:'openai-secret',gemini:'gemini-secret',anthropic:'anthropic-secret'},transport).get('gemini')!.checkModel('gemini-fixture')
  await aiRegistry({openai:'openai-secret',gemini:'gemini-secret',anthropic:'anthropic-secret'},transport).get('anthropic')!.checkModel('claude-fixture')
  assert.deepEqual(seen.map(row=>new URL(row.url).host),['api.openai.com','generativelanguage.googleapis.com','api.anthropic.com'])
  assert.ok(seen.every(row=>row.init?.method==='GET'&&row.init.redirect==='error'))
  assert.equal(new Headers(seen[0].init?.headers).get('authorization'),'Bearer openai-secret')
  assert.equal(new Headers(seen[1].init?.headers).get('x-goog-api-key'),'gemini-secret')
  assert.equal(new Headers(seen[2].init?.headers).get('x-api-key'),'anthropic-secret')
  assert.equal(seen.some(row=>row.url.includes('secret')),false)
})

test('model access checks classify rejected credentials, missing models, rate limits and invalid responses',async()=>{
  for(const [status,expected] of [[401,'permission_denied'],[404,'model_unavailable'],[429,'rate_limited'],[503,'unavailable']] as const){
    const adapter=openAiAdapter('fixture-key',async()=>new Response(null,{status}))
    await assert.rejects(adapter.checkModel('gpt-fixture'),error=>error instanceof AiProviderError&&error.status===expected)
  }
  const invalid=openAiAdapter('fixture-key',async()=>Response.json({model:'missing-id'}))
  await assert.rejects(invalid.checkModel('gpt-fixture'),error=>error instanceof AiProviderError&&error.status==='invalid_response')
  const network=openAiAdapter('fixture-key',async()=>{throw new TypeError('network down')})
  await assert.rejects(network.checkModel('gpt-fixture'),/network down/)
})

test('OpenAI Responses adapter uses a fixed host, no stored response, JSON schema and parses usage',async()=>{
  let captured:RequestInit|undefined, url=''
  const adapter=openAiAdapter('fixture-key',async(input,init)=>{
    url=String(input);captured=init
    return Response.json({id:'resp-fixture',model:'test-model',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"caption":"Hello","hashtags":["#hello"]}'}]}],
      usage:{input_tokens:10,output_tokens:5,total_tokens:15}})
  })
  const result=await adapter.generate(request)
  assert.equal(url,'https://api.openai.com/v1/responses')
  assert.equal((captured?.redirect),'error')
  assert.equal(JSON.parse(String(captured?.body)).store,false)
  assert.deepEqual(result.usage,{inputTokens:10,outputTokens:5,totalTokens:15})
  assert.equal(result.providerRequestId,'resp-fixture')
})

test('Gemini Interactions adapter uses server key and structured output configuration',async()=>{
  let captured:RequestInit|undefined
  const adapter=geminiAdapter('fixture-key',async(_input,init)=>{
    captured=init
    return Response.json({id:'interaction-fixture',model:'test-model',status:'completed',steps:[{type:'model_output',content:[{type:'text',
      text:'{"caption":"Hello","hashtags":[]}'}]}],usage:{total_tokens:15,total_input_tokens:10,total_output_tokens:5}})
  })
  const result=await adapter.generate(request)
  const body=JSON.parse(String(captured?.body))
  assert.equal((captured?.headers as Record<string,string>)['x-goog-api-key'],'fixture-key')
  assert.equal(body.store,false)
  assert.deepEqual(body.response_format,{type:'text',mime_type:'application/json',schema})
  assert.equal(result.usage.totalTokens,15)
})

test('Anthropic adapter forces a validated tool schema and normalizes token usage',async()=>{
  let captured:RequestInit|undefined
  const adapter=anthropicAdapter('fixture-key',async(_input,init)=>{
    captured=init
    return Response.json({id:'msg-fixture',model:'test-model',stop_reason:'tool_use',content:[{type:'tool_use',input:{caption:'Hello',hashtags:[]}}],
      usage:{input_tokens:8,output_tokens:3}})
  })
  const result=await adapter.generate(request)
  const body=JSON.parse(String(captured?.body))
  assert.equal((captured?.headers as Record<string,string>)['anthropic-version'],'2023-06-01')
  assert.deepEqual(body.tool_choice,{type:'tool',name:'han_ai_output'})
  assert.equal(result.usage.totalTokens,11)
})

test('all adapters reject schema-invalid output, classify provider limits and require explicit credentials',async()=>{
  const badOpenAi=openAiAdapter('fixture',async()=>Response.json({id:'x',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"caption":3,"unknown":true}'}]}]}))
  await assert.rejects(()=>badOpenAi.generate(request),AiProviderError)
  const limited=openAiAdapter('fixture',async()=>new Response('{}',{status:429,headers:{'retry-after':'4'}}))
  await assert.rejects(()=>limited.generate(request),error=>error instanceof AiProviderError&&error.status==='rate_limited'&&error.retryAfterSeconds===4)
  await assert.rejects(()=>openAiAdapter('').generate(request),error=>error instanceof AiProviderError&&error.status==='configuration')
  const noUsage=openAiAdapter('fixture',async()=>Response.json({id:'x',status:'completed',output:[{type:'message',content:[{type:'output_text',text:'{"caption":"Hello","hashtags":[]}'}]}]}))
  assert.deepEqual((await noUsage.generate(request)).usage,{inputTokens:null,outputTokens:null,totalTokens:null})
})

test('versioned prompt catalog includes distinct client-safe tasks',()=>{
  assert.deepEqual(Object.keys(aiPrompts),['caption','adaptation','audit','analysis','strategy','experiment'])
  assert.ok(Object.values(aiPrompts).every(prompt=>/^\w+\.v\d+$/.test(prompt.version)))
})

test('analytics recommendation schema requires cited evidence and bounded confidence',async()=>{
  const modelOutput={summary:'Measured trend',insights:[],recommendations:[{action:'Test one variation',rationale:'Evidence suggests a change worth testing.',
    evidence_ids:['123e4567-e89b-42d3-a456-426614174000'],confidence:'low',success_measure:'Compare future impressions'}],caveats:[]}
  const adapter=openAiAdapter('fixture',async()=>Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(modelOutput)}]}]}))
  await adapter.generate({...request,outputSchema:aiPrompts.analysis.schema})
  const invalid={...modelOutput,recommendations:[{...modelOutput.recommendations[0],evidence_ids:[],confidence:'certain'}]}
  const bad=openAiAdapter('fixture',async()=>Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(invalid)}]}]}))
  await assert.rejects(()=>bad.generate({...request,outputSchema:aiPrompts.analysis.schema}),error=>error instanceof AiProviderError&&error.status==='invalid_response')
})

test('AI provider costs use explicit decimal rates and never coerce money to floating point',()=>{
  assert.equal(exactTokenCostUsd(1000,'1.25'),'0.00125')
  assert.equal(exactTokenCostUsd(0,'99'),'0')
  assert.equal(sumExactUsd('0.000000000001','0.000000000009'),'0.00000000001')
  assert.throws(()=>exactTokenCostUsd(3,'-1'),/Invalid token pricing/)
})
