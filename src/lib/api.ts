import type { SupabaseClient } from '@supabase/supabase-js'
import type { Asset, Client, Content, Database, Status } from './database'
import { validateAsset } from './domain'
import { DetailedError, Upload } from 'tus-js-client'

export type Db = SupabaseClient<Database>
export const bucket = 'han-content-private'
export function data<T>(result: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (result.error) throw result.error
  if (result.data == null) throw new Error('No matching record was returned.')
  return result.data
}
export function done(result: { error: { message: string } | null }) {
  if (result.error) throw result.error
}

export const listClients = async (db: Db, org: string) =>
  data(await db.from('clients').select('*').eq('organization_id', org).order('name').limit(200))

export const listCampaigns = async (db: Db, org: string, client: string) =>
  data(await db.from('campaigns').select('*').eq('organization_id', org).eq('client_id', client).order('name').limit(200))

export const listContent = async (db: Db, org: string, client: string, page: number, review = false) => {
  let query = db.from('content_items').select('*').eq('organization_id', org).eq('client_id', client)
  if (review) query = query.eq('status', 'internal_review')
  return data(await query.order('updated_at', { ascending: false }).order('id').range(page * 25, page * 25 + 24))
}

export const listCalendar = async (db: Db, org: string, client: string, start: string, end: string) =>
  data(await db.from('content_items').select('*').eq('organization_id', org).eq('client_id', client).eq('status', 'approved')
    .gte('scheduled_at', start).lt('scheduled_at', end).order('scheduled_at').order('id').limit(500))

export async function transition(db: Db, item: Content, next: Status, note: string) {
  return done(await db.rpc('transition_content', { item: item.id, expected_revision: item.revision, expected_status: item.status, next_status: next, review_note: note }))
}

export async function attachAsset(db: Db, content: Content, file: File) {
  const digest = await validateAsset(file)
  const asset = data(await db.rpc('reserve_asset', {
    item: content.id, expected_revision: content.revision, asset_name: file.name,
    media_type: file.type, asset_bytes: file.size, digest,
  }))
  if (asset.ready_at) return
  if (file.size > 6 * 1024 * 1024) {
    try {
      await resumableUpload(db, asset, file)
    } catch (error) {
      if (!(error instanceof DetailedError) || error.originalResponse?.getStatus() !== 409) throw error
    }
    return done(await db.rpc('finish_asset', { asset: asset.id }))
  }
  const result = await db.storage.from(bucket).upload(asset.object_key, file, { contentType: file.type, upsert: false })
  if (result.error && result.error.statusCode !== '409') throw result.error
  done(await db.rpc('finish_asset', { asset: asset.id }))
}

async function resumableUpload(db: Db, asset: Asset, file: File) {
  const auth = await db.auth.getSession()
  done(auth)
  const session = auth.data.session
  if (!session) throw new Error('Sign in to upload the file.')
  const endpoint = new URL('/storage/v1/upload/resumable', import.meta.env.VITE_SUPABASE_URL)
  const sameEndpoint = (value: string) => {
    const url = new URL(value, endpoint)
    return url.origin === endpoint.origin && (url.pathname === endpoint.pathname || url.pathname.startsWith(endpoint.pathname + '/'))
  }
  await new Promise<void>((resolve, reject) => {
    const upload = new Upload(file, {
      endpoint: endpoint.href, chunkSize: 6 * 1024 * 1024, retryDelays: [0, 1500, 3000, 10000],
      metadata: { bucketName: bucket, objectName: asset.object_key, contentType: file.type },
      headers: { authorization: 'Bearer ' + session.access_token, apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY },
      fingerprint: async () => ['han-media', endpoint.origin, session.user.id, asset.object_key, asset.sha256].join(':'),
      removeFingerprintOnSuccess: true,
      onBeforeRequest: request => {
        if (!sameEndpoint(request.getURL())) throw new Error('Unexpected upload destination.')
      },
      onError: reject, onSuccess: () => resolve(),
    })
    upload.findPreviousUploads().then(previous => {
      const matching = previous.find(entry => entry.uploadUrl && sameEndpoint(entry.uploadUrl))
      if (matching) upload.resumeFromPreviousUpload(matching)
      upload.start()
    }).catch(reject)
  })
}

export async function openAsset(db: Db, asset: Asset) {
  const link = data(await db.storage.from(bucket).createSignedUrl(asset.object_key, 60, { download: asset.original_name }))
  const anchor = document.createElement('a')
  anchor.href = link.signedUrl
  anchor.rel = 'noreferrer'
  anchor.click()
}

export async function downloadAssetManifest(db: Db, client: Client) {
  const assets: unknown[] = []
  const scope = { org: client.organization_id, client: client.id }
  let page = data(await db.rpc('asset_manifest', scope))
  const snapshotAt = page.snapshotAt
  assets.push(...page.assets)
  while (page.nextAsset) {
    page = data(await db.rpc('asset_manifest', { ...scope, after_asset: page.nextAsset, cutoff: snapshotAt }))
    assets.push(...page.assets)
  }
  const blob = new Blob([JSON.stringify({ version: 1, organizationId: scope.org, clientId: scope.client, snapshotAt, assets }, null, 2)],
    { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'han-asset-manifest-' + client.id + '.json'
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
