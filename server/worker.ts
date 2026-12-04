import { randomInt, randomUUID } from 'node:crypto'
import type { Sql } from 'postgres'
import { z } from 'zod'
import type { CredentialVault } from './credential-vault.ts'
import { providerName, ProviderRegistry, type HealthResult } from './providers.ts'
import { PublishingError, socialPublishing, type PublishedPost } from './social-publishing.ts'
import { AnalyticsProviderError, analyticsCollectors, type NormalizedObservation } from './analytics.ts'
import { deliverWebhook } from './webhooks.ts'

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

type SocialOptions = { vault: CredentialVault; publisher?: ReturnType<typeof socialPublishing>;
  analytics?: ReturnType<typeof analyticsCollectors> }
export type WebhookRuntime={secret:Buffer;allowedHosts:readonly string[];transport?:typeof fetch}

export async function runNextJob(sql: Sql, registry: ProviderRegistry, log: (entry: object) => void, social?: SocialOptions,webhooks?:WebhookRuntime) {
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
  if (job.kind === 'analytics.collect') {
    const result = await collectAnalytics(sql, job, social)
    const retry = result.status === 'retry' ? retryDelay(job.attempt, result.retryAfterSeconds) : 0
    const [{ accepted }] = await sql.begin(async transaction => {
      await transaction.unsafe('set local role han_worker')
      return transaction.unsafe<{ accepted: boolean }[]>('select han_jobs.finish($1,$2,$3,$4,$5) as accepted',
        [job.job_id, job.fence, result.status, result.code, retry])
    })
    log({ jobId: job.job_id, correlationId: job.correlation_id, outcome: accepted ? result.status : 'lease_lost' })
    return true
  }
  if(job.kind==='webhook.deliver'){
    const [dispatch]=await sql.begin(async transaction=>{
      await transaction.unsafe('set local role han_worker')
      return transaction.unsafe<WebhookDispatch[]>('select * from han_jobs.begin_webhook($1,$2)',[job.job_id,job.fence])
    })
    const result=dispatch?.decision==='deliver'&&webhooks
      ?await deliverWebhook(dispatch.target_url,webhooks.allowedHosts,webhooks.secret,dispatch.outbox_id,
        {eventId:dispatch.outbox_id,eventType:dispatch.event_type,organizationId:dispatch.organization_id,clientId:dispatch.client_id,
          occurredAt:dispatch.occurred_at,payload:dispatch.payload},webhooks.transport)
      :{status:'blocked' as const,code:dispatch?.decision==='deliver'?'webhook_signing_unavailable':'webhook_dispatch_unavailable',httpStatus:null}
    const delay=result.status==='retry'?retryDelay(job.attempt,result.retryAfterSeconds):0
    const [{accepted}]=await sql.begin(async transaction=>{
      await transaction.unsafe('set local role han_worker')
      return transaction.unsafe<{accepted:boolean}[]>('select han_jobs.finish_webhook($1,$2,$3,$4,$5,$6) as accepted',
        [job.job_id,job.fence,result.status,result.code,delay,result.httpStatus])
    })
    log({jobId:job.job_id,correlationId:job.correlation_id,outcome:accepted?result.status:'lease_lost'})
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

type WebhookDispatch={decision:string;organization_id:string;client_id:string;connection_id:string;subscription_id:string;outbox_id:string;
  target_url:string;event_type:string;payload:Record<string,unknown>;occurred_at:string}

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
  if (!social?.publisher || (job.provider !== 'facebook' && job.provider !== 'linkedin')) {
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

type AnalyticsDispatch = { decision: string; organization_id: string; client_id: string; connection_id: string;
  account_id: string; account_reference: string; platform: string; period_start: string; period_end: string;
  key_version: string; nonce: Buffer; ciphertext: Buffer; tag: Buffer }
function dateOnly(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value + 'T00:00:00Z')
  if (Number.isNaN(date.valueOf())) throw new Error('Invalid database analytics date')
  return date.toISOString().slice(0,10)
}
type AnalyticsResult = { status: 'succeeded' | 'blocked' | 'retry' | 'dead'; code: string; retryAfterSeconds?: number }

async function collectAnalytics(sql: Sql, job: ClaimedJob, runtime?: SocialOptions): Promise<AnalyticsResult> {
  const [dispatch] = await sql.begin(async transaction => {
    await transaction.unsafe('set local role han_worker')
    return transaction.unsafe<AnalyticsDispatch[]>('select * from han_jobs.begin_analytics_collection($1,$2)', [job.job_id, job.fence])
  })
  if (!dispatch || dispatch.decision !== 'collect') return { status: 'blocked', code: 'stale_or_unavailable' }
  const provider = z.enum(['instagram','facebook','linkedin','youtube','drive','openai','gemini','anthropic','n8n'])
    .safeParse(dispatch.platform)
  if (!provider.success) return { status: 'blocked', code: 'provider_not_supported' }
  if (!runtime?.vault || !runtime.analytics) return { status: 'blocked', code: 'analytics_not_configured' }
  let token: string
  try {
    const plain = runtime.vault.open({ connectionId: dispatch.connection_id, organizationId: dispatch.organization_id,
      clientId: dispatch.client_id, provider: provider.data },
    { keyVersion: dispatch.key_version, nonce: dispatch.nonce, ciphertext: dispatch.ciphertext, tag: dispatch.tag })
    const credentials = z.object({ accessToken: z.string().min(1), expiresAt: z.number().int().positive().optional() }).parse(JSON.parse(plain))
    if (credentials.expiresAt !== undefined && credentials.expiresAt <= Date.now()) return { status: 'blocked', code: 'credential_expired' }
    token = credentials.accessToken
  } catch { return { status: 'blocked', code: 'credential_unavailable' } }
  let observations: NormalizedObservation[]
  try {
    const from = dateOnly(dispatch.period_start)
    const to = dateOnly(dispatch.period_end)
    if (dispatch.platform === 'facebook') observations = await runtime.analytics.metaPage(token,dispatch.account_reference,from,to)
    else if (dispatch.platform === 'linkedin') observations = await runtime.analytics.linkedInOrganization(token,dispatch.account_reference,from,to)
    else if (dispatch.platform === 'youtube') observations = await runtime.analytics.youtubeChannel(token,from,to)
    else return { status: 'blocked', code: 'provider_not_supported' }
  } catch (error) {
    if (error instanceof AnalyticsProviderError) {
      if (error.reason === 'permission_denied') return { status: 'blocked', code: error.reason }
      if (error.reason === 'rate_limited') {
        const header = Number(error.retryAfter)
        const date = error.retryAfter && !Number.isFinite(header) ? (Date.parse(error.retryAfter) - Date.now()) / 1000 : header
        return { status: 'retry', code: error.reason, retryAfterSeconds: date || 30 }
      }
      if (error.reason === 'provider_unavailable') return { status: 'retry', code: error.reason, retryAfterSeconds: retryDelay(job.attempt) }
      return { status: 'dead', code: error.reason }
    }
    if (error instanceof z.ZodError) return { status: 'dead', code: 'invalid_provider_schema' }
    return { status: 'dead', code: 'analytics_collector_failed' }
  }
  const supported: NormalizedObservation['metric'][] = dispatch.platform === 'facebook' ? ['impressions','engagements','clicks']
    : dispatch.platform === 'linkedin' ? ['impressions','reach','engagements','likes','comments','shares','clicks']
      : ['video_views','watch_time_seconds','likes','comments','shares','followers_gained','followers_lost']
  const observed = new Set(observations.map(row => row.metric))
  const gaps = supported.filter(metric => !observed.has(metric)).map(metric => ({ metricCode: metric,
    reason: 'provider_omitted', detail: 'The provider response did not include this metric for the requested date range.' }))
  for (const metric of ['ad_spend','estimated_revenue','conversions'] as NormalizedObservation['metric'][]) gaps.push({ metricCode: metric,
    reason: 'unsupported', detail: 'This collector does not request this metric.' })
  try {
    await sql.begin(async transaction => {
      await transaction.unsafe('set local role han_worker')
      await transaction.unsafe('select han_jobs.persist_analytics_snapshot($1,$2,$3,$4::jsonb,$5::jsonb)',
        [job.job_id,job.fence,randomUUID(),transaction.json(observations),transaction.json(gaps)])
    })
  } catch (error) {
    const known = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
      ? ({ 'Invalid analytics snapshot payload': 'payload_invalid', 'Invalid normalized metric observation': 'metric_invalid',
        'Invalid analytics missing-data reason': 'gap_invalid', 'Empty analytics collection must disclose missing metrics': 'empty_result',
        'Analytics lease expired': 'lease_expired', 'Analytics dispatch fence changed': 'dispatch_fence',
        'analytics_account_unavailable': 'account_unavailable','analytics_observations_not_array': 'rows_invalid',
        'analytics_gaps_not_array': 'gaps_invalid','analytics_batch_too_large': 'batch_too_large',
        'analytics_observation_not_object': 'row_invalid','analytics_gap_not_object': 'gap_invalid' } as Record<string,string>)[error.message]
      : undefined
    const sqlState = known ?? (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code.toLowerCase().replaceAll(/[^a-z0-9_]/g,'').slice(0,12) : 'unknown'
    )
    return { status: 'dead', code: 'analytics_persist_' + sqlState }
  }
  return { status: 'succeeded', code: observations.length ? 'analytics_snapshot_saved' : 'analytics_metrics_missing' }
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
