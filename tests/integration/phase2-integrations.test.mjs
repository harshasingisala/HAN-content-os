import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { integrationApi } from '../../server/api.ts'
import { ProviderRegistry } from '../../server/providers.ts'
import { runNextJob } from '../../server/worker.ts'
import { expectData, localEnvironment, provisionFixture } from '../../scripts/local-fixtures.mjs'
import { provisionPhase2Worker } from '../../scripts/phase2-worker-login.mjs'

test('integration API enforces scoped live identity and worker outcomes are durable', async () => {
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK), 'Use the isolated Phase 2 stack')
  const env = localEnvironment()
  const server = integrationApi(process.env.HAN_TEST_API_URL, process.env.HAN_TEST_PUBLIC_KEY)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let worker
  try {
    const health = await fetch(`http://127.0.0.1:${server.address().port}/api/health`)
    assert.equal(health.status, 200)
    assert.equal(health.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await health.json(), { status: 'ok' })

    const fixture = await provisionFixture(env)
    const login = async actor => {
      const db = env.browser()
      const { session } = expectData(await db.auth.signInWithPassword({ email: actor.email, password: actor.password }))
      return { db, token: session.access_token }
    }
    const owner = await login(fixture.owner)
    const scoped = await login(fixture.scoped)
    const revoked = await login(fixture.revoked)
    const outsider = await login(fixture.outsider)
    const makeClient = name => owner.db.from('clients').insert({ name, organization_id: fixture.org, timezone: 'UTC' })
      .select('id').single().then(expectData)
    const client = await makeClient('Integrated synthetic client')
    const hidden = await makeClient('Hidden synthetic client')
    await env.sql`insert into public.admin_client_access values (${fixture.org},${client.id},${fixture.scoped.id})`
    const scope = { organizationId: fixture.org, clientId: client.id }
    const query = '?' + new URLSearchParams(scope)
    const connectionId = randomUUID()
    const create = { ...scope, connectionId, provider: 'drive', label: 'Synthetic connection' }
    const origin = 'http://127.0.0.1:' + server.address().port + '/api/integrations'
    const request = (actor, path = '', method = 'GET', body) => fetch(origin + path, {
      method,
      headers: { ...(actor ? { authorization: 'Bearer ' + actor.token } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })

    assert.equal((await request(null, query)).status, 401)
    assert.equal((await request({ token: 'invalid-token' }, query)).status, 401)
    assert.equal((await request(revoked, query)).status, 403)
    assert.equal((await request(outsider, query)).status, 403)
    assert.equal((await request(scoped, '?' + new URLSearchParams({ ...scope, clientId: hidden.id }))).status, 403)
    assert.equal((await request(scoped, '', 'POST', create)).status, 201)
    assert.equal((await request(scoped, '', 'POST', create)).status, 201)
    const listing = await (await request(scoped, query)).json()
    assert.equal(listing.connections.length, 1)
    assert.equal(listing.connections[0].status, 'awaiting_authorization')
    assert.equal(listing.connections[0].health, 'unverified')
    assert.ok((await scoped.db.from('integration_connections').update({ status: 'authorized' }).eq('id', connectionId)).error)
    assert.ok((await scoped.db.schema('han_jobs').from('credentials').select('*')).error)

    const check = { ...scope, requestId: randomUUID() }
    const jobPath = '/' + connectionId + '/checks'
    const first = await request(scoped, jobPath, 'POST', check)
    assert.equal(first.status, 202)
    const { id: jobId } = await first.json()
    assert.equal((await (await request(scoped, jobPath, 'POST', check)).json()).id, jobId)
    worker = provisionPhase2Worker()
    const events = []
    for (let count = 0; count < 5 && !events.some(entry => entry.jobId === jobId); count++) {
      assert.equal(await runNextJob(worker.sql, new ProviderRegistry(), entry => events.push(entry)), true)
    }
    assert.deepEqual(events.find(entry => entry.jobId === jobId), { jobId, correlationId: check.requestId, outcome: 'blocked' })
    const [attempt] = await env.sql`select outcome,result_code from han_jobs.attempts where job_id = ${jobId}`
    assert.deepEqual(attempt, { outcome: 'blocked', result_code: 'awaiting_authorization' })
    const [{ allowed }] = await env.sql`select has_table_privilege('han_worker','han_jobs.credentials','select') as allowed`
    assert.equal(allowed, false)

    const future = await (await request(scoped, jobPath, 'POST', { ...scope, requestId: randomUUID() })).json()
    const [claim] = await env.sql`select * from han_jobs.claim()`
    assert.equal(claim.job_id, future.id)
    await env.sql`update han_jobs.jobs set lease_until = clock_timestamp() - interval '1 second' where id = ${future.id}`
    const [reclaimed] = await env.sql`select * from han_jobs.claim()`
    assert.notEqual(reclaimed.fence, claim.fence)
    const [{ accepted }] = await env.sql`select han_jobs.finish(${future.id},${claim.fence},'succeeded','provider_verified',0) as accepted`
    assert.equal(accepted, false)
    assert.equal((await request(owner, '/' + connectionId + query, 'DELETE')).status, 200)
    const [finished] = await env.sql`select han_jobs.finish(${future.id},${reclaimed.fence},'blocked','disconnected',0) as accepted`
    assert.equal(finished.accepted, true)
    const states = await env.sql`select event_type from han_jobs.outbox where client_id = ${client.id}`
    assert.equal(states.filter(row => row.event_type === 'integration.create').length, 1)
    assert.equal(states.filter(row => row.event_type === 'integration.disconnect').length, 1)
  } finally {
    server.close()
    await Promise.all([env.sql.end({ timeout: 5 }), worker?.close()])
  }
})
