import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'

test('n8n configuration is tenant scoped and delivery remains disabled until signed activation',async()=>{
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env=localEnvironment()
  try {
    const fixture=await provisionFixture(env),owner=env.browser(),outsider=env.browser()
    expectData(await owner.auth.signInWithPassword({email:fixture.owner.email,password:fixture.owner.password}))
    expectData(await outsider.auth.signInWithPassword({email:fixture.outsider.email,password:fixture.outsider.password}))
    const client=expectData(await owner.from('clients').insert({organization_id:fixture.org,name:'Automation fixture',timezone:'Asia/Kolkata'}).select('id').single()).id
    const connection=randomUUID()
    await env.sql`insert into public.integration_connections(id,organization_id,client_id,provider,label,status,created_by)
      values(${connection},${fixture.org},${client},'n8n','Synthetic automation','awaiting_authorization',${fixture.owner.id})`
    const scope={org:fixture.org,client},events=['crm.lead_created']
    const subscription=expectData(await owner.rpc('configure_n8n_webhook',{...scope,connection,target:'https://flows.example.test/han',events}))
    const saved=expectData(await owner.from('webhook_subscriptions').select('status,target_url').eq('id',subscription).single())
    assert.equal(saved.status,'awaiting_authorization')
    assert.equal(saved.target_url,'https://flows.example.test/han')
    assert.ok((await outsider.rpc('configure_n8n_webhook',{...scope,connection,target:'https://flows.example.test/han',events})).error)

    await env.sql`insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
      values(${fixture.org},${client},${randomUUID()},${randomUUID()},'crm.lead_created')`
    const pending=await env.sql`select count(*)::int as count from han_jobs.jobs where organization_id=${fixture.org}
      and client_id=${client} and kind='webhook.deliver'`
    assert.equal(pending[0].count,0)
  } finally { await env.sql.end({timeout:5}) }
})
