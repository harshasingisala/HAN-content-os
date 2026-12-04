import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PublishingError, socialPublishing } from '../../server/social-publishing.ts'

test('Facebook and LinkedIn post to versioned company endpoints and return provider IDs', async () => {
  const social = socialPublishing(async (input, options) => {
    const url = new URL(String(input))
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer synthetic-token')
    assert.equal(options?.redirect, 'manual')
    if (url.host === 'graph.facebook.com') {
      assert.equal(url.pathname, '/v27.0/123/feed')
      assert.equal((options.body as URLSearchParams).get('message'), 'Fixture caption')
      return Response.json({ id: '123_456' })
    }
    assert.equal(url.href, 'https://api.linkedin.com/rest/posts')
    assert.equal(new Headers(options.headers).get('linkedin-version'), '202611')
    assert.equal(JSON.parse(String(options.body)).author, 'urn:li:organization:123')
    return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:789' } })
  })
  assert.deepEqual(await social.facebookText('synthetic-token', '123', 'Fixture caption'), { id: '123_456', apiVersion: 'v27.0' })
  assert.deepEqual(await social.linkedinText('synthetic-token', 'urn:li:organization:123', 'Fixture caption'),
    { id: 'urn:li:share:789', apiVersion: '202611' })
})

test('publish timeout or invalid confirmation is ambiguous, and explicit rate limiting is retryable', async () => {
  const failedWrite = socialPublishing(async () => new Response(null, { status: 503 }))
  await assert.rejects(failedWrite.facebookText('synthetic-token', '123', 'Fixture'),
    (error: unknown) => error instanceof PublishingError && error.code === 'publication_uncertain')
  const noIdentifier = socialPublishing(async () => Response.json({}))
  await assert.rejects(noIdentifier.facebookText('synthetic-token', '123', 'Fixture'),
    (error: unknown) => error instanceof PublishingError && error.code === 'publication_uncertain')
  const limited = socialPublishing(async () => new Response(null, { status: 429, headers: { 'retry-after': '15' } }))
  await assert.rejects(limited.facebookText('synthetic-token', '123', 'Fixture'),
    (error: unknown) => error instanceof PublishingError && error.code === 'rate_limited' && error.retryAfter === '15')
})

test('Instagram checks the container, and YouTube accepts upload sessions only on provider hosts', async () => {
  let calls = 0
  const instagram = socialPublishing(async (input, options) => {
    calls++
    const url = new URL(String(input))
    if (calls === 1) {
      assert.equal(url.pathname, '/v27.0/123/media')
      assert.equal((options?.body as URLSearchParams).get('image_url'), 'https://media.example.test/image')
      return Response.json({ id: '456' })
    }
    if (calls === 2) {
      assert.equal(url.pathname, '/v27.0/456')
      return Response.json({ status_code: 'FINISHED' })
    }
    assert.equal(url.pathname, '/v27.0/123/media_publish')
    return Response.json({ id: '789' })
  })
  const container = await instagram.prepareInstagramImage('synthetic-token', '123', new URL('https://media.example.test/image'), 'Fixture')
  assert.equal((await instagram.publishInstagramImage('synthetic-token', '123', container)).id, '789')
  const poll = socialPublishing(async () => Response.json({ status_code: 'IN_PROGRESS' }))
  await assert.rejects(poll.publishInstagramImage('synthetic-token', '123', container), { code: 'provider_pending' })

  const uploadUri = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=synthetic'
  const youtube = socialPublishing(async (input, options) => {
    if (options?.method === 'POST') {
      assert.equal(new URL(String(input)).searchParams.get('uploadType'), 'resumable')
      assert.equal(JSON.parse(String(options.body)).status.privacyStatus, 'private')
      return new Response(null, { status: 200, headers: { location: uploadUri } })
    }
    assert.equal(String(input), uploadUri)
    return Response.json({ id: 'synth3t1cID' })
  })
  const upload = await youtube.beginYouTubeUpload('synthetic-token',
    { title: 'Fixture', description: '', category: '22', byteSize: 3 })
  const blob = new Blob(['vid'], { type: 'video/mp4' })
  assert.equal((await youtube.finishYouTubeUpload('synthetic-token', upload, blob)).id, 'synth3t1cID')
  await assert.rejects(youtube.finishYouTubeUpload('synthetic-token', new URL('https://example.test/?upload_id=spoof'), blob),
    { code: 'provider_failed' })
})
