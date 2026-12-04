import postgres from 'postgres'
import { setTimeout as delay } from 'node:timers/promises'
import { ProviderRegistry } from './providers.ts'
import { runNextJob } from './worker.ts'
import { localCredentialVault } from './credential-vault.ts'
import { socialPublishing } from './social-publishing.ts'
import { analyticsCollectors } from './analytics.ts'
import type { WebhookRuntime } from './worker.ts'

const url = new URL(process.env.HAN_WORKER_DATABASE_URL ?? '')
if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
    url.port !== '55342' || url.search || url.hash || !url.username || !url.password) {
  throw new Error('Supply a restricted local worker database URL for the isolated Phase 2 stack')
}
const sql = postgres(url.href, { max: 1, connect_timeout: 5, idle_timeout: 5, max_lifetime: 60 })
const registry = new ProviderRegistry()
const version = process.env.HAN_CREDENTIAL_KEY_VERSION
const keys = process.env.HAN_CREDENTIAL_KEYS
if (Boolean(version) !== Boolean(keys)) throw new Error('Supply both the active credential version and local keyring')
const social = version && keys ? { vault: localCredentialVault(version, JSON.parse(keys)),
  publisher: socialPublishing(), analytics: analyticsCollectors() } : undefined
const webhookKey=process.env.HAN_WEBHOOK_SIGNING_KEY
const webhookHosts=(process.env.HAN_WEBHOOK_ALLOWED_HOSTS??'').split(',').map(host=>host.trim().toLowerCase()).filter(Boolean)
let webhooks:WebhookRuntime|undefined
if(webhookKey||webhookHosts.length){
  const key=Buffer.from(webhookKey??'','base64')
  if(!webhookKey||key.length!==32||key.toString('base64')!==webhookKey||!webhookHosts.length||webhookHosts.some(host=>!/^([a-z0-9-]+\.)*[a-z0-9-]+$/.test(host)))
    throw new Error('Configure a base64 32-byte webhook signing key and exact allowed hostnames together')
  webhooks={secret:key,allowedHosts:webhookHosts}
}
const log = (entry: object) => process.stdout.write(JSON.stringify(entry) + '\n')
const stopping = new AbortController()
process.once('SIGINT', () => stopping.abort())
process.once('SIGTERM', () => stopping.abort())
try {
  const [role] = await sql`select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication,
    pg_has_role(session_user, 'han_worker', 'MEMBER') as worker_member
    from pg_roles where rolname = session_user`
  if (!role?.worker_member || role.rolsuper || role.rolbypassrls || role.rolcreaterole || role.rolcreatedb || role.rolreplication) {
    throw new Error('Worker requires an unprivileged login with han_worker membership')
  }
  while (!stopping.signal.aborted) {
    let processed = false
    try {
      processed = await runNextJob(sql, registry, log, social,webhooks)
    } catch {
      log({ outcome: 'worker_database_error' })
    }
    if (!processed) await delay(1500, undefined, { signal: stopping.signal }).catch(() => {})
  }
} finally {
  await sql.end({ timeout: 5 })
}
