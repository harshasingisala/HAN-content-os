import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'
import { provisionPhase2Worker } from '../../scripts/phase2-worker-login.mjs'
import { localCredentialVault } from '../../server/credential-vault.ts'
import { analyticsCollectors } from '../../server/analytics.ts'
import { ProviderRegistry } from '../../server/providers.ts'
import { runNextJob } from '../../server/worker.ts'

test('manual analytics remains immutable, tenant-scoped, source-labelled and distinct from missing data', async () => {
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env = localEnvironment()
  try {
    const fixture = await provisionFixture(env)
    async function signIn(actor) {
      const db = env.browser()
      expectData(await db.auth.signInWithPassword({ email: actor.email, password: actor.password }))
      return db
    }
    const [owner, outsider] = await Promise.all([signIn(fixture.owner), signIn(fixture.outsider)])
    const client = expectData(await owner.from('clients').insert({ organization_id: fixture.org, name: 'Analytics fixture',
      timezone: 'Asia/Kolkata' }).select('id').single()).id
    const campaign = expectData(await owner.from('campaigns').insert({ organization_id: fixture.org, client_id: client, name: 'Measured' })
      .select('id').single()).id
    const scope = { org: fixture.org, client }
    const today = new Date().toISOString().slice(0, 10)
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
    const add = (idempotency, amount, dimension = 'client', dimension_id = null, metric = 'impressions', currency = null) =>
      owner.rpc('record_manual_analytics_snapshot', { ...scope, snapshot: randomUUID(), idempotency, period_from: yesterday,
        period_to: today, metric, amount, currency, paid: 'organic', dimension, dimension_id })
    const key = randomUUID()
    const first = expectData(await add(key, 45))
    assert.equal(expectData(await owner.rpc('record_manual_analytics_snapshot', { ...scope, snapshot: first, idempotency: key,
      period_from: yesterday, period_to: today, metric: 'impressions', amount: 45, currency: null, paid: 'organic',
      dimension: 'client', dimension_id: null })), first)
    assert.ok((await owner.rpc('record_manual_analytics_snapshot', { ...scope, snapshot: first, idempotency: key,
      period_from: yesterday, period_to: today, metric: 'impressions', amount: 46, currency: null, paid: 'organic',
      dimension: 'client', dimension_id: null })).error)
    expectData(await add(randomUUID(), 11, 'campaign', campaign))
    assert.ok((await add(randomUUID(), 1, 'client', null, 'ad_spend')).error)
    assert.ok((await outsider.rpc('record_manual_analytics_snapshot', { org: fixture.org, client, snapshot: randomUUID(),
      idempotency: randomUUID(), period_from: yesterday, period_to: today, metric: 'impressions', amount: 99,
      paid: 'organic', dimension: 'client' })).error)
    const aggregation = expectData(await owner.rpc('analytics_aggregate', { ...scope, period_from: yesterday,
      period_to: today, dimension: 'client', dimension_id: null }))
    assert.equal(aggregation.length, 1)
    assert.deepEqual(aggregation[0], { metric_code: 'impressions', label: 'Impressions', unit: 'count', currency_code: null,
      paid_type: 'organic', total: 56, latest_at: aggregation[0].latest_at, source_count: 2, source_labels: ['Manually entered'] })
    const campaignAggregation = expectData(await owner.rpc('analytics_aggregate', { ...scope, period_from: yesterday,
      period_to: today, dimension: 'campaign', dimension_id: campaign }))
    assert.equal(campaignAggregation[0].total, 11)
    assert.deepEqual(expectData(await outsider.from('analytics_snapshots').select('id').eq('client_id', client)), [])
    const gaps = expectData(await owner.from('analytics_metric_gaps').select('reason').eq('client_id', client).eq('snapshot_id', first))
    assert.equal(gaps.length, 14)
    assert.ok(gaps.every(row => row.reason === 'manual_not_supplied'))
    assert.ok((await env.sql`select id from public.analytics_snapshots where id = ${first}`).length)
  } finally { await env.sql.end({ timeout: 5 }) }
})

