import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'

test('reports snapshot actual scoped records and audit CSV/PDF exports',async()=>{
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env=localEnvironment()
  try {
    const fixture=await provisionFixture(env),owner=env.browser(),outsider=env.browser()
    expectData(await owner.auth.signInWithPassword({email:fixture.owner.email,password:fixture.owner.password}))
    expectData(await outsider.auth.signInWithPassword({email:fixture.outsider.email,password:fixture.outsider.password}))
    const client=expectData(await owner.from('clients').insert({organization_id:fixture.org,name:'Report fixture',timezone:'Asia/Kolkata'}).select('id').single()).id
    const scope={org:fixture.org,client},now=new Date(),from=new Date(now.getTime()-2*86400000).toISOString().slice(0,10),to=new Date(now.getTime()+2*86400000).toISOString().slice(0,10)
    const campaign=expectData(await owner.from('campaigns').insert({organization_id:fixture.org,client_id:client,name:'Report campaign'}).select('id').single()).id
    const lead=expectData(await owner.rpc('crm_create_lead',{...scope,lead_name:'Converted report lead',lead_email:'report-lead@example.test',campaign,
      utm_source:'newsletter',utm_medium:'email',utm_campaign:'report-campaign',utm_content:'launch-message'}))
    const convertedStage=expectData(await owner.from('crm_pipeline_stages').select('id').eq('organization_id',fixture.org).eq('client_id',client)
      .eq('stage_key','converted').single()).id
    expectData(await owner.rpc('crm_move_lead',{...scope,lead,next_stage:convertedStage,note:'Sale confirmed'}))
    expectData(await owner.rpc('record_financial_transaction',{...scope,transaction_type:'sale',occurred:new Date().toISOString(),currency:'INR',amount_value:'12.000001',
      lead,campaign,source:'synthetic_report_fixture',external_ref:'report-sale'}))
    expectData(await owner.rpc('record_financial_transaction',{...scope,transaction_type:'sale',occurred:now.toISOString(),currency:'INR',amount_value:'4.000000',
      source:'synthetic_report_fixture',external_ref:'unattributed-report-sale'}))
    expectData(await owner.rpc('record_marketing_cost',{...scope,incurred:now.toISOString().slice(0,10),currency:'INR',amount_value:'3.000000',
      source:'synthetic_report_fixture',campaign,external_ref:'report-cost'}))
    const attributionRun=randomUUID()
    expectData(await owner.rpc('run_revenue_attribution',{...scope,run:attributionRun,model:'last_touch',period_from:from,period_to:to,focus_campaign:null}))
    const id=expectData(await owner.rpc('create_report_snapshot',{...scope,report:randomUUID(),report_kind:'client_safe',period_from:from,period_to:to}))
    const row=expectData(await owner.from('report_snapshots').select('data,client_timezone').eq('id',id).single())
    assert.equal(row.client_timezone,'Asia/Kolkata')
    assert.equal(row.data.schema_version,3)
    assert.equal(row.data.finance.find(item=>item.currency_code==='INR').gross_sales,'16.000001')
    assert.deepEqual(row.data.analytics,[])
    assert.equal(row.data.attribution_run_id,attributionRun)
    assert.deepEqual(row.data.lead_funnel,[{campaign_id:campaign,campaign_name:'Report campaign',lead_count:1,converted_count:1,conversion_rate_percent:'100.00'}])
    assert.deepEqual(row.data.campaign_roi,[{campaign_id:campaign,campaign_name:'Report campaign',currency_code:'INR',attributed_revenue:'12.000001',
      marketing_cost:'3.000000',attributed_transactions:1,roi_percent:'300.00'}])
    assert.ok(row.data.attribution.some(item=>item.unattributed&&item.allocated_revenue==='4.000000'))
    assert.ok(row.data.content_attribution.some(item=>item.campaign_id===campaign&&item.utm_content==='launch-message'
      &&item.allocated_revenue==='12.000001'&&item.unattributed===false))
    assert.ok((await outsider.rpc('create_report_snapshot',{...scope,report:randomUUID(),report_kind:'internal',period_from:from,period_to:to})).error)
    assert.ok((await outsider.rpc('record_report_export',{...scope,report:id,format:'csv'})).error)
    expectData(await owner.rpc('record_report_export',{...scope,report:id,format:'pdf'}))
    assert.equal(expectData(await owner.from('report_export_audit').select('export_format').eq('report_id',id).single()).export_format,'pdf')
    assert.deepEqual(expectData(await outsider.from('report_snapshots').select('id').eq('client_id',client)),[])
  } finally { await env.sql.end({timeout:5}) }
})
