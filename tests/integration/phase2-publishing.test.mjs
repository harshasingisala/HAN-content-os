import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'
import { localCredentialVault } from '../../server/credential-vault.ts'
import { ProviderRegistry } from '../../server/providers.ts'
import { socialPublishing } from '../../server/social-publishing.ts'
import { runNextJob } from '../../server/worker.ts'
import { provisionPhase2Worker } from '../../scripts/phase2-worker-login.mjs'

test('manual publishing keeps destination approvals and historical evidence scoped to exact versions', async () => {
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env = localEnvironment()
  let worker
  try {
    const fixture = await provisionFixture(env)
    const signin = async actor => {
      const db = env.browser()
      expectData(await db.auth.signInWithPassword({ email: actor.email, password: actor.password }))
      return db
    }
    const [owner, outsider] = await Promise.all([signin(fixture.owner), signin(fixture.outsider)])
    const org = fixture.org
    const client = expectData(await owner.from('clients').insert({ organization_id: org, name: 'Publishing fixture',
      timezone: 'Asia/Kolkata' }).select('id').single()).id
    const scope = { organization_id: org, client_id: client }
    const campaign = expectData(await owner.from('campaigns').insert({ ...scope, name: 'Launch' }).select('id').single())
    const scheduled = new Date().toISOString()
    const item = expectData(await owner.from('content_items').insert({
      ...scope, campaign_id: campaign.id, title: 'Publication fixture', scheduled_at: scheduled,
    }).select('id').single())
    const addAccount = (platform, name) => owner.from('social_accounts').insert({ ...scope, platform, name })
      .select('id').single().then(expectData)
    const linked = await addAccount('linkedin', 'Company page')
    const meta = await addAccount('facebook', 'Page')
    assert.ok((await outsider.from('social_accounts').insert({ ...scope, platform: 'facebook', name: 'Forbidden' })).error)
    const makeVariant = (account, previous = null, caption = 'Original caption') => owner.rpc('create_publication_variant', {
      org, client, content: item.id, revision: 1, social_account: account.id, previous, caption, headline: '',
      description: '', hashtags: '', call_to_action: '', assets: [],
    }).then(expectData)
    const draft = await makeVariant(linked)
    const secondDestination = await makeVariant(meta)
    const command = (db, variant, action, options = {}) => db.rpc('change_manual_publication', { org, client, variant, action, ...options })
    assert.ok((await command(owner, draft, 'approve')).error)
    const progress = (expected_status, next_status) => owner.rpc('transition_content', {
      item: item.id, expected_revision: 1, expected_status, next_status, review_note: 'Approved fixture',
    }).then(expectData)
    await progress('draft', 'planned')
    await progress('planned', 'in_production')
    await progress('in_production', 'internal_review')
    await progress('internal_review', 'approved')
    assert.ok((await command(outsider, draft, 'approve')).error)
    assert.ok((await command(owner, draft, 'schedule', { scheduled })).error)
    expectData(await command(owner, draft, 'approve'))
    const obsoleteSchedule = expectData(await command(owner, draft, 'schedule', { scheduled }))
    const edited = await makeVariant(linked, draft, 'Updated caption')
    assert.ok((await command(owner, draft, 'confirm', { published: new Date().toISOString(),
      public_link: 'https://www.linkedin.com/feed/update/synthetic' })).error)
    assert.equal(expectData(await command(owner, draft, 'cancel')), obsoleteSchedule)
    expectData(await command(owner, edited, 'approve'))
    const publication = expectData(await command(owner, edited, 'schedule', { scheduled }))
    assert.ok((await command(owner, secondDestination, 'schedule', { scheduled })).error)
    assert.ok((await command(owner, edited, 'confirm', { published: new Date().toISOString() })).error)
    const evidence = { published: new Date().toISOString(), public_link: 'https://www.linkedin.com/feed/update/synthetic',
      provider_ref: 'urn:li:share:123' }
    assert.equal(expectData(await command(owner, edited, 'confirm', evidence)), publication)
    assert.equal(expectData(await command(owner, edited, 'confirm', evidence)), publication)
    assert.ok((await command(owner, edited, 'cancel')).error)
    assert.deepEqual(expectData(await outsider.from('publications').select('id').eq('id', publication)), [])
    const variants = expectData(await owner.from('publication_variants').select('caption,content_revision,version')
      .eq('account_id', linked.id).order('version'))
    assert.deepEqual(variants, [
      { caption: 'Original caption', content_revision: 1, version: 1 },
      { caption: 'Updated caption', content_revision: 1, version: 2 },
    ])
    const result = expectData(await owner.from('publications').select('status,variant_id,external_id').eq('id', publication).single())
    assert.deepEqual(result, { status: 'manually_confirmed', variant_id: edited, external_id: 'urn:li:share:123' })
    const source = await env.sql`select event_type from han_jobs.outbox where entity_id = ${publication} order by occurred_at`
    assert.deepEqual(source.map(row => row.event_type), ['publication.schedule', 'publication.confirm'])

    const vault = localCredentialVault('fixture', { fixture: randomBytes(32).toString('base64') })
    async function linkedAccount(provider, reference) {
      const connectionId = randomUUID()
      await env.sql`insert into public.integration_connections(id,organization_id,client_id,provider,label,status,created_by)
        values(${connectionId},${org},${client},${provider},'Synthetic authorized fixture','authorized',${fixture.owner.id})`
      const key = vault.seal({ connectionId, organizationId: org, clientId: client, provider },
        JSON.stringify({ accessToken: 'synthetic-credential' }))
      await env.sql`insert into han_jobs.credentials(connection_id,organization_id,client_id,key_version,nonce,ciphertext,tag)
        values(${connectionId},${org},${client},${key.keyVersion},${key.nonce},${key.ciphertext},${key.tag})`
      const [account] = await env.sql`insert into public.social_accounts(organization_id,client_id,platform,name,connection_id,external_id,created_by)
        values(${org},${client},${provider},'Synthetic linked account',${connectionId},${reference},${fixture.owner.id}) returning id`
      return account
    }
    const confirmedAccount = await linkedAccount('linkedin', 'urn:li:organization:42')
    const uncertainAccount = await linkedAccount('facebook', '123456')
    const confirmedVariant = await makeVariant(confirmedAccount, null, 'Automatic fixture caption')
    const uncertainVariant = await makeVariant(uncertainAccount, null, 'Ambiguous fixture caption')
    const queue = async variant => {
      expectData(await command(owner, variant, 'approve'))
      const args = { org, client, variant, action: 'schedule', scheduled }
      const id = expectData(await owner.rpc('automatic_publication', args))
      assert.equal(expectData(await owner.rpc('automatic_publication', args)), id)
      return id
    }
    const confirmedPublication = await queue(confirmedVariant)
    const uncertainPublication = await queue(uncertainVariant)
    let observationDate = (await env.sql`select (clock_timestamp() at time zone 'Asia/Kolkata')::date::text as date`)[0].date
    assert.ok((await owner.rpc('record_manual_publication_analytics',{org,client,snapshot:randomUUID(),idempotency:randomUUID(),
      period_from:observationDate,period_to:observationDate,metric:'impressions',amount:20,paid:'organic',publication:uncertainPublication})).error)
    const queuedHistory = expectData(await owner.rpc('publication_delivery_history', { org, client }))
    const queuedJob = queuedHistory.find(row => row.publication_id === confirmedPublication)
    assert.deepEqual(Object.keys(queuedJob).sort(),['account_name','attempt_count','attempt_finished_at','attempt_number','attempt_outcome',
      'attempt_started_at','job_status','max_attempts','next_attempt_at','platform','publication_id','publication_status','result_code','scheduled_at'].sort())
    assert.equal(queuedJob.job_status, 'queued')
    assert.equal(queuedJob.attempt_count, 0)
    assert.equal(queuedJob.attempt_number, null)
    assert.ok((await outsider.rpc('publication_delivery_history', { org, client })).error)
    assert.ok((await command(owner, confirmedVariant, 'schedule', { scheduled })).error)
    worker = provisionPhase2Worker()
    const calls = []
    const publisher = socialPublishing(async input => {
      const address = new URL(String(input))
      calls.push(address.host)
      if(address.host==='api.linkedin.com'&&calls.filter(host=>host==='api.linkedin.com').length===1)
        return new Response(null,{status:429,headers:{'retry-after':'30'}})
      return address.host === 'api.linkedin.com' ? new Response(null, {
        status: 201, headers: { 'x-restli-id': 'urn:li:share:123456789' },
      }) : new Response(null, { status: 503 })
    })
    await env.sql`update han_jobs.jobs set due_at=case when idempotency_key=${confirmedPublication} then clock_timestamp()-interval '2 seconds'
      else clock_timestamp()+interval '10 minutes' end where idempotency_key in (${confirmedPublication},${uncertainPublication})`
    assert.equal(await runNextJob(worker.sql, new ProviderRegistry(), () => {}, { vault, publisher }), true)
    const retryHistory=expectData(await owner.rpc('publication_delivery_history',{org,client}))
      .find(row=>row.publication_id===confirmedPublication&&row.attempt_number!==null)
    assert.equal(retryHistory.job_status,'retry')
    assert.equal(retryHistory.attempt_count,1)
    assert.equal(retryHistory.attempt_outcome,'retry')
    assert.equal(retryHistory.result_code,'rate_limited')
    assert.ok(retryHistory.next_attempt_at)
    await env.sql`update han_jobs.jobs set due_at=clock_timestamp()-interval '2 seconds' where idempotency_key=${uncertainPublication}`
    assert.equal(await runNextJob(worker.sql, new ProviderRegistry(), () => {}, { vault, publisher }), true)
    await env.sql`update han_jobs.jobs set due_at=clock_timestamp()-interval '2 seconds' where idempotency_key=${confirmedPublication}`
    assert.equal(await runNextJob(worker.sql, new ProviderRegistry(), () => {}, { vault, publisher }), true)
    assert.deepEqual(calls.sort(), ['api.linkedin.com', 'api.linkedin.com', 'graph.facebook.com'])
    const [after, uncertain] = await Promise.all([confirmedPublication, uncertainPublication].map(id =>
      owner.from('publications').select('status,external_id').eq('id', id).single().then(expectData)))
    assert.deepEqual(after, { status: 'provider_confirmed', external_id: 'urn:li:share:123456789' })
    assert.deepEqual(uncertain, { status: 'reconcile_required', external_id: null })
    const deliveryHistory = expectData(await owner.rpc('publication_delivery_history', { org, client }))
    const confirmedAttempts = deliveryHistory.filter(row => row.publication_id === confirmedPublication && row.attempt_number !== null)
    assert.equal(confirmedAttempts.length, 2)
    assert.deepEqual(confirmedAttempts.map(row=>[row.attempt_number,row.attempt_outcome,row.result_code]),[
      [2,'succeeded','provider_confirmed'],[1,'retry','rate_limited'],
    ])
    assert.equal(confirmedAttempts[0].job_status, 'succeeded')
    const uncertainAttempt = deliveryHistory.find(row => row.publication_id === uncertainPublication && row.attempt_number !== null)
    assert.equal(uncertainAttempt.job_status, 'blocked')
    assert.equal(uncertainAttempt.publication_status, 'reconcile_required')
    assert.equal(uncertainAttempt.result_code, 'publication_uncertain')
    observationDate = (await env.sql`select (published_at at time zone 'Asia/Kolkata')::date::text as date
      from public.publications where id=${confirmedPublication}`)[0].date
    const analyticsKey=randomUUID(),analyticsSnapshot=randomUUID(),publicationMeasurement={org,client,snapshot:analyticsSnapshot,idempotency:analyticsKey,
      period_from:observationDate,period_to:observationDate,metric:'impressions',amount:28,currency:null,paid:'organic',publication:confirmedPublication}
    assert.equal(expectData(await owner.rpc('record_manual_publication_analytics',publicationMeasurement)),analyticsSnapshot)
    assert.equal(expectData(await owner.rpc('record_manual_publication_analytics',publicationMeasurement)),analyticsSnapshot)
    const publicationMetrics=expectData(await owner.rpc('analytics_aggregate',{org,client,period_from:observationDate,period_to:observationDate,
      dimension:'publication',dimension_id:confirmedPublication}))
    assert.equal(publicationMetrics.length,1)
    assert.equal(publicationMetrics[0].total,28)
    assert.deepEqual(publicationMetrics[0].source_labels,['Manual publication measurement'])
    assert.ok((await outsider.rpc('record_manual_publication_analytics',{...publicationMeasurement,snapshot:randomUUID(),idempotency:randomUUID()})).error)
    assert.equal(await runNextJob(worker.sql, new ProviderRegistry(), () => {}, { vault, publisher }), false)
  } finally {
    await Promise.all([env.sql.end({ timeout: 5 }), worker?.close()])
  }
})
