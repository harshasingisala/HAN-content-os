import { createHash, randomBytes } from 'node:crypto'
import type { Sql } from 'postgres'
import { z } from 'zod'
import type { CredentialVault } from './credential-vault.ts'
import { DriveError, GoogleDrive, type DriveTokens } from './drive.ts'
import type { IntegrationContext } from './providers.ts'

export type DriveActor = IntegrationContext & { actor: string; aal: string }
type Encrypted = { key_version: string; nonce: Buffer; ciphertext: Buffer; tag: Buffer }
type Consumed = Encrypted & { organization_id: string; client_id: string; connection_id: string }
const opaque = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const stored = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1),
  expiresAt: z.number().int().positive() })
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const asArguments = ({ organizationId, clientId, connectionId, actor, aal }: DriveActor) =>
  [organizationId, clientId, connectionId, actor, aal]
const asEnvelope = (record: Encrypted) => ({ ...record, keyVersion: record.key_version })
function tokenRecord(result: DriveTokens, refreshToken?: string) {
  return stored.parse({ accessToken: result.access_token, refreshToken: result.refresh_token ?? refreshToken,
    expiresAt: Date.now() + result.expires_in * 1000 })
}

export type DriveConnection = ReturnType<typeof driveConnection>

export function driveConnection(sql: Sql, drive: GoogleDrive, vault: CredentialVault) {
  async function query<T extends object>(statement: string, args: (string | Buffer | null)[]) {
    return sql.begin(async transaction => {
      await transaction.unsafe('set local role han_drive_service')
      return transaction.unsafe<T[]>(statement, args)
    })
  }

  async function accessToken(actor: DriveActor) {
    const args = asArguments(actor)
    const context = { ...actor, provider: 'drive' as const }
    const read = async () => {
      const [envelope] = await query<Encrypted>('select * from han_jobs.read_drive($1,$2,$3,$4,$5)', args)
      if (!envelope) throw new DriveError('reconnect_required')
      return { envelope, tokens: stored.parse(JSON.parse(vault.open(context, asEnvelope(envelope)))) }
    }
    const { envelope, tokens } = await read()
    if (tokens.expiresAt > Date.now() + 60000) return tokens.accessToken
    const refreshed = tokenRecord(await drive.refresh(tokens.refreshToken), tokens.refreshToken)
    const sealed = vault.seal(context, JSON.stringify(refreshed))
    const [saved] = await query<{ accepted: boolean }>('select han_jobs.refresh_drive($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as accepted',
      [...args, envelope.nonce, sealed.keyVersion, sealed.nonce, sealed.ciphertext, sealed.tag])
    return saved.accepted ? refreshed.accessToken : (await read()).tokens.accessToken
  }

  async function revoke(actor: DriveActor) {
    const [envelope] = await query<Encrypted>('select * from han_jobs.read_drive($1,$2,$3,$4,$5)', asArguments(actor))
    if (!envelope) return
    const context = { ...actor, provider: 'drive' as const }
    const tokens = stored.parse(JSON.parse(vault.open(context, asEnvelope(envelope))))
    await drive.revoke(tokens.refreshToken)
  }

  return {
    revoke,
    async begin(actor: DriveActor) {
      const authorization = drive.beginAuthorization()
      const browser = randomBytes(32).toString('base64url')
      const sealed = vault.seal({ ...actor, provider: 'drive', purpose: 'oauth_verifier' }, authorization.verifier)
      await query('select han_jobs.begin_drive($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [
        ...asArguments(actor), authorization.stateHash, hash(browser), sealed.keyVersion, sealed.nonce,
        sealed.ciphertext, sealed.tag,
      ])
      return { url: authorization.url, browser }
    },

    async callback(stateInput: string | null, browserInput: string | undefined, codeInput: string | null) {
      const state = hash(opaque.parse(stateInput)), browser = hash(opaque.parse(browserInput))
      const code = z.string().min(1).max(4096).parse(codeInput)
      const [row] = await query<Consumed>('select * from han_jobs.consume_drive($1,$2)', [state, browser])
      if (!row) return false
      const context = { organizationId: row.organization_id, clientId: row.client_id, connectionId: row.connection_id,
        provider: 'drive' as const }
      const verifier = vault.open({ ...context, purpose: 'oauth_verifier' }, asEnvelope(row))
      const tokens = tokenRecord(await drive.exchange(code, verifier))
      const sealed = vault.seal(context, JSON.stringify(tokens))
      const [saved] = await query<{ accepted: boolean }>('select han_jobs.finish_drive($1,$2,$3,$4,$5,$6) as accepted',
        [state, browser, sealed.keyVersion, sealed.nonce, sealed.ciphertext, sealed.tag])
      return saved.accepted
    },

    async list(actor: DriveActor, options: { folderId?: string; pageToken?: string }) {
      return drive.list(await accessToken(actor), options)
    },

    async download(actor: DriveActor, fileId: string, limit: number) {
      return drive.download(await accessToken(actor), fileId, limit)
    },

    async metadata(actor: DriveActor, fileId: string) {
      return drive.metadata(await accessToken(actor), fileId)
    },

    async linkAsset(actor: DriveActor, assetId: string, source: { id: string; version: string; modifiedTime?: string }) {
      await query('select han_jobs.link_drive_asset($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
        ...asArguments(actor), assetId, source.id, source.version, source.modifiedTime ?? null,
      ])
    },
  }
}
