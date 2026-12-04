import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reportCsv } from '../../src/lib/report.ts'

test('report CSV flattens stable fields, escapes delimiters and prevents spreadsheet formulas',()=>{
  const csv=reportCsv({schema_version:1,period:{start:'2026-12-01',end:'2026-12-31',timezone:'Asia/Kolkata'},
    analytics:[{metric_code:'impressions',value:'125',sources:['manual, verified']}],missing_metrics:[{metric_code:'reach',reason:'not_authorized'}],
    freshness:[],publishing:[{status:'published',publication_count:1}],finance:[{currency_code:'INR',net_sales:'-0.000001'}],
    attribution:[{unattributed:true,allocated_revenue:'2.000001'}],attribution_run_id:null,attribution_model:null,disclosures:['No zero assumed.']})
  assert.match(csv,/"analytics\[1\]\.sources\[1\]","manual, verified"/)
  assert.match(csv,/"finance\[1\]\.net_sales","'-0\.000001"/)
  assert.match(csv,/"attribution_run_id","not calculated"/)
  assert.match(csv,/"missing_metrics\[1\]\.reason","not_authorized"/)
})
