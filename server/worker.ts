import { randomInt } from 'node:crypto'
import type { Sql } from 'postgres'
import { z } from 'zod'
import type { CredentialVault } from './credential-vault.ts'
import { providerName, ProviderRegistry, type HealthResult } from './providers.ts'
import { PublishingError, socialPublishing, type PublishedPost } from './social-publishing.ts'

type ClaimedJob = {
  job_id: string
  kind: string
  provider: string
  fence: string
  attempt: number
  correlation_id: string
}
type CheckContext = {
  connection_id: string
  organization_id: string
  client_id: string
  status: string
  actor_allowed: boolean
}

export function retryDelay(attempt: number, providerDelay = 0): number {
  const window = Math.min(1800, 10 * 2 ** Math.max(0, attempt - 1))
  const minimum = Number.isFinite(providerDelay) ? Math.min(86400, Math.max(0, Math.ceil(providerDelay))) : 0
  return Math.max(minimum, randomInt(Math.floor(window / 2), window + 1))
}

type SocialOptions = { vault: CredentialVault; publisher: ReturnType<typeof socialPublishing> }

export async function runNextJob(sql: Sql, registry: ProviderRegistry, log: (entry: object) => void, social?: SocialOptions) {
  const [job] = await sql.begin(async transaction => {
    await transaction.unsafe('set local role han_worker')
    return transaction.unsafe<ClaimedJob[]>('select * from han_jobs.claim()')
  })
  if (!job) return false
  if (job.kind === 'social.publish') {
    const result = await deliverSocial(sql, job, social)
    const delay = result.status === 'retry' ? retryDelay(job.attempt, result.retryAfterSeconds) : 0
    const [{ accepted }] = await sql.begin(async transaction => {
      await transaction.unsafe('set local role han_worker')
      return transaction.unsafe<{ accepted: boolean }[]>('select han_jobs.finish_social_dispatch($1,$2,$3,$4,$5,$6,$7) as accepted',
        [job.job_id, job.fence, result.status, result.code, delay, result.post?.id ?? null, result.post?.apiVersion ?? null])
    })
    log({ jobId: job.job_id, correlationId: job.correlation_id, outcome: accepted ? result.status : 'lease_lost' })
    return true
  }

  const result = await execute(sql, registry, job)
  const retry = result.status === 'retry' ? retryDelay(job.attempt, result.retryAfterSeconds) : 0
  const [{ accepted }] = await sql.begin(async transaction => {
    await transaction.unsafe('set local role han_worker')
    return transaction.unsafe<{ accepted: boolean }[]>('select han_jobs.finish($1,$2,$3,$4,$5) as accepted',
      [job.job_id, job.fence, result.status, result.code, retry])
  })
  log({ jobId: job.job_id, correlationId: job.correlation_id, outcome: accepted ? result.status : 'lease_lost' })
  return true
}

type Dispatch = {
  decision: string; organization_id: string; client_id: string; connection_id: string; account_reference: string;
  caption: string; key_version: string; nonce: Buffer; ciphertext: Buffer; tag: Buffer
}
type SocialResult = { status: 'succeeded' | 'blocked' | 'dead' | 'retry'; code: string; post?: PublishedPost; retryAfterSeconds?: number }

async function deliverSocial(sql: Sql, job: ClaimedJob, social?: SocialOptions): Promise<SocialResult> {
  const [dispatch] = await sql.begin(async transaction => {
    await transaction.unsafe('set local role han_worker')
    return transaction.unsafe<Dispatch[]>('select * from han_jobs.begin_social_dispatch($1,$2)', [job.job_id, job.fence])
  })
  if (!dispatch) return { status: 'blocked', code: 'stale_or_unavailable' }
  if (dispatch.decision !== 'dispatch') return { status: 'blocked', code: 'publication_uncertain' }
  if (!social || (job.provider !== 'facebook' && job.provider !== 'linkedin')) {
    return { status: 'blocked', code: 'publishing_not_configured' }
  }
  let credential
  try {
    const plain = social.vault.open({ connectionId: dispatch.connection_id, organizationId: dispatch.organization_id,
      clientId: dispatch.client_id, provider: job.provider },
    { keyVersion: dispatch.key_version, nonce: dispatch.nonce, ciphertext: dispatch.ciphertext, tag: dispatch.tag })
    credential = z.object({ accessToken: z.string().min(1), expiresAt: z.number().int().positive().optional() }).parse(JSON.parse(plain))
  } catch {
    return { status: 'blocked', code: 'credential_unavailable' }
  }
  if (credential.expiresAt !== undefined && credential.expiresAt <= Date.now()) {
    return { status: 'blocked', code: 'credential_expired' }
  }
  try {
    const send = job.provider === 'facebook' ? social.publisher.facebookText : social.publisher.linkedinText
    const post = await send(credential.accessToken, dispatch.account_reference, dispatch.caption)
    return { status: 'succeeded', code: 'provider_confirmed', post }
  } catch (error) {
    if (error instanceof PublishingError && error.code === 'rate_limited') {
      const retryAfter = Number(error.retryAfter)
      const dateDelay = error.retryAfter && !Number.isFinite(retryAfter)
        ? (Date.parse(error.retryAfter) - Date.now()) / 1000 : retryAfter
      return { status: 'retry', code: error.code, retryAfterSeconds: dateDelay }
    }
    if (error instanceof PublishingError && ['permission', 'invalid'].includes(error.code)) return { status: 'blocked', code: error.code }
    if (error instanceof z.ZodError) return { status: 'dead', code: 'invalid_publication' }
    return { status: 'blocked', code: 'publication_uncertain' }
  }
}

async function execute(sql: Sql, registry: ProviderRegistry, job: ClaimedJob): Promise<HealthResult> {
  if (job.kind !== 'integration.check') return { status: 'dead', code: 'unknown_job_kind' }
  const [context] = await sql.begin(async transaction => {
    await transaction.unsafe('set local role han_worker')
    return transaction.unsafe<CheckContext[]>('select * from han_jobs.check_context($1,$2)', [job.job_id, job.fence])
  })
  if (!context?.actor_allowed) return { status: 'blocked', code: 'access_unavailable' }
  if (context.status !== 'authorized') return { status: 'blocked', code: context.status }
  const provider = providerName.safeParse(job.provider)
  const adapter = provider.success ? registry.get(provider.data) : undefined
  if (!adapter) return { status: 'blocked', code: 'adapter_unavailable' }

  const signal = AbortSignal.timeout(20000)
  try {
    return await adapter.check({
      connectionId: context.connection_id,
      organizationId: context.organization_id,
      clientId: context.client_id,
    }, signal)
  } catch {
    return { status: 'retry', code: signal.aborted ? 'provider_timeout' : 'provider_unavailable' }
  }
}
