import assert from 'node:assert/strict'
import { createHash,createHmac,randomBytes,randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData,localEnvironment,provisionFixture } from '../../scripts/local-fixtures.mjs'

test('signed website intake creates scoped leads and touchpoints with replay protection and revocation',async()=>{
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env=localEnvironment()
  try {
    const fixture=await provisionFixture(env),owner=env.browser(),publicClient=env.browser(),outsider=env.browser()
    expectData(await owner.auth.signInWithPassword({email:fixture.owner.email,password:fixture.owner.password}))
    expectData(await outsider.auth.signInWithPassword({email:fixture.outsider.email,password:fixture.outsider.password}))
    const client=expectData(await owner.from('clients').insert({organization_id:fixture.org,name:'Signed intake fixture',timezone:'Asia/Kolkata'}).select('id').single()).id
    const campaign=expectData(await owner.from('campaigns').insert({organization_id:fixture.org,client_id:client,name:'Website intake'}).select('id').single()).id
    const secret=randomBytes(32),secretHash=createHash('sha256').update(secret).digest('hex'),keyId=randomUUID()
    expectData(await owner.rpc('create_crm_intake_key',{org:fixture.org,client,key_id:keyId,secret_hash:secretHash,key_label:'Contract website key',campaign}))
    assert.ok((await outsider.rpc('create_crm_intake_key',{org:fixture.org,client,key_id:randomUUID(),secret_hash:secretHash,key_label:'Outsider',campaign})).error)
    const sentAt=Date.now(),requestId=randomUUID(),rawBody=JSON.stringify({name:'Website Lead',email:'signed@example.test',utm_source:'homepage',utm_campaign:'spring'})
    const signingKey=createHash('sha256').update(secret).digest()
    const signature=createHmac('sha256',signingKey).update(`${sentAt}.${requestId}.${rawBody}`).digest('hex')
    const args={p_key_id:keyId,p_sent_at:sentAt,p_request_id:requestId,p_signature:signature,p_raw_body:rawBody}
    const lead=expectData(await publicClient.rpc('ingest_signed_crm_lead',args))
    assert.equal(expectData(await publicClient.rpc('ingest_signed_crm_lead',args)),lead)
    assert.ok((await publicClient.rpc('ingest_signed_crm_lead',{...args,p_request_id:randomUUID(),p_signature:'0'.repeat(64)})).error)
    const row=expectData(await owner.from('leads').select('campaign_id,source,utm_source,duplicate_of').eq('id',lead).single())
    assert.equal(row.campaign_id,campaign);assert.equal(row.source,'website');assert.equal(row.utm_source,'homepage');assert.equal(row.duplicate_of,null)
    const touchpoint=expectData(await owner.from('lead_touchpoints').select('campaign_id,utm_campaign,source').eq('lead_id',lead).single())
    assert.equal(touchpoint.campaign_id,campaign);assert.equal(touchpoint.utm_campaign,'spring');assert.equal(touchpoint.source,'website')
    const duplicateRequestId=randomUUID(),duplicateBody=JSON.stringify({name:'Possible Duplicate',email:'signed@example.test'}),duplicateSentAt=Date.now()
    const duplicateSignature=createHmac('sha256',signingKey).update(`${duplicateSentAt}.${duplicateRequestId}.${duplicateBody}`).digest('hex')
    const duplicateLead=expectData(await publicClient.rpc('ingest_signed_crm_lead',{p_key_id:keyId,p_sent_at:duplicateSentAt,
      p_request_id:duplicateRequestId,p_signature:duplicateSignature,p_raw_body:duplicateBody}))
    const duplicate=expectData(await owner.from('leads').select('duplicate_of').eq('id',duplicateLead).single())
    assert.equal(duplicate.duplicate_of,lead)
    assert.ok((await outsider.rpc('crm_review_duplicate',{org:fixture.org,client,candidate:duplicateLead,decision:'same_person'})).error)
    expectData(await owner.rpc('crm_review_duplicate',{org:fixture.org,client,candidate:duplicateLead,decision:'same_person',note:'Confirmed by staff'}))
    const review=expectData(await owner.from('lead_duplicate_reviews').select('decision,note,matched_lead_id').eq('candidate_lead_id',duplicateLead).single())
    assert.equal(review.decision,'same_person');assert.equal(review.note,'Confirmed by staff');assert.equal(review.matched_lead_id,lead)
    expectData(await owner.rpc('revoke_crm_intake_key',{org:fixture.org,client,key_id:keyId}))
    assert.ok((await publicClient.rpc('ingest_signed_crm_lead',args)).error)
  } finally { await env.sql.end({timeout:5}) }
})
