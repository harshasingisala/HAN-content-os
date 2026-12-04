import { randomInt } from 'node:crypto'
import type { Sql } from 'postgres'
import { providerName, ProviderRegistry, type HealthResult } from './providers.ts'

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

export async function runNextJob(sql: Sql, registry: ProviderRegistry, log: (entry: object) => void) {
  const [job] = await sql.begin(async transaction => {
    await transaction.unsafe('set local role han_worker')
    return transaction.unsafe<ClaimedJob[]>('select * from han_jobs.claim()')
  })
  if (!job) return false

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
