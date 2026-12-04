import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { expectData, localEnvironment, provisionFixture, samplePng } from '../../scripts/local-fixtures.mjs'

test('local Auth, tenant scopes, revisions, Storage and audit work together', async () => {
  const env = localEnvironment()
  try {
    const fixture = await provisionFixture(env)
    const { org, otherOrg } = fixture
    const signin = async actor => {
      const session = env.browser()
      expectData(await session.auth.signInWithPassword({ email: actor.email, password: actor.password }))
      return session
    }
    const anonymous = env.browser()
    assert.ok((await anonymous.auth.signUp({ email: randomUUID() + '@example.test', password: 'synthetic-only-Password1!' })).error)
    assert.ok((await anonymous.from('clients').select('id')).error)
    assert.ok((await anonymous.auth.signInWithPassword({ email: fixture.owner.email, password: 'incorrect-local-password' })).error)
    const [owner, scoped, outsider, revoked, peer] = await Promise.all([fixture.owner, fixture.scoped, fixture.outsider, fixture.revoked, fixture.peer].map(signin))
    assert.equal(expectData(await revoked.from('admin_memberships').select('*')).length, 0)
    assert.equal(expectData(await owner.from('admin_memberships').select('*')).find(row => row.organization_id === org).role, 'owner')

    const makeClient = (name, organization_id, actor) => actor.from('clients')
      .insert({ name, organization_id, timezone: 'Asia/Kolkata' }).select('*').single().then(expectData)
    const a = await makeClient('Client A', org, owner)
    const b = await makeClient('Client B', org, owner)
    const c = await makeClient('Other org', otherOrg, outsider)
    await env.sql`insert into public.admin_client_access values (${org},${a.id},${fixture.scoped.id}),(${org},${a.id},${fixture.revoked.id}),(${org},${b.id},${fixture.peer.id})`
    assert.deepEqual(expectData(await scoped.from('clients').select('id')), [{ id: a.id }])
    assert.equal(expectData(await revoked.from('clients').select('id')).length, 0)
    assert.ok((await scoped.from('clients').update({ name: 'Unauthorized' }).eq('id', a.id).select('id').single()).error)
    assert.ok((await owner.from('clients').insert({ name: 'Bad timezone', organization_id: org, timezone: 'Not/AZone' })).error)
    assert.ok((await scoped.from('clients').delete().eq('id', a.id)).error)
    assert.equal(expectData(await owner.from('clients').select('id').eq('id', c.id)).length, 0)

    await env.sql.begin(async tx => {
      await tx`set local role authenticated`
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: fixture.scoped.id, role: 'authenticated', aal: 'aal1' })}, true)`
      const rows = await tx`select id from public.clients where id in (${a.id}, ${b.id}, ${c.id})`
      assert.deepEqual(rows.map(row => row.id), [a.id])
    })

    const scope = { organization_id: org, client_id: a.id }
    const hiddenCampaign = expectData(await owner.from('campaigns').insert({ organization_id: org, client_id: b.id, name: 'Hidden campaign' }).select().single())
    const campaign = expectData(await scoped.from('campaigns').insert({ ...scope, name: 'Synthetic campaign' }).select().single())
    const schedule = '2026-11-30T18:45:00Z'
    const taskOwner = expectData(await owner.from('team_members').insert({ organization_id: org, name: 'Synthetic designer' }).select().single())
    const otherTeam = expectData(await outsider.from('team_members').insert({ organization_id: otherOrg, name: 'Other organization designer' }).select().single())
    assert.ok((await scoped.from('content_items').insert({ ...scope, campaign_id: hiddenCampaign.id, title: 'Invalid scope', scheduled_at: schedule })).error)
    const item = expectData(await scoped.from('content_items').insert({
      ...scope, campaign_id: campaign.id, title: 'First revision', brief: 'Synthetic', scheduled_at: schedule,
    }).select('*').single())
    const taskFields = { ...scope, content_id: item.id, title: 'Design first draft' }
    assert.ok((await scoped.from('tasks').insert({ ...taskFields, assignee_id: otherTeam.id })).error)
    expectData(await scoped.from('tasks').insert({ ...taskFields, assignee_id: taskOwner.id }).select().single())
    assert.equal(expectData(await scoped.from('tasks').select('*').eq('content_id', item.id)).length, 1)

    const runTransition = (actor, revision, from, to, note = '') => actor.rpc('transition_content', {
      item: item.id, expected_revision: revision, expected_status: from, next_status: to, review_note: note,
    })
    assert.ok((await runTransition(scoped, 1, 'draft', 'approved')).error)
    assert.ok((await runTransition(outsider, 1, 'draft', 'planned')).error)
    assert.ok((await scoped.from('content_items').update({ status: 'approved' }).eq('id', item.id)).error)
    assert.ok((await scoped.from('approvals').insert({ ...scope, content_id: item.id, revision: 1, decision: 'approved', reviewer_id: fixture.scoped.id })).error)

    const bucket = 'han-content-private'
    const digest = createHash('sha256').update(samplePng).digest('hex')
    const reserve = { item: item.id, expected_revision: 1, asset_name: 'synthetic.png', media_type: 'image/png', asset_bytes: samplePng.length, digest }
    assert.ok((await scoped.rpc('reserve_asset', { ...reserve, asset_bytes: 20971521 })).error)
    assert.ok((await scoped.rpc('reserve_asset', { ...reserve, media_type: 'image/svg+xml' })).error)
    const rawAsset = expectData(await scoped.rpc('reserve_asset', reserve))
    const asset = Array.isArray(rawAsset) ? rawAsset[0] : rawAsset
    assert.ok((await outsider.storage.from(bucket).upload(asset.object_key, samplePng, { contentType: 'image/png' })).error)
    assert.ok((await peer.storage.from(bucket).upload(asset.object_key, samplePng, { contentType: 'image/png' })).error)
    assert.ok((await scoped.storage.from(bucket).createSignedUrl(asset.object_key, 60)).error)
    expectData(await scoped.storage.from(bucket).upload(asset.object_key, samplePng, { contentType: 'image/png' }))
    expectData(await scoped.rpc('finish_asset', { asset: asset.id }))
    assert.equal(expectData(await outsider.from('asset_versions').select('*').eq('id', asset.id)).length, 0)
    assert.ok((await outsider.storage.from(bucket).createSignedUrl(asset.object_key, 60)).error)
    assert.equal(expectData(await peer.from('asset_versions').select('*').eq('id', asset.id)).length, 0)
    assert.ok((await peer.storage.from(bucket).createSignedUrl(asset.object_key, 60)).error)
    assert.ok((await revoked.storage.from(bucket).download(asset.object_key)).error)
    const downloaded = expectData(await scoped.storage.from(bucket).download(asset.object_key))
    assert.equal(createHash('sha256').update(Buffer.from(await downloaded.arrayBuffer())).digest('hex'), digest)

    const progress = async revision => {
      expectData(await runTransition(scoped, revision, 'draft', 'planned'))
      expectData(await runTransition(scoped, revision, 'planned', 'in_production'))
      expectData(await runTransition(scoped, revision, 'in_production', 'internal_review'))
    }
    await progress(1)
    assert.ok((await runTransition(owner, 1, 'internal_review', 'revision_required')).error)
    expectData(await runTransition(owner, 1, 'internal_review', 'revision_required', 'Tighten the headline'))
    const revise = async title => expectData(await scoped.from('content_items').update({ title }).eq('id', item.id).select().single())
    assert.equal((await revise('Second revision')).revision, 2)
    await progress(2)
    assert.ok((await runTransition(owner, 1, 'internal_review', 'approved')).error)
    expectData(await runTransition(owner, 2, 'internal_review', 'approved', 'Approved for the calendar'))
    const calendar = async () => expectData(await scoped.from('content_items').select('id').eq('status','approved')
      .gte('scheduled_at','2026-11-30T18:30:00Z').lt('scheduled_at','2026-12-31T18:30:00Z'))
    assert.deepEqual(await calendar(), [{ id: item.id }])
    const replacement = await revise('Third revision')
    assert.equal(replacement.revision, 3)
    assert.equal(replacement.status, 'draft')
    assert.deepEqual(await calendar(), [])
    const history = expectData(await scoped.from('approvals').select('revision,decision').eq('content_id', item.id).order('revision'))
    assert.deepEqual(history, [{ revision: 1, decision: 'revision_required' }, { revision: 2, decision: 'approved' }])
    const events = expectData(await scoped.from('activity_logs').select('event,actor_id,revision').eq('entity_id', item.id))
    assert.ok(events.some(row => row.event === 'content.approved' && row.actor_id === fixture.owner.id && row.revision === 2))
    assert.ok(events.some(row => row.event === 'content.revised' && row.actor_id === fixture.scoped.id && row.revision === 3))
    assert.ok((await scoped.from('activity_logs').delete().eq('entity_id', item.id)).error)
  } finally {
    await env.sql.end()
  }
})
