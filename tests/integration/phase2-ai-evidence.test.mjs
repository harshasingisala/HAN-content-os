import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { integrationApi } from '../../server/api.ts'
import { expectData,localEnvironment,provisionFixture } from '../../scripts/local-fixtures.mjs'

test('AI analysis persists only client-scoped analytics evidence references',async()=>{
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env=localEnvironment()
  try {
    const fixture=await provisionFixture(env),owner=env.browser(),outsider=env.browser()
    expectData(await owner.auth.signInWithPassword({email:fixture.owner.email,password:fixture.owner.password}))
    expectData(await outsider.auth.signInWithPassword({email:fixture.outsider.email,password:fixture.outsider.password}))
    const client=expectData(await owner.from('clients').insert({organization_id:fixture.org,name:'AI evidence fixture',timezone:'Asia/Kolkata'}).select('id').single()).id
    const today=new Date().toISOString().slice(0,10),snapshot=expectData(await owner.rpc('record_manual_analytics_snapshot',{org:fixture.org,client,
      snapshot:randomUUID(),idempotency:randomUUID(),period_from:today,period_to:today,metric:'impressions',amount:120,paid:'organic',dimension:'client'}))
    const observation=expectData(await owner.from('analytics_observations').select('id').eq('snapshot_id',snapshot).single()).id
    const api = integrationApi(process.env.HAN_TEST_API_URL, process.env.HAN_TEST_PUBLIC_KEY, undefined, undefined, undefined, {
      adapters: new Map([['openai', { generate: async () => ({ structured: { summary: 'Incomplete fixture response' } }) }]]),
      models: { openai: 'fixture-model' },
    })
    api.listen(0, '127.0.0.1')
    await once(api, 'listening')
    try {
      const token = expectData(await owner.auth.getSession()).session.access_token
      const response = await fetch(`http://127.0.0.1:${api.address().port}/api/ai/analyze`, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ organizationId: fixture.org, clientId: client, provider: 'openai',
          task: 'analysis', periodFrom: today, periodTo: today }),
      })
      assert.equal(response.status, 502)
      assert.deepEqual(await response.json(), { error: 'AI provider returned an invalid analysis response.' })
      assert.deepEqual(expectData(await owner.from('ai_generations').select('id').eq('client_id', client)), [])
    } finally { await new Promise(resolve => api.close(resolve)) }

    const args={org:fixture.org,client,generation:randomUUID(),task_name:'analysis',prompt_rev:'analysis.v1',selected_provider:'openai',selected_model:'fixture-model',
      input_count:30,output_count:15,input_cost:null,output_cost:null,result:{summary:'Synthetic test analysis',insights:[],
        recommendations:[{action:'Test one caption variation',rationale:'Synthetic fixture only',evidence_ids:[observation],confidence:'low',success_measure:'Compare impressions'}],caveats:[]},
      evidence_ids:[observation]}
    assert.ok((await outsider.rpc('record_ai_analysis',args)).error)
    assert.ok((await owner.rpc('record_ai_analysis',{...args,evidence_ids:[randomUUID()]})).error)
    const generation=expectData(await owner.rpc('record_ai_analysis',args))
    const saved=expectData(await owner.from('ai_generation_evidence').select('observation_id').eq('generation_id',generation).single())
    assert.equal(saved.observation_id,observation)
    assert.equal(expectData(await owner.from('ai_generations').select('review_status,task').eq('id',generation).single()).review_status,'pending')
    assert.deepEqual(expectData(await outsider.from('ai_generation_evidence').select('generation_id').eq('client_id',client)),[])
  } finally { await env.sql.end({timeout:5}) }
})
