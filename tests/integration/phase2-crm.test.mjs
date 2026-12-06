import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'

function done(result) { assert.equal(result.error, null, result.error?.message) }

test('CRM lead, pipeline, history and activity flows are persisted and tenant-scoped', async () => {
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env = localEnvironment()
  try {
    const fixture = await provisionFixture(env)
    const owner = env.browser(), scoped = env.browser(), outsider = env.browser()
    expectData(await owner.auth.signInWithPassword({ email: fixture.owner.email, password: fixture.owner.password }))
    expectData(await scoped.auth.signInWithPassword({ email: fixture.scoped.email, password: fixture.scoped.password }))
    expectData(await outsider.auth.signInWithPassword({ email: fixture.outsider.email, password: fixture.outsider.password }))
    const client = expectData(await owner.from('clients').insert({ organization_id: fixture.org, name: 'CRM fixture', timezone: 'Asia/Kolkata' })
      .select('id').single()).id
    await env.sql`insert into public.admin_client_access(organization_id,client_id,user_id)
      values (${fixture.org},${client},${fixture.scoped.id})`
    const campaign = expectData(await owner.from('campaigns').insert({ organization_id: fixture.org, client_id: client, name: 'Launch' })
      .select('id').single()).id
    const scope = { org: fixture.org, client }
    const lead = expectData(await scoped.rpc('crm_create_lead', { ...scope, lead_name: 'Asha Rao', lead_email: 'ASHA@example.test',
      lead_phone: null, lead_company: 'Studio', lead_source: 'qr', lead_notes: 'Interest noted', campaign,
      utm_source: 'offline', utm_medium: 'qr', utm_campaign: 'launch', utm_term: null, utm_content: 'poster' }))
    const firstTouch = expectData(await scoped.from('lead_touchpoints').select('campaign_id,source,utm_source,utm_medium,utm_campaign,utm_content')
      .eq('organization_id', fixture.org).eq('client_id', client).eq('lead_id', lead).single())
    assert.deepEqual(firstTouch, { campaign_id: campaign, source: 'qr', utm_source: 'offline', utm_medium: 'qr',
      utm_campaign: 'launch', utm_content: 'poster' }, 'manual and imported lead creation retains its first attribution touchpoint')
    const directory=expectData(await scoped.rpc('crm_assignment_directory',scope))
    assert.ok(directory.some(row=>row.user_id===fixture.scoped.id))
    assert.ok(directory.some(row=>row.user_id===fixture.owner.id))
    assert.deepEqual(expectData(await outsider.rpc('crm_assignment_directory',scope)),[])
    done(await scoped.rpc('crm_assign_lead',{...scope,lead,assigned:fixture.scoped.id}))
    assert.equal(expectData(await owner.from('leads').select('assigned_to').eq('id',lead).single()).assigned_to,fixture.scoped.id)
    let assignments=expectData(await owner.from('lead_assignment_history').select('from_user_id,to_user_id,actor_id').eq('lead_id',lead))
    assert.deepEqual(assignments,[{from_user_id:null,to_user_id:fixture.scoped.id,actor_id:fixture.scoped.id}])
    assert.ok((await scoped.rpc('crm_assign_lead',{...scope,lead,assigned:fixture.outsider.id})).error,
      'users without client access cannot receive leads')
    done(await scoped.rpc('crm_assign_lead',{...scope,lead,assigned:fixture.scoped.id}))
    assert.equal(expectData(await owner.from('lead_assignment_history').select('id').eq('lead_id',lead)).length,1,
      'replaying the current assignee creates no duplicate audit event')
    done(await scoped.rpc('crm_assign_lead',{...scope,lead,assigned:null}))
    assignments=expectData(await owner.from('lead_assignment_history').select('from_user_id,to_user_id').eq('lead_id',lead).order('created_at'))
    assert.deepEqual(assignments,[{from_user_id:null,to_user_id:fixture.scoped.id},{from_user_id:fixture.scoped.id,to_user_id:null}])
    assert.ok((await outsider.rpc('crm_assign_lead',{...scope,lead,assigned:fixture.owner.id})).error)
    const [stages, row] = await Promise.all([
      owner.from('crm_pipeline_stages').select('*').eq('organization_id',fixture.org).eq('client_id',client).order('position'),
      owner.from('leads').select('*').eq('id',lead).single(),
    ])
    assert.equal(expectData(stages).length, 4)
    assert.equal(expectData(row).email, 'asha@example.test')
    assert.equal(row.data.utm_medium, 'qr')
    const qualified = stages.data.find(stage => stage.stage_key === 'qualified')
    done(await scoped.rpc('crm_move_lead', { ...scope, lead, next_stage: qualified.id, note: 'Qualified on call' }))
    const activity = expectData(await scoped.rpc('crm_record_activity', { ...scope, lead, activity_kind: 'follow_up', body: 'Call next week',
      due: new Date(Date.now() + 86400000).toISOString() }))
    assert.equal(expectData(await owner.from('leads').select('stage_id').eq('id',lead).single()).stage_id, qualified.id)
    assert.equal(expectData(await owner.from('lead_stage_history').select('*').eq('lead_id',lead)).length, 2)
    assert.equal(expectData(await owner.from('lead_activities').select('*').eq('lead_id',lead)).length, 1)
    done(await scoped.rpc('crm_complete_activity', { ...scope, lead, activity }))
    assert.ok(expectData(await owner.from('lead_activities').select('completed_at').eq('id',activity).single()).completed_at)
    const customStage = expectData(await scoped.rpc('crm_add_stage', { ...scope, stage_label: 'Contacted' }))
    assert.equal(expectData(await owner.from('crm_pipeline_stages').select('stage_key').eq('id',customStage).single()).stage_key,'contacted')
    const batch = randomUUID()
    const records = [
      { name: 'Imported One', email: 'batch@example.test', phone: null, company: null, source: 'csv_import', campaign,
        utm_source: 'qr', duplicate_reviewed: false },
      { name: 'Imported Duplicate', email: 'batch@example.test', phone: null, company: null, source: 'csv_import', campaign,
        utm_source: 'qr', duplicate_reviewed: true },
    ]
    const imported = expectData(await scoped.rpc('crm_import_leads', { ...scope, batch, records }))
    assert.equal(imported.length, 2)
    const importedRows = expectData(await owner.from('leads').select('id,duplicate_of').in('id', imported))
    assert.equal(importedRows.find(row => row.id === imported[0]).duplicate_of, null)
    assert.equal(importedRows.find(row => row.id === imported[1]).duplicate_of, imported[0],
      'reviewed CSV duplicate must be linked to its same-batch match for later manual review')
    done(await scoped.rpc('crm_review_duplicate', { ...scope, candidate: imported[1], decision: 'distinct_people', note: 'Separate records in source statement' }))
    assert.equal(expectData(await owner.from('lead_duplicate_reviews').select('matched_lead_id,decision')
      .eq('candidate_lead_id', imported[1]).single()).matched_lead_id, imported[0])
    expectData(await scoped.rpc('crm_create_lead', { ...scope, lead_name: 'Email match', lead_email: 'ambiguous@example.test',
      lead_phone: null, lead_company: null, lead_source: 'manual', lead_notes: '', campaign: null,
      utm_source: null, utm_medium: null, utm_campaign: null, utm_term: null, utm_content: null }))
    expectData(await scoped.rpc('crm_create_lead', { ...scope, lead_name: 'Phone match', lead_email: null,
      lead_phone: '+919876500001', lead_company: null, lead_source: 'manual', lead_notes: '', campaign: null,
      utm_source: null, utm_medium: null, utm_campaign: null, utm_term: null, utm_content: null }))
    const beforeAmbiguousImport = expectData(await owner.from('leads').select('id').eq('client_id',client)).length
    assert.ok((await scoped.rpc('crm_import_leads', { ...scope, batch: randomUUID(), records: [
      { name: 'Ambiguous match', email: 'ambiguous@example.test', phone: '+919876500001', duplicate_reviewed: true },
    ] })).error, 'ambiguous email and phone matches must not be associated arbitrarily')
    assert.equal(expectData(await owner.from('leads').select('id').eq('client_id',client)).length,beforeAmbiguousImport,
      'an ambiguous duplicate rejects the entire import transaction')
    assert.deepEqual(expectData(await scoped.rpc('crm_import_leads', { ...scope, batch, records })), imported)
    assert.ok((await scoped.rpc('crm_import_leads', { ...scope, batch, records: [{ name: 'Different', email: 'other@example.test' }] })).error)
    const failedBatch = randomUUID(), countBefore = expectData(await owner.from('leads').select('id').eq('client_id',client)).length
    assert.ok((await scoped.rpc('crm_import_leads', { ...scope, batch: failedBatch, records: [
      { name: 'Would Roll Back', email: 'rollback@example.test' }, { name: 'Invalid', email: null, phone: null },
    ] })).error)
    assert.equal(expectData(await owner.from('leads').select('id').eq('client_id',client)).length,countBefore)
    assert.deepEqual(expectData(await outsider.from('leads').select('id').eq('client_id',client)), [])
    assert.ok((await outsider.rpc('crm_create_lead', { ...scope, lead_name: 'Unauthorized', lead_email: 'deny@example.test' })).error)
    assert.ok((await outsider.rpc('crm_import_leads', { ...scope, batch: randomUUID(), records: [{ name: 'Unauthorized', email: 'deny@example.test' }] })).error)
    assert.ok((await scoped.rpc('crm_move_lead', { ...scope, lead: randomUUID(), next_stage: qualified.id })).error)
  } finally { await env.sql.end({ timeout: 5 }) }
})
