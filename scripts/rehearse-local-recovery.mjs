import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'
import postgres from 'postgres'
import { expectData, localEnvironment, provisionFixture, samplePng } from './local-fixtures.mjs'

const source = localEnvironment()
const targetUrl = new URL(process.env.HAN_RESTORE_DB_URL)
assert.match(targetUrl.protocol, /^postgres(ql)?:$/)
assert.equal(targetUrl.hostname, '127.0.0.1')
assert.equal(targetUrl.port, '55332')
assert.ok(process.env.HAN_RESTORE_SERVICE_KEY && process.env.HAN_RESTORE_PUBLIC_KEY)
const target = postgres(targetUrl.href, { max: 1, connect_timeout: 10 })
const targetAPI = 'http://127.0.0.1:55331'
const auth = { autoRefreshToken: false, persistSession: false }
const targetAdmin = createClient(targetAPI, process.env.HAN_RESTORE_SERVICE_KEY, { auth })
const targetUser = createClient(targetAPI, process.env.HAN_RESTORE_PUBLIC_KEY, { auth })
const bucket = 'han-content-private'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function docker(args, input) {
  const result = spawnSync('wsl.exe', ['-d', 'Ubuntu', '-e', 'docker', ...args], { input, maxBuffer: 48 * 1024 * 1024, timeout: 120000 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Local Docker backup or restore failed: ' + result.stderr.toString())
  return result.stdout
}

const started = Date.now()
try {
  const [empty] = await target`select (select count(*) from public.organizations)::int as organizations, (select count(*) from auth.users)::int as users`
  assert.deepEqual(empty, { organizations: 0, users: 0 })
  const fixture = await provisionFixture(source)
  const operator = source.browser()
  const owner = fixture.owner
  expectData(await operator.auth.signInWithPassword({ email: owner.email, password: owner.password }))
  const client = expectData(await operator.from('clients').insert({ organization_id: fixture.org, name: 'Recovery client', timezone: 'UTC' }).select().single())
  const scope = { organization_id: fixture.org, client_id: client.id }
  const campaign = expectData(await operator.from('campaigns').insert({ ...scope, name: 'Recovery campaign' }).select().single())
  const item = expectData(await operator.from('content_items').insert({ ...scope, campaign_id: campaign.id, title: 'Recovery item',
    brief: 'Synthetic recovery fixture', scheduled_at: '2026-12-04T05:00:00Z' }).select().single())
  const hash = sha256(samplePng)
  const result = expectData(await operator.rpc('reserve_asset', { item: item.id, expected_revision: 1, asset_name: 'recovery.png',
    media_type: 'image/png', asset_bytes: samplePng.length, digest: hash }))
  const asset = Array.isArray(result) ? result[0] : result
  expectData(await operator.storage.from(bucket).upload(asset.object_key, samplePng, { contentType: 'image/png' }))
  expectData(await operator.rpc('finish_asset', { asset: asset.id }))

  const dir = '.recovery/backup-' + randomUUID()
  await mkdir(dir, { recursive: true })
  const content = expectData(await operator.storage.from(bucket).download(asset.object_key))
  const bytes = Buffer.from(await content.arrayBuffer())
  assert.equal(sha256(bytes), hash)
  await writeFile(dir + '/recovery.png', bytes, { flag: 'wx' })
  await writeFile(dir + '/manifest.json', JSON.stringify({ key: asset.object_key, checksum: hash, asset: asset.id, content: item.id }, null, 2), { flag: 'wx' })
  const dump = docker(['exec', 'supabase_db_han_content_phase1', 'pg_dump', '-U', 'postgres', '-d', 'postgres',
    '-Fc', '--data-only', '-t', 'auth.users', '-t', 'auth.identities', '-t', 'public.*'])
  assert.ok(dump.length > 1000)
  await writeFile(dir + '/database.dump', dump, { flag: 'wx' })

  docker(['exec', '-i', 'supabase_db_han_content_restore', 'pg_restore', '-U', 'supabase_admin', '-d', 'postgres', '--data-only',
    '--disable-triggers', '--single-transaction', '--exit-on-error'], await readFile(dir + '/database.dump'))
  expectData(await targetAdmin.storage.from(bucket).upload(asset.object_key, await readFile(dir + '/recovery.png'), { contentType: 'image/png' }))

  expectData(await targetUser.auth.signInWithPassword({ email: owner.email, password: owner.password }))
  const restored = expectData(await targetUser.from('content_items').select('id,title,revision').eq('id', item.id).single())
  assert.deepEqual(restored, { id: item.id, title: item.title, revision: 1 })
  const metadata = expectData(await targetUser.from('asset_versions').select('sha256,object_key,ready_at').eq('id', asset.id).single())
  assert.equal(metadata.sha256, hash)
  assert.equal(metadata.object_key, asset.object_key)
  assert.ok(metadata.ready_at)
  const restoredBytes = expectData(await targetUser.storage.from(bucket).download(metadata.object_key))
  assert.equal(sha256(Buffer.from(await restoredBytes.arrayBuffer())), hash)
  const audit = expectData(await targetUser.from('activity_logs').select('event').eq('entity_id', asset.id).single())
  assert.equal(audit.event, 'asset.attached')
  console.log('PASS: restored sign-in, content, asset metadata, audit event and private asset bytes with matching SHA-256.')
  console.log('Elapsed seconds including fixture and backup:', Math.round((Date.now() - started) / 1000))
} finally {
  await Promise.all([source.sql.end(), target.end()])
}
