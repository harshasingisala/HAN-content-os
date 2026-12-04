import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'

test('reports snapshot actual scoped records and audit CSV/PDF exports',async()=>{
  assert.equal(process.env.HAN_TEST_STACK,'mega_phase2')
  const env=localEnvironment()
  try {
    const fixture=await provisionFixture(env),owner=env.browser(),outsider=env.browser()
    expectData(await owner.auth.signInWithPassword({email:fixture.owner.email,password:fixture.owner.password}))
    expectData(await outsider.auth.signInWithPassword({email:fixture.outsider.email,password:fixture.outsider.password}))
    const client=expectData(await owner.from('clients').insert({organization_id:fixture.org,name:'Report fixture',timezone:'Asia/Kolkata'}).select('id').single()).id
    const scope={org:fixture.org,client},now=new Date(),from=new Date(now.getTime()-2*86400000).toISOString().slice(0,10),to=new Date(now.getTime()+2*86400000).toISOString().slice(0,10)
    expectData(await owner.rpc('record_financial_transaction',{...scope,transaction_type:'sale',occurred:now.toISOString(),currency:'INR',amount_value:'12.000001',
      source:'synthetic_report_fixture',external_ref:'report-sale'}))
    const id=expectData(await owner.rpc('create_report_snapshot',{...scope,report:randomUUID(),report_kind:'client_safe',period_from:from,period_to:to}))
    const row=expectData(await owner.from('report_snapshots').select('data,client_timezone').eq('id',id).single())
    assert.equal(row.client_timezone,'Asia/Kolkata')
    assert.ok(row.data.finance.some(item=>item.currency_code==='INR'&&item.gross_sales==='12.000001'))
    assert.deepEqual(row.data.analytics,[])
    assert.equal(row.data.attribution_run_id,null)
    assert.ok((await outsider.rpc('record_report_export',{...scope,report:id,format:'csv'})).error)
    expectData(await owner.rpc('record_report_export',{...scope,report:id,format:'pdf'}))
    assert.equal(expectData(await owner.from('report_export_audit').select('export_format').eq('report_id',id).single()).export_format,'pdf')
    assert.deepEqual(expectData(await outsider.from('report_snapshots').select('id').eq('client_id',client)),[])
  } finally { await env.sql.end({timeout:5}) }
})