test('authorized analytics sync runs as a fenced worker and persists normalized provider data with gaps', async () => {
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env = localEnvironment()
  let worker
  try {
    const fixture = await provisionFixture(env)
    const browser = env.browser()
    expectData(await browser.auth.signInWithPassword({ email: fixture.owner.email, password: fixture.owner.password }))
    const client = expectData(await browser.from('clients').insert({ organization_id: fixture.org, name: 'Analytics provider fixture',
      timezone: 'Asia/Kolkata' }).select('id').single()).id
    const connection = randomUUID()
    await env.sql`insert into public.integration_connections(id,organization_id,client_id,provider,label,status,created_by)
      values(${connection},${fixture.org},${client},'facebook','Synthetic authorized Page','authorized',${fixture.owner.id})`
    const vault = localCredentialVault('test', { test: randomBytes(32).toString('base64') })
    const envelope = vault.seal({ connectionId: connection, organizationId: fixture.org, clientId: client, provider: 'facebook' },
      JSON.stringify({ accessToken: 'synthetic-provider-token' }))
    await env.sql`insert into han_jobs.credentials(connection_id,organization_id,client_id,key_version,nonce,ciphertext,tag)
      values(${connection},${fixture.org},${client},${envelope.keyVersion},${envelope.nonce},${envelope.ciphertext},${envelope.tag})`
    const [{ id: account }] = await env.sql`insert into public.social_accounts(organization_id,client_id,platform,name,connection_id,external_id,created_by)
      values(${fixture.org},${client},'facebook','Synthetic analytics Page',${connection},'12345',${fixture.owner.id}) returning id`
    const now = new Date().toISOString().slice(0,10)
    const range = new Date(Date.now() - 86400000).toISOString().slice(0,10)
    const requestId = randomUUID()
    const job = expectData(await browser.rpc('request_analytics_sync', { org: fixture.org, client, account,
      request_id: requestId, period_from: range, period_to: now }))
    assert.equal(expectData(await browser.rpc('request_analytics_sync', { org: fixture.org, client, account,
      request_id: requestId, period_from: range, period_to: now })), job)
    worker = provisionPhase2Worker()
    const mock = async (input, init) => {
      assert.equal(new URL(String(input)).hostname, 'graph.facebook.com')
      assert.equal(init.headers.get('authorization'), 'Bearer synthetic-provider-token')
      return Response.json({ data: [{ name: 'page_posts_impressions', values: [{ value: 20, end_time: now + 'T00:00:00Z' }] }] })
    }
    assert.equal((await analyticsCollectors(mock).metaPage('synthetic-provider-token','12345',range,now))[0].value,20)
    const events = []
    for (let count = 0; count < 25 && !events.some(event => event.jobId === job); count++) {
      assert.equal(await runNextJob(worker.sql,new ProviderRegistry(),event => events.push(event), { vault, analytics: analyticsCollectors(mock) }),true)
    }
    const finishedEvent = events.find(event => event.jobId === job)
    assert.ok(finishedEvent, 'expected the requested collection job to run')
    const delivery = await env.sql`select a.outcome,a.result_code from han_jobs.attempts a where a.job_id=${job}`
    assert.equal(finishedEvent.outcome, 'succeeded', JSON.stringify({ event: finishedEvent, delivery }))
    const result = expectData(await browser.from('analytics_snapshots').select('source,status,source_label,collection_job_id')
      .eq('collection_job_id',job).single())
    assert.deepEqual(result,{ source:'facebook',status:'partial',source_label:'Meta Page Insights',collection_job_id:job })
    const values = expectData(await browser.from('analytics_observations').select('metric_code,metric_value,paid_type,account_id')
      .eq('snapshot_id',(await env.sql`select id from public.analytics_snapshots where collection_job_id=${job}`)[0].id))
    assert.deepEqual(values,[{ metric_code:'impressions',metric_value:20,paid_type:'total',account_id:account }])
    const rollup = expectData(await browser.rpc('analytics_aggregate',{ org:fixture.org,client,period_from:range,
      period_to:now,dimension:'client',dimension_id:null }))
    assert.equal(rollup.find(row => row.metric_code === 'impressions')?.total,20)
    const missing = expectData(await browser.from('analytics_metric_gaps').select('metric_code,reason').eq('client_id',client))
    assert.ok(missing.length >= 1 && missing.every(row => ['provider_omitted','unsupported'].includes(row.reason)))
    assert.deepEqual((await env.sql`select status,attempt_count from han_jobs.jobs where id=${job}`)
      .map(row => [row.status,row.attempt_count]),[['succeeded',1]])
    assert.ok((await env.sql`select event_type from han_jobs.outbox where entity_id=${job} and event_type='job.succeeded'`).length)
  } finally { await Promise.all([env.sql.end({ timeout: 5 }),worker?.close()]) }
})
