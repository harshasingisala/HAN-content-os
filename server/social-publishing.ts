import { z } from 'zod'

const metaVersion = 'v27.0'
const linkedinVersion = '202611'
const metaRoot = 'https://graph.facebook.com/' + metaVersion + '/'
const youtubeUploads = 'https://www.googleapis.com/upload/youtube/v3/videos'
const numericId = z.string().regex(/^\d{1,64}$/)
const graphId = z.string().regex(/^\d{1,64}(?:_\d{1,64})?$/)
const youtubeId = z.string().regex(/^[a-zA-Z0-9_-]{11}$/)

export class PublishingError extends Error {
  readonly code: 'invalid' | 'permission' | 'rate_limited' | 'provider_pending' | 'provider_failed' | 'publication_uncertain'
  readonly retryAfter: string | null

  constructor(code: PublishingError['code'], retryAfter: string | null = null) {
    super('Publishing provider returned ' + code)
    this.code = code
    this.retryAfter = retryAfter
  }
}

export type PublishedPost = { id: string; apiVersion: string }

function responseId(schema: z.ZodString, value: unknown, uncertain = false) {
  const result = z.object({ id: schema }).safeParse(value)
  if (!result.success) throw new PublishingError(uncertain ? 'publication_uncertain' : 'provider_failed')
  return result.data.id
}

export function socialPublishing(transport: typeof fetch = fetch) {
  async function request(url: string | URL, token: string, init: RequestInit, publishes: boolean, allowResume = false) {
    const headers = new Headers(init.headers)
    headers.set('authorization', 'Bearer ' + token)
    let response: Response
    try {
      response = await transport(url, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(20000), redirect: 'manual' })
    } catch {
      throw new PublishingError(publishes ? 'publication_uncertain' : 'provider_failed')
    }
    if (response.ok || (allowResume && response.status === 308)) return response
    if (response.status === 401 || response.status === 403) throw new PublishingError('permission')
    if (response.status === 429) throw new PublishingError('rate_limited', response.headers.get('retry-after'))
    if (response.status >= 500 || response.status === 408) {
      throw new PublishingError(publishes ? 'publication_uncertain' : 'provider_failed')
    }
    throw new PublishingError(publishes && response.status >= 300 && response.status < 400 ? 'publication_uncertain' : 'invalid')
  }

  const parseBody = (response: Response) => response.json().catch(() => null)

  return {
    async facebookText(token: string, pageId: string, text: string): Promise<PublishedPost> {
      const id = numericId.parse(pageId)
      const message = z.string().trim().min(1).max(5000).parse(text)
      const response = await request(new URL(id + '/feed', metaRoot), token, {
        method: 'POST', body: new URLSearchParams({ message }),
      }, true)
      return { id: responseId(graphId, await parseBody(response), true), apiVersion: metaVersion }
    },

    async linkedinText(token: string, organization: string, text: string): Promise<PublishedPost> {
      const author = z.string().regex(/^urn:li:organization:\d{1,64}$/).parse(organization)
      const commentary = z.string().trim().min(1).max(3000).parse(text)
      const response = await request('https://api.linkedin.com/rest/posts', token, { method: 'POST',
        headers: { 'content-type': 'application/json', 'linkedin-version': linkedinVersion, 'x-restli-protocol-version': '2.0.0' },
        body: JSON.stringify({ author, commentary, visibility: 'PUBLIC', lifecycleState: 'PUBLISHED',
          distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
          isReshareDisabledByAuthor: false }),
      }, true)
      const post = z.string().regex(/^urn:li:(?:share|ugcPost):\d{1,64}$/).safeParse(response.headers.get('x-restli-id'))
      if (response.status !== 201 || !post.success) throw new PublishingError('publication_uncertain')
      return { id: post.data, apiVersion: linkedinVersion }
    },

    async prepareInstagramImage(token: string, account: string, mediaUrl: URL, caption: string) {
      const accountId = numericId.parse(account)
      const copy = z.string().max(2200).parse(caption)
      if (mediaUrl.protocol !== 'https:' || mediaUrl.username || mediaUrl.password || mediaUrl.hash) {
        throw new PublishingError('invalid')
      }
      // Only call this with a short-lived media URL minted by the trusted publisher.
      const response = await request(new URL(accountId + '/media', metaRoot), token, {
        method: 'POST', body: new URLSearchParams({ image_url: mediaUrl.href, caption: copy }),
      }, false)
      return responseId(numericId, await parseBody(response))
    },

    async publishInstagramImage(token: string, account: string, container: string): Promise<PublishedPost> {
      const accountId = numericId.parse(account)
      const containerId = numericId.parse(container)
      const status = new URL(containerId, metaRoot)
      status.searchParams.set('fields', 'status_code')
      const current = z.object({ status_code: z.string() }).safeParse(await parseBody(await request(status, token, {}, false)))
      if (!current.success) throw new PublishingError('provider_failed')
      if (current.data.status_code === 'PUBLISHED') throw new PublishingError('publication_uncertain')
      if (current.data.status_code === 'IN_PROGRESS') throw new PublishingError('provider_pending')
      if (current.data.status_code !== 'FINISHED') throw new PublishingError('provider_failed')
      const response = await request(new URL(accountId + '/media_publish', metaRoot), token, {
        method: 'POST', body: new URLSearchParams({ creation_id: containerId }),
      }, true)
      return { id: responseId(numericId, await parseBody(response), true), apiVersion: metaVersion }
    },

    async beginYouTubeUpload(token: string, input: { title: string; description: string; category: string; byteSize: number }) {
      const data = z.object({ title: z.string().trim().min(1).max(100),
        description: z.string().refine(value => Buffer.byteLength(value) <= 5000), category: z.string().regex(/^\d{1,6}$/),
        byteSize: z.number().int().positive().max(50 * 1024 * 1024) }).parse(input)
      const url = new URL(youtubeUploads)
      url.search = new URLSearchParams({ uploadType: 'resumable', part: 'snippet,status' }).toString()
      const response = await request(url, token, { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-upload-content-type': 'video/mp4', 'x-upload-content-length': String(data.byteSize) },
        body: JSON.stringify({ snippet: { title: data.title, description: data.description, categoryId: data.category },
          status: { privacyStatus: 'private' } }),
      }, false)
      return youtubeSession(response.headers.get('location'))
    },

    async finishYouTubeUpload(token: string, session: URL, video: Blob): Promise<PublishedPost> {
      const url = youtubeSession(session.href)
      if (video.type !== 'video/mp4' || !video.size || video.size > 50 * 1024 * 1024) throw new PublishingError('invalid')
      const response = await request(url, token, { method: 'PUT',
        headers: { 'content-type': video.type, 'content-length': String(video.size) }, body: video,
      }, true, true)
      if (response.status === 308) throw new PublishingError('publication_uncertain')
      return { id: responseId(youtubeId, await parseBody(response), true), apiVersion: 'v3' }
    },
  }
}

function youtubeSession(location: string | null) {
  const parsed = z.url().safeParse(location)
  if (!parsed.success) throw new PublishingError('provider_failed')
  const url = new URL(parsed.data)
  if (!['https://www.googleapis.com', 'https://youtube.googleapis.com'].includes(url.origin) ||
      url.pathname !== '/upload/youtube/v3/videos' || !url.searchParams.get('upload_id') ||
      url.username || url.password || url.hash) throw new PublishingError('provider_failed')
  return url
}
