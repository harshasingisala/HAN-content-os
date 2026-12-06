import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'

function done(result) { assert.equal(result.error,null,result.error?.message) }

test('exact-decimal ledger, refund caps, atomic import and versioned attribution stay tenant-scoped', async () => {
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env=localEnvironment()
  try {
    const fixture=await provisionFixture(env)
    const owner=env.browser(),outsider=env.browser()
    expectData(await owner.auth.signInWithPassword({email:fixture.owner.email,password:fixture.owner.password}))
    expectData(await outsider.auth.signInWithPassword({email:fixture.outsider.email,password:fixture.outsider.password}))
    const client=expectData(await owner.from('clients').insert({organization_id:fixture.org,name:'Finance fixture',timezone:'Asia/Kolkata'})
      .select('id').single()).id
    const scope={org:fixture.org,client}
    const campaignA=expectData(await owner.from('campaigns').insert({organization_id:fixture.org,client_id:client,name:'Touch A'}).select('id').single()).id
    const campaignB=expectData(await owner.from('campaigns').insert({organization_id:fixture.org,client_id:client,name:'Touch B'}).select('id').single()).id
    const lead=expectData(await owner.rpc('crm_create_lead',{...scope,lead_name:'Finance Lead',lead_email:'finance@example.test',campaign:campaignA,
      utm_source:'qr',utm_medium:'offline'}))
    const now=new Date().toISOString()
    const sale=expectData(await owner.rpc('record_financial_transaction',{...scope,transaction_type:'sale',occurred:now,currency:'INR',
      amount_value:'100.000002',lead,campaign:campaignA,source:'manual',external_ref:'order-1'}))
    expectData(await owner.rpc('record_lead_touchpoint',{...scope,lead,campaign:campaignB,occurred:now,source:'whatsapp',utm_source:'wa'}))
    const refund=expectData(await owner.rpc('record_financial_transaction',{...scope,transaction_type:'refund',occurred:now,currency:'INR',
      amount_value:'25.000001',original:sale,source:'manual',external_ref:'refund-1'}))
    expectData(await owner.rpc('record_financial_transaction',{...scope,transaction_type:'adjustment',occurred:now,currency:'INR',
      amount_value:'5.000000',original:sale,source:'manual',external_ref:'adjust-1'}))
    assert.ok((await owner.rpc('record_financial_transaction',{...scope,transaction_type:'refund',occurred:now,currency:'INR',
      amount_value:'100.000000',original:sale,source:'manual'})).error)
    assert.ok((await owner.rpc('record_financial_transaction',{...scope,transaction_type:'sale',occurred:now,currency:'ZZZ',
      amount_value:'1.000000',source:'manual'})).error)
    done(await owner.rpc('record_marketing_cost',{...scope,incurred:now.slice(0,10),currency:'INR',amount_value:'10.000001',source:'manual',campaign:campaignA}))
    assert.ok((await owner.rpc('record_financial_transaction',{...scope,transaction_type:'sale',occurred:now,currency:'ZZZ',
      amount_value:'1.000000',source:'manual'})).error)
    assert.ok((await outsider.rpc('record_financial_transaction',{...scope,transaction_type:'sale',occurred:now,currency:'INR',
      amount_value:'1',source:'manual'})).error)
    const duplicatePreview=expectData(await owner.rpc('finance_import_preview',{...scope,records:[{type:'sale',external_reference:'order-1'}]}))
    assert.equal(duplicatePreview[0].existing_kind,'transaction')
    const imports=[{type:'sale',occurred_at:now,currency:'INR',amount:'0.000001',source:'csv_import',external_reference:'import-order'}]
    const batch=randomUUID(),imported=expectData(await owner.rpc('import_finance_records',{...scope,batch,records:imports}))
    assert.equal(imported.length,1)
    assert.deepEqual(expectData(await owner.rpc('import_finance_records',{...scope,batch,records:imports})),imported)
    const reconciliation=expectData(await owner.rpc('reconcile_finance_import',{...scope,batch,category:'client_sales',currency:'INR',
      source_total:'0.000001',source_count:1,note:'Source statement tie-out'}))
    assert.ok(expectData(await owner.from('finance_reconciliations').select('matched').eq('id',reconciliation).single()).matched)
    const mismatch=expectData(await owner.rpc('reconcile_finance_import',{...scope,batch,category:'client_sales',currency:'INR',
      source_total:'0.000002',source_count:2,note:'Mismatch retained'}))
    assert.equal(expectData(await owner.from('finance_reconciliations').select('matched').eq('id',mismatch).single()).matched,false)
    assert.ok((await owner.rpc('import_finance_records',{...scope,batch:randomUUID(),records:[
      {type:'sale',occurred_at:now,currency:'INR',amount:'4.00',external_reference:'rollback-sale'},
      {type:'refund',occurred_at:now,currency:'INR',amount:'1.00',original_transaction_id:randomUUID(),external_reference:'invalid-refund'},
    ]})).error)
    assert.deepEqual(expectData(await owner.from('sales_transactions').select('id').eq('external_reference','rollback-sale')),[])
    const run=randomUUID(),from=new Date(Date.now()-86400000).toISOString().slice(0,10),to=new Date(Date.now()+86400000).toISOString().slice(0,10)
    expectData(await owner.rpc('run_revenue_attribution',{...scope,run,model:'linear',period_from:from,period_to:to,focus_campaign:null}))
    const allocations=await env.sql`select allocated_revenue::text from public.attribution_allocations
      where attribution_run_id=${run} and transaction_id=${sale}`
    const toMicros=value=>{const [whole,fraction='']=value.split('.');return BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'))}
    assert.equal(allocations.reduce((sum,row)=>sum+toMicros(row.allocated_revenue),0n),80000001n)
    const report=expectData(await owner.rpc('finance_period_summary',{...scope,period_from:from,period_to:to}))
    const inr=report.find(row=>row.currency_code==='INR')
    assert.equal(inr.net_sales,'80.000002')
    assert.equal(inr.marketing_cost,'10.000001')
    assert.equal(inr.attributed_revenue,'80.000001')
    assert.ok((await outsider.from('sales_transactions').select('id').eq('client_id',client)).data?.length===0)
    assert.ok(refund)
  } finally { await env.sql.end({timeout:5}) }
})
