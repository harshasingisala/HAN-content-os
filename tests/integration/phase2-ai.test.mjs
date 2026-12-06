import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'
import { integrationApi } from '../../server/api.ts'
import { aiRegistry } from '../../server/ai.ts'

test('AI generation drafts are persisted, tenant scoped and require an audited review decision',async()=>{
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env=localEnvironment()
  try {
    const fixture=await provisionFixture(env),owner=env.browser(),outsider=env.browser()
    expectData(await owner.auth.signInWithPassword({email:fixture.owner.email,password:fixture.owner.password}))
    expectData(await outsider.auth.signInWithPassword({email:fixture.outsider.email,password:fixture.outsider.password}))
    const client=expectData(await owner.from('clients').insert({organization_id:fixture.org,name:'AI fixture',timezone:'Asia/Kolkata'}).select('id').single()).id
    const firstGuidelinesId=expectData(await owner.rpc('save_client_brand_guidelines',{org:fixture.org,client,
      guidelines:'Use a concise, friendly voice. Never invent product claims.'}))
    assert.ok((await outsider.rpc('save_client_brand_guidelines',{org:fixture.org,client,guidelines:'Outsider text'})).error)
    const firstGuidelines=expectData(await owner.from('client_brand_guideline_versions').select('id,version,guidelines').eq('id',firstGuidelinesId).single())
    assert.equal(firstGuidelines.version,1)
    assert.equal(firstGuidelines.guidelines,'Use a concise, friendly voice. Never invent product claims.')
    const guidelinesId=expectData(await owner.rpc('save_client_brand_guidelines',{org:fixture.org,client,
      guidelines:'Use a concise, friendly voice. Never invent product claims. Keep every caption under 120 words.'}))
    const latestGuidelines=expectData(await owner.from('client_brand_guideline_versions').select('id,version,guidelines').eq('id',guidelinesId).single())
    assert.equal(latestGuidelines.version,2)
    assert.match(latestGuidelines.guidelines,/under 120 words/)
    assert.ok((await owner.from('client_brand_guideline_versions').update({guidelines:'rewritten'}).eq('id',firstGuidelinesId)).error)
    assert.ok((await owner.from('client_brand_guideline_versions').delete().eq('id',firstGuidelinesId)).error)
    let providerPrompt='',accessChecks=0,providerStatus=200
    const adapters=aiRegistry({openai:'fixture-key'},async(_url,init)=>{
      if(init.method==='GET'){accessChecks++;return providerStatus===200?Response.json({id:'fixture-model'}):new Response(null,{status:providerStatus})}
      providerPrompt=JSON.parse(String(init.body)).input
      return Response.json({id:'fixture-response',model:'fixture-model',status:'completed',
        output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({caption:'Synthetic draft',hashtags:['#fixture'],review_notes:[]})}]}],
        usage:{input_tokens:9,output_tokens:4,total_tokens:13}})
    })
    const api=integrationApi(process.env.HAN_TEST_API_URL,process.env.HAN_TEST_PUBLIC_KEY,undefined,undefined,undefined,
      {adapters,models:{openai:'fixture-model'}})
    await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve))
    try {
      const address=api.address(),apiUrl=`http://127.0.0.1:${address.port}/api/ai/capabilities?${new URLSearchParams({organizationId:fixture.org,clientId:client})}`
      const token=expectData(await owner.auth.getSession()).session.access_token
      const capabilities=await fetch(apiUrl,{headers:{authorization:'Bearer '+token}})
      assert.equal(capabilities.status,200)
      const capabilityBody=await capabilities.json()
      assert.doesNotMatch(JSON.stringify(capabilityBody),/fixture-key/)
      assert.deepEqual(capabilityBody.providers,[{provider:'openai',configured:true,model:'fixture-model',costTracking:false,status:'configured_unverified'},
        {provider:'gemini',configured:false,model:null,costTracking:false,status:'awaiting_configuration'},
        {provider:'anthropic',configured:false,model:null,costTracking:false,status:'awaiting_configuration'}])
      const check=await fetch(`http://127.0.0.1:${address.port}/api/ai/providers/check`,{method:'POST',headers:{authorization:'Bearer '+token,
        'content-type':'application/json'},body:JSON.stringify({organizationId:fixture.org,clientId:client,provider:'openai'})})
      assert.equal(check.status,200)
      const checkResult=await check.json()
      assert.equal(checkResult.provider,'openai')
      assert.equal(checkResult.status,'model_access_verified')
      assert.equal(checkResult.model,'fixture-model')
      assert.equal(checkResult.costTracking,false)
      assert.ok(Number.isFinite(Date.parse(checkResult.checkedAt)))
      providerStatus=401
      const rejected=await fetch(`http://127.0.0.1:${address.port}/api/ai/providers/check`,{method:'POST',headers:{authorization:'Bearer '+token,
        'content-type':'application/json'},body:JSON.stringify({organizationId:fixture.org,clientId:client,provider:'openai'})})
      assert.equal((await rejected.json()).status,'credentials_rejected')
      providerStatus=200
      const unconfigured=await fetch(`http://127.0.0.1:${address.port}/api/ai/providers/check`,{method:'POST',headers:{authorization:'Bearer '+token,
        'content-type':'application/json'},body:JSON.stringify({organizationId:fixture.org,clientId:client,provider:'gemini'})})
      assert.deepEqual(await unconfigured.json(),{provider:'gemini',status:'awaiting_configuration',model:null,costTracking:false,checkedAt:null})
      const generation=await fetch(`http://127.0.0.1:${address.port}/api/ai/generate`,{method:'POST',headers:{authorization:'Bearer '+token,
        'content-type':'application/json'},body:JSON.stringify({organizationId:fixture.org,clientId:client,provider:'openai',task:'caption',
          platform:'Instagram',brief:'界'.repeat(12000)})})
      if(generation.status!==201)throw new Error('AI fixture generation failed: '+await generation.text())
      const generated=await generation.json()
      assert.equal(generated.brandGuidelinesVersionId,guidelinesId)
      assert.equal(generated.brandGuidelinesVersion,2)
      assert.match(providerPrompt,/concise, friendly voice/)
      assert.match(providerPrompt,/Never invent product claims/)
      assert.match(providerPrompt,/under 120 words/)
      assert.ok(providerPrompt.includes('界'.repeat(12000)))
      assert.equal(expectData(await owner.from('ai_generations').select('brand_guidelines_version_id').eq('id',generated.id).single())
        .brand_guidelines_version_id,guidelinesId)
      const outsiderToken=expectData(await outsider.auth.getSession()).session.access_token
      assert.equal((await fetch(apiUrl,{headers:{authorization:'Bearer '+outsiderToken}})).status,403)
      const checksBeforeDeniedRequest=accessChecks
      assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/ai/providers/check`,{method:'POST',headers:{authorization:'Bearer '+outsiderToken,
        'content-type':'application/json'},body:JSON.stringify({organizationId:fixture.org,clientId:client,provider:'openai'})})).status,403)
      assert.equal(accessChecks,checksBeforeDeniedRequest)
      assert.equal((await fetch(apiUrl)).status,401)
    } finally { await new Promise(resolve=>api.close(resolve)) }
    const args={org:fixture.org,client,generation:randomUUID(),task_name:'caption',prompt_rev:'caption.v1',selected_provider:'openai',selected_model:'fixture-model',
      input_count:12,output_count:7,input_cost:'0.000001000000',output_cost:'0.000002000000',result:{caption:'Synthetic development draft',hashtags:['#fixture']}}
    assert.ok((await outsider.rpc('record_ai_generation',args)).error)
    const id=expectData(await owner.rpc('record_ai_generation',args))
    assert.equal(expectData(await owner.from('ai_generations').select('review_status').eq('id',id).single()).review_status,'pending')
    assert.ok((await outsider.rpc('review_ai_generation',{org:fixture.org,client,generation:id,decision:'accepted'})).error)
    expectData(await owner.rpc('review_ai_generation',{org:fixture.org,client,generation:id,decision:'accepted'}))
    assert.equal(expectData(await owner.from('ai_generations').select('review_status').eq('id',id).single()).review_status,'accepted')
    assert.ok((await owner.rpc('review_ai_generation',{org:fixture.org,client,generation:id,decision:'rejected'})).error)
    assert.deepEqual(expectData(await outsider.from('ai_generations').select('id').eq('client_id',client)),[])
  } finally { await env.sql.end({timeout:5}) }
})
