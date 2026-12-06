import assert from 'node:assert/strict'
import { randomBytes,randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData,localEnvironment,provisionFixture } from '../../scripts/local-fixtures.mjs'

test('campaign link redirects count daily raw visits and remain tenant scoped and pausable',async()=>{
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env=localEnvironment()
  try {
    const fixture=await provisionFixture(env),owner=env.browser(),publicClient=env.browser(),outsider=env.browser()
    expectData(await owner.auth.signInWithPassword({email:fixture.owner.email,password:fixture.owner.password}))
    expectData(await outsider.auth.signInWithPassword({email:fixture.outsider.email,password:fixture.outsider.password}))
    const client=expectData(await owner.from('clients').insert({organization_id:fixture.org,name:'Campaign link fixture',timezone:'Asia/Kolkata'}).select('id').single()).id
    const campaign=expectData(await owner.from('campaigns').insert({organization_id:fixture.org,client_id:client,name:'Tracked launch'}).select('id').single()).id
    const link=randomUUID(),slug=randomBytes(18).toString('base64url'),target='https://example.test/offer?utm_source=qr&utm_medium=offline&utm_campaign=tracked'
    expectData(await owner.rpc('create_campaign_tracking_link',{org:fixture.org,client,link_id:link,slug_value:slug,campaign,
      link_label:'Offline QR',selected_channel:'qr',target_url:target}))
    assert.ok((await outsider.rpc('create_campaign_tracking_link',{org:fixture.org,client,link_id:randomUUID(),slug_value:randomBytes(18).toString('base64url'),
      campaign,link_label:'Outsider',selected_channel:'qr',target_url:target})).error)
    assert.equal(expectData(await publicClient.rpc('record_campaign_link_visit',{p_slug:slug})),target)
    assert.equal(expectData(await publicClient.rpc('record_campaign_link_visit',{p_slug:slug})),target)
    const visits=expectData(await owner.from('campaign_link_daily_visits').select('visit_count').eq('link_id',link).single())
    assert.equal(visits.visit_count,2)
    assert.deepEqual(expectData(await outsider.from('campaign_link_daily_visits').select('link_id').eq('link_id',link)),[])
    expectData(await owner.rpc('set_campaign_tracking_link',{org:fixture.org,client,link_id:link,selected_status:'paused'}))
    assert.ok((await publicClient.rpc('record_campaign_link_visit',{p_slug:slug})).error)
  } finally { await env.sql.end({timeout:5}) }
})
