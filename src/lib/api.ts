import type { SupabaseClient } from '@supabase/supabase-js'
import type { Asset, Content, Database, Status } from './database'
import { validateAsset } from './domain'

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
  const result = await db.storage.from(bucket).upload(asset.object_key, file, { contentType: file.type, upsert: false })
  if (result.error && result.error.statusCode !== '409') throw result.error
  done(await db.rpc('finish_asset', { asset: asset.id }))
}

export async function openAsset(db: Db, asset: Asset) {
  const link = data(await db.storage.from(bucket).createSignedUrl(asset.object_key, 60, { download: asset.original_name }))
  const anchor = document.createElement('a')
  anchor.href = link.signedUrl
  anchor.rel = 'noreferrer'
  anchor.click()
}
