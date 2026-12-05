import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reportCsv } from '../../src/lib/report.ts'

test('report CSV flattens stable fields, escapes delimiters and prevents spreadsheet formulas',()=>{
  const csv=reportCsv({schema_version:2,period:{start:'2026-12-01',end:'2026-12-31',timezone:'Asia/Kolkata'},
    analytics:[{metric_code:'impressions',value:'125',sources:['manual, verified']}],missing_metrics:[{metric_code:'reach',reason:'not_authorized'}],
    freshness:[],publishing:[{status:'published',publication_count:1}],finance:[{currency_code:'INR',net_sales:'-0.000001'}],
    attribution:[{unattributed:true,allocated_revenue:'2.000001'}],lead_funnel:[{campaign_name:'Launch',lead_count:2,converted_count:1}],
    campaign_roi:[{campaign_name:'Launch',currency_code:'INR',attributed_revenue:'4.000000',marketing_cost:'1.000000',roi_percent:'300.00'}],
    content_attribution:[{campaign_name:'Launch',content_label:'email-hero',currency_code:'INR',allocated_revenue:'4.000000'}],
    attribution_run_id:null,attribution_model:null,disclosures:['No zero assumed.']})
  assert.match(csv,/"analytics\[1\]\.sources\[1\]","manual, verified"/)
  assert.match(csv,/"finance\[1\]\.net_sales","'-0\.000001"/)
  assert.match(csv,/"attribution_run_id","not calculated"/)
  assert.match(csv,/"missing_metrics\[1\]\.reason","not_authorized"/)
  assert.match(csv,/"lead_funnel\[1\]\.converted_count","1"/)
  assert.match(csv,/"campaign_roi\[1\]\.roi_percent","300.00"/)
  assert.match(csv,/"content_attribution\[1\]\.content_label","email-hero"/)
  assert.match(csv,/"content_attribution\[1\]\.content_label","email-hero"/)
})
