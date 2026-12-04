import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'

const scope = 'https://www.googleapis.com/auth/drive.file'
const driveRoot = 'https://www.googleapis.com/drive/v3/'
const tokenUrl = 'https://oauth2.googleapis.com/token'
const metadataFields = 'id,name,mimeType,size,modifiedTime,version,trashed,capabilities(canDownload)'
const driveId = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/)
const driveFile = z.object({
  id: driveId, name: z.string(), mimeType: z.string(),
  size: z.string().regex(/^\d+$/).optional(),
  modifiedTime: z.iso.datetime({ offset: true }).optional(),
  version: z.string().regex(/^\d+$/).optional(),
  trashed: z.boolean().optional(),
  capabilities: z.object({ canDownload: z.boolean().optional() }).optional(),
})
const tokenResponse = z.object({
  access_token: z.string().min(1).max(16384),
  refresh_token: z.string().min(1).max(16384).optional(),
  expires_in: z.number().int().positive(),
  scope: z.string().optional(),
  token_type: z.string().refine(value => value.toLowerCase() === 'bearer'),
})
const drivePage = z.object({ files: z.array(driveFile), nextPageToken: z.string().optional() })
export type DriveTokens = z.infer<typeof tokenResponse>

export class DriveError extends Error {
  readonly code: 'restricted' | 'reconnect_required' | 'missing' | 'retry' | 'invalid_response'
  readonly retryAfter: string | null

  constructor(code: DriveError['code'], retryAfter: string | null = null) {
    super('Drive operation failed: ' + code)
    this.code = code
    this.retryAfter = retryAfter
  }
}

type DriveConfig = {
  clientId: string
  clientSecret: string
  redirectUri: string
}

export class GoogleDrive {
  readonly apiVersion = 'v3'
  private readonly config: DriveConfig
  private readonly transport: typeof fetch

  constructor(config: DriveConfig, transport = fetch) {
    this.config = config
    this.transport = transport
  }

  beginAuthorization() {
    const state = randomBytes(32).toString('base64url')
    const verifier = randomBytes(48).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search = new URLSearchParams({
      client_id: this.config.clientId, redirect_uri: this.config.redirectUri,
      scope, response_type: 'code', access_type: 'offline', prompt: 'consent', state,
      code_challenge: challenge, code_challenge_method: 'S256',
    }).toString()
    return { url: url.href, stateHash: createHash('sha256').update(state).digest('hex'), verifier }
  }

  exchange(code: string, verifier: string, signal?: AbortSignal) {
    return this.token({ code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: this.config.redirectUri }, signal)
  }

  refresh(refreshToken: string, signal?: AbortSignal) {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken }, signal)
  }

  async revoke(token: string, signal?: AbortSignal) {
    await this.request('https://oauth2.googleapis.com/revoke', {
      method: 'POST', body: new URLSearchParams({ token }), signal,
    })
  }

  async list(accessToken: string, options: { folderId?: string; pageToken?: string; signal?: AbortSignal } = {}) {
    const parent = options.folderId ? " and '" + driveId.parse(options.folderId) + "' in parents" : ''
    const url = new URL('files', driveRoot)
    url.search = new URLSearchParams({
      q: 'trashed = false' + parent, pageSize: '100', fields: 'nextPageToken,files(' + metadataFields + ')',
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
    }).toString()
    if (options.pageToken) url.searchParams.set('pageToken', options.pageToken)
    return this.parse(drivePage, await this.authorized(url, accessToken, options.signal))
  }

  async metadata(accessToken: string, fileId: string, signal?: AbortSignal) {
    const url = new URL('files/' + driveId.parse(fileId), driveRoot)
    url.search = new URLSearchParams({ fields: metadataFields, supportsAllDrives: 'true' }).toString()
    const file = await this.parse(driveFile, await this.authorized(url, accessToken, signal))
    if (file.id !== fileId) throw new DriveError('invalid_response')
    if (file.trashed) throw new DriveError('missing')
    return file
  }

  async download(accessToken: string, fileId: string, limit: number, signal?: AbortSignal) {
    const metadata = await this.metadata(accessToken, fileId, signal)
    if (!metadata.capabilities?.canDownload || !metadata.size || !metadata.version ||
        BigInt(metadata.size) > BigInt(limit) || BigInt(metadata.size) === 0n) throw new DriveError('restricted')
    const url = new URL('files/' + fileId, driveRoot)
    url.search = new URLSearchParams({ alt: 'media', supportsAllDrives: 'true' }).toString()
    const response = await this.authorized(url, accessToken, signal)
    if (!response.body) throw new DriveError('invalid_response')
    return { metadata, stream: response.body }
  }

  private authorized(url: URL, accessToken: string, signal?: AbortSignal) {
    return this.request(url, { headers: { authorization: 'Bearer ' + accessToken }, signal })
  }

  private async token(fields: Record<string, string>, signal?: AbortSignal) {
    const request = new URLSearchParams({ ...fields, client_id: this.config.clientId, client_secret: this.config.clientSecret })
    const response = await this.request(tokenUrl, { method: 'POST', body: request, signal }, true)
    const result = await this.parse(tokenResponse, response)
    if ((fields.grant_type === 'authorization_code' && !result.scope) ||
      (result.scope && !result.scope.split(/\s+/).includes(scope))) throw new DriveError('restricted')
    return result
  }

  private async request(url: URL | string, options: RequestInit, isToken = false) {
    let response: Response
    try {
      response = await this.transport(url, { ...options, redirect: 'error',
        signal: options.signal ?? AbortSignal.timeout(20000) })
    } catch {
      throw new DriveError('retry')
    }
    if (response.ok) return response
    if (response.status === 401 || (isToken && response.status === 400)) throw new DriveError('reconnect_required')
    if (response.status === 404 || response.status === 410) throw new DriveError('missing')
    if (response.status === 429 || response.status >= 500) throw new DriveError('retry', response.headers.get('retry-after'))
    if (response.status === 403) {
      const error = await response.json().catch(() => null)
      const errors: unknown = error?.error?.errors
      if (Array.isArray(errors) && errors.some(entry => ['rateLimitExceeded', 'userRateLimitExceeded'].includes(entry?.reason))) {
        throw new DriveError('retry', response.headers.get('retry-after'))
      }
    }
    throw new DriveError('restricted')
  }

  private async parse<T>(schema: z.ZodType<T>, response: Response): Promise<T> {
    const decoded = schema.safeParse(await response.json().catch(() => null))
    if (!decoded.success) throw new DriveError('invalid_response')
    return decoded.data
  }
}
