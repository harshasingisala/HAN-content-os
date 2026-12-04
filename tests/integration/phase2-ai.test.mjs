import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'

test('AI generation drafts are persisted, tenant scoped and require an audited review decision',async()=>{
  assert.equal(process.env.HAN_TEST_STACK,'mega_phase2')
  const env=localEnvironment()
  try {
    const fixture=await provisionFixture(env),owner=env.browser(),outsider=env.browser()
    expectData(await owner.auth.signInWithPassword({email:fixture.owner.email,password:fixture.owner.password}))
    expectData(await outsider.auth.signInWithPassword({email:fixture.outsider.email,password:fixture.outsider.password}))
    const client=expectData(await owner.from('clients').insert({organization_id:fixture.org,name:'AI fixture',timezone:'Asia/Kolkata'}).select('id').single()).id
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
