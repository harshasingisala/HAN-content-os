import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { GoogleDrive, DriveError } from '../../server/drive.ts'
import { InvalidMedia, localScanner, verifyMedia } from '../../server/media.ts'

const config = { clientId: 'fixture-client', clientSecret: 'fixture-secret', redirectUri: 'http://127.0.0.1:8787/return' }

test('Drive OAuth uses offline scope and PKCE, and exchanges codes server-side', async () => {
  const drive = new GoogleDrive(config, async (input, options): Promise<Response> => {
    assert.equal(input, 'https://oauth2.googleapis.com/token')
    assert.equal(options?.redirect, 'error')
    const form = options?.body as URLSearchParams
    assert.equal(form.get('code_verifier'), auth.verifier)
    assert.equal(form.get('redirect_uri'), config.redirectUri)
    return Response.json({ access_token: 'synthetic', refresh_token: 'synthetic-refresh', expires_in: 3600,
      scope: 'https://www.googleapis.com/auth/drive.file', token_type: 'Bearer' })
  })
  const auth = drive.beginAuthorization()
  const url = new URL(auth.url)
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(auth.verifier).digest('base64url'))
  assert.equal(auth.stateHash, createHash('sha256').update(url.searchParams.get('state') ?? '').digest('hex'))
  assert.equal(url.searchParams.get('client_secret'), null)
  assert.equal((await drive.exchange('fixture-code', auth.verifier)).access_token, 'synthetic')
})

test('Drive requires authorized metadata before streaming a scoped blob and classifies quota errors', async () => {
  const calls: URL[] = []
  const drive = new GoogleDrive(config, async (input, options) => {
    const url = new URL(String(input))
    calls.push(url)
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer synthetic')
    if (url.searchParams.get('alt') === 'media') return new Response('1234')
    return Response.json({ id: 'asset_1', name: 'Example', mimeType: 'application/octet-stream',
      version: '9', size: '4', capabilities: { canDownload: true } })
  })
  await assert.rejects(drive.download('synthetic', 'asset_1', 3), new DriveError('restricted'))
  assert.equal(calls.length, 1)
  const downloaded = await drive.download('synthetic', 'asset_1', 4)
  assert.equal(await new Response(downloaded.stream).text(), '1234')
  const throttled = new GoogleDrive(config, async () => new Response(null, { status: 429, headers: { 'retry-after': '7' } }))
  await assert.rejects(throttled.metadata('synthetic', 'asset_1'), (error: unknown) =>
    error instanceof DriveError && error.code === 'retry' && error.retryAfter === '7')
})

test('trusted media verification rejects oversized, mislabeled and modified bytes', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9YN0SUkAAAAASUVORK5CYII=', 'base64')
  const expected = { size: png.length, mime: 'image/png', sha256: createHash('sha256').update(png).digest('hex') }
  const stream = () => new Response(new Uint8Array(png)).body!
  const result = await verifyMedia(stream(), expected, localScanner())
  assert.deepEqual(result, { ...expected, scan: 'unavailable' })
  await assert.rejects(verifyMedia(stream(), { ...expected, size: png.length - 1 }, localScanner()), InvalidMedia)
  await assert.rejects(verifyMedia(stream(), { ...expected, mime: 'image/jpeg' }, localScanner()), InvalidMedia)
  await assert.rejects(verifyMedia(stream(), { ...expected, sha256: '1'.repeat(64) }, localScanner()), InvalidMedia)
})
