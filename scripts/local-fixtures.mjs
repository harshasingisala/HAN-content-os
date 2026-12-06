import { randomBytes, randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import postgres from 'postgres'

function loopback(value, protocols, port) {
  const url = new URL(value)
  if (!protocols.includes(url.protocol) || url.hostname !== '127.0.0.1' || url.port !== String(port)) {
    throw new Error('Expected the assigned loopback-only development endpoint.')
  }
  return url.href
}

export function localEnvironment() {
  const profiles = { phase1: [55321, 55322], mega_phase2: [55341, 55342], mega_phase2_clean: [55351, 55352],
    mega_phase2_audit: [55441, 55442], phase25_upgrade: [55461, 55462] }
  const ports = profiles[process.env.HAN_TEST_STACK ?? 'phase1']
  if (!ports) throw new Error('Unknown local test profile.')
  const api = loopback(process.env.HAN_TEST_API_URL, ['http:'], ports[0]).replace(/\/$/, '')
  const db = loopback(process.env.HAN_TEST_DB_URL, ['postgres:', 'postgresql:'], ports[1])
  const publicKey = process.env.HAN_TEST_PUBLIC_KEY
  const serviceKey = process.env.HAN_TEST_SERVICE_KEY
  if (!publicKey || !serviceKey || publicKey === serviceKey) throw new Error('Set separate local publishable and service credentials.')
  const auth = { autoRefreshToken: false, persistSession: false }
  return {
    sql: postgres(db, { max: 1, connect_timeout: 10, idle_timeout: 2 }),
    admin: createClient(api, serviceKey, { auth }),
    browser: () => createClient(api, publicKey, { auth }),
  }
}

export function expectData(result) {
  if (result.error) throw result.error
  return result.data
}

export async function provisionUser(admin, label) {
  const email = label + '-' + randomUUID() + '@example.test'
  const password = randomBytes(25).toString('base64url')
  const { user } = expectData(await admin.auth.admin.createUser({ email, password, email_confirm: true }))
  return { id: user.id, email, password }
}

export async function provisionFixture({ admin, sql }) {
  const owner = await provisionUser(admin, 'owner')
  const scoped = await provisionUser(admin, 'scoped')
  const outsider = await provisionUser(admin, 'outsider')
  const peer = await provisionUser(admin, 'peer')
  const revoked = await provisionUser(admin, 'revoked')
  const org = randomUUID(), otherOrg = randomUUID()
  await sql.begin(async tx => {
    await tx`insert into public.organizations (id,name) values (${org}, 'HAN Synthetic'), (${otherOrg}, 'Other Synthetic')`
    await tx`insert into public.admin_memberships (organization_id,user_id,role,active)
      values (${org},${owner.id},'owner',true),(${org},${scoped.id},'admin',true),
        (${otherOrg},${outsider.id},'owner',true),(${org},${revoked.id},'admin',false),(${org},${peer.id},'admin',true)`
  })
  return { org, otherOrg, owner, scoped, outsider, revoked, peer }
}

export const samplePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9YN0SUkAAAAASUVORK5CYII=', 'base64')
