import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { integrationApi } from '../../server/api.ts'
import { localCredentialVault } from '../../server/credential-vault.ts'
import { driveConnection } from '../../server/drive-connection.ts'
import { GoogleDrive } from '../../server/drive.ts'
import { mediaVerifier } from '../../server/media.ts'
import { expectData, localEnvironment, provisionFixture, samplePng } from '../../scripts/local-fixtures.mjs'
import { provisionPhase2Worker } from '../../scripts/phase2-worker-login.mjs'

test('Drive callback rejects replay and persists only encrypted provider credentials', async () => {
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env = localEnvironment()
  const login = provisionPhase2Worker({ role: 'han_drive_service' })
  const vault = localCredentialVault('test', { test: randomBytes(32).toString('base64') })
  let exchanges = 0
  const provider = new GoogleDrive({ clientId: 'synthetic', clientSecret: 'synthetic',
    redirectUri: 'http://127.0.0.1:8787/api/integrations/drive/callback' }, async (url, options) => {
    if (String(url).endsWith('/token')) {
      exchanges++
      assert.equal(options.body.get('grant_type'), 'authorization_code')
      return Response.json({ access_token: 'synthetic-token', refresh_token: 'synthetic-refresh', expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/drive.file', token_type: 'Bearer' })
    }
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer synthetic-token')
    const target = new URL(String(url))
    if (target.searchParams.get('alt') === 'media') return new Response(samplePng)
    if (target.pathname.endsWith('/sample_file')) {
      return Response.json({ id: 'sample_file', name: 'Linked image', mimeType: 'image/png',
        size: String(samplePng.length), version: '3', capabilities: { canDownload: true } })
    }
    return Response.json({ files: [{ id: 'sample_file', name: 'Linked image', mimeType: 'image/png' }] })
  })
  const drive = driveConnection(login.sql, provider, vault)
  const server = integrationApi(process.env.HAN_TEST_API_URL, process.env.HAN_TEST_PUBLIC_KEY, undefined, undefined, drive)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const { owner, revoked, org } = await provisionFixture(env)
    const db = env.browser()
    const { session } = expectData(await db.auth.signInWithPassword({ email: owner.email, password: owner.password }))
    const client = expectData(await db.from('clients').insert({
      organization_id: org, name: 'Drive fixture', timezone: 'UTC',
    }).select('id').single())
    const connectionId = randomUUID()
    expectData(await db.rpc('change_integration', { org, client: client.id, connection: connectionId,
      action: 'create', selected_provider: 'drive', connection_label: 'Drive fixture' }))
    const actor = { organizationId: org, clientId: client.id, connectionId, actor: owner.id, aal: 'aal1' }
    await assert.rejects(drive.begin({ ...actor, actor: revoked.id }), { code: '42501' })
    const { url, browser } = await drive.begin(actor)
    const state = new URL(url).searchParams.get('state')
    assert.equal(await drive.callback(state, randomBytes(32).toString('base64url'), 'fixture-code'), false)
    assert.equal(await drive.callback(state, browser, 'fixture-code'), true)
    assert.equal(await drive.callback(state, browser, 'fixture-code'), false)
    assert.equal(exchanges, 1)
    const fileList = await drive.list(actor, {})
    assert.equal(fileList.files[0].id, 'sample_file')
    await assert.rejects(drive.list({ ...actor, actor: revoked.id }, {}), { code: 'reconnect_required' })
    const [credential] = await env.sql`select key_version,ciphertext from han_jobs.credentials where connection_id = ${connectionId}`
    assert.equal(credential.key_version, 'test')
    assert.equal(credential.ciphertext.includes(Buffer.from('synthetic-token')), false)
    const scope = { organization_id: org, client_id: client.id }
    const campaign = expectData(await db.from('campaigns').insert({ ...scope, name: 'Drive import' }).select('id').single())
    const content = expectData(await db.from('content_items').insert({ ...scope, campaign_id: campaign.id,
      title: 'Drive import', scheduled_at: '2026-12-04T00:00:00Z' }).select('id').single())
    const importImage = () => fetch('http://127.0.0.1:' + server.address().port +
      '/api/integrations/' + connectionId + '/import-drive', { method: 'POST',
      headers: { authorization: 'Bearer ' + session.access_token, 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId: org, clientId: client.id, contentId: content.id, revision: 1, fileId: 'sample_file' }),
    })
    const imported = await importImage()
    assert.equal(imported.status, 201)
    const { id: assetId } = await imported.json()
    assert.equal((await (await importImage()).json()).id, assetId)
    const provenance = expectData(await db.from('drive_asset_sources').select('file_id,file_version').eq('asset_id', assetId))
    assert.deepEqual(provenance, [{ file_id: 'sample_file', file_version: '3' }])
    const manifest = expectData(await db.rpc('asset_manifest', { org, client: client.id }))
    assert.equal(manifest.assets.length, 1)
    assert.equal(manifest.assets[0].id, assetId)
    assert.equal(manifest.assets[0].driveSources[0].version, '3')
    const unauthorized = env.browser()
    expectData(await unauthorized.auth.signInWithPassword({ email: revoked.email, password: revoked.password }))
    assert.ok((await unauthorized.rpc('asset_manifest', { org, client: client.id })).error)
    expectData(await db.rpc('change_integration', { org, client: client.id, connection: connectionId, action: 'disconnect' }))
    assert.equal((await env.sql`select 1 from han_jobs.credentials where connection_id = ${connectionId}`).length, 0)
  } finally {
    server.close()
    await Promise.all([env.sql.end({ timeout: 5 }), login.close()])
  }
})

test('server verifies private stored bytes and quarantines an infected scan outcome', async () => {
  assert.ok(['mega_phase2','mega_phase2_audit','phase25_upgrade'].includes(process.env.HAN_TEST_STACK))
  const env = localEnvironment()
  const login = provisionPhase2Worker({ role: 'han_media_verifier' })
  const verify = mediaVerifier(login.sql, { scan: async () => 'infected' }, process.env.HAN_TEST_API_URL)
  const server = integrationApi(process.env.HAN_TEST_API_URL, process.env.HAN_TEST_PUBLIC_KEY, undefined, verify)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const { owner, outsider, org } = await provisionFixture(env)
    const db = env.browser()
    const { session } = expectData(await db.auth.signInWithPassword({ email: owner.email, password: owner.password }))
    const outsiderDb = env.browser()
    const { session: external } = expectData(await outsiderDb.auth.signInWithPassword({ email: outsider.email, password: outsider.password }))
    const client = expectData(await db.from('clients').insert({
      name: 'Media fixture', organization_id: org, timezone: 'UTC',
    }).select('id').single())
    const scope = { organization_id: org, client_id: client.id }
    const campaign = expectData(await db.from('campaigns').insert({ ...scope, name: 'Media fixture' }).select('id').single())
    const item = expectData(await db.from('content_items').insert({ ...scope, campaign_id: campaign.id,
      title: 'Private media fixture', scheduled_at: '2026-12-04T00:00:00Z' }).select('id').single())
    const sha256 = createHash('sha256').update(samplePng).digest('hex')
    const reserved = expectData(await db.rpc('reserve_asset', { item: item.id, expected_revision: 1, asset_name: 'verify.png',
      media_type: 'image/png', asset_bytes: samplePng.length, digest: sha256 }))
    const asset = Array.isArray(reserved) ? reserved[0] : reserved
    const bucket = db.storage.from('han-content-private')
    expectData(await bucket.upload(asset.object_key, samplePng, { contentType: 'image/png' }))
    expectData(await db.rpc('finish_asset', { asset: asset.id }))
    const verifyFrom = token => fetch('http://127.0.0.1:' + server.address().port + '/api/assets/' + asset.id + '/verify', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId: org, clientId: client.id }),
    })
    assert.equal((await verifyFrom(external.access_token)).status, 403)
    const result = await verifyFrom(session.access_token)
    assert.equal(result.status, 200, await result.text())
    const row = expectData(await db.from('asset_verifications').select('sha256,scan_status').eq('asset_id', asset.id).single())
    assert.deepEqual(row, { sha256, scan_status: 'infected' })
    assert.ok((await bucket.createSignedUrl(asset.object_key, 60)).error)
    const extraBytes = Buffer.concat([samplePng, Buffer.from('pending')])
    const next = expectData(await db.rpc('reserve_asset', { item: item.id, expected_revision: 1, asset_name: 'pending.png',
      media_type: 'image/png', asset_bytes: extraBytes.length, digest: createHash('sha256').update(extraBytes).digest('hex') }))
    const pending = Array.isArray(next) ? next[0] : next
    expectData(await bucket.upload(pending.object_key, extraBytes, { contentType: 'image/png' }))
    assert.ok((await outsiderDb.rpc('abandon_asset', { asset: pending.id })).error)
    assert.ok((await db.rpc('abandon_asset', { asset: asset.id })).error)
    expectData(await db.rpc('abandon_asset', { asset: pending.id }))
    assert.ok((await db.rpc('finish_asset', { asset: pending.id })).error)
    assert.ok((await db.rpc('finish_asset_cleanup', { asset: pending.id })).error)
    expectData(await bucket.remove([pending.object_key]))
    expectData(await db.rpc('finish_asset_cleanup', { asset: pending.id }))
    const cleaned = expectData(await db.from('asset_versions').select('cleaned_at').eq('id', pending.id).single())
    assert.ok(cleaned.cleaned_at)
  } finally {
    server.close()
    await Promise.all([env.sql.end({ timeout: 5 }), login.close()])
  }
})
