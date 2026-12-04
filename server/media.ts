import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import type { Sql } from 'postgres'

export type ScanStatus = 'clean' | 'infected' | 'failed' | 'unavailable'
export interface MediaScanner {
  scan(path: string): Promise<ScanStatus>
}

export function localScanner(command?: string): MediaScanner {
  if (!command) return { scan: async () => 'unavailable' }
  if (!isAbsolute(command)) throw new Error('Supply the absolute path to the ClamAV scanner')
  return {
    scan: path => new Promise(resolve => {
      const process = spawn(command, ['--no-summary', '--', path], {
        windowsHide: true, stdio: 'ignore', signal: AbortSignal.timeout(30000), shell: false,
      })
      process.once('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'ENOENT' ? 'unavailable' : 'failed'))
      process.once('close', code => resolve(code === 0 ? 'clean' : code === 1 ? 'infected' : 'failed'))
    }),
  }
}

function sniff(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'video/mp4'
  return undefined
}

export class InvalidMedia extends Error {}

export async function verifyMedia(stream: ReadableStream<Uint8Array>,
  expected: { size: number; mime: string; sha256: string }, scanner: MediaScanner) {
  const folder = await mkdtemp(join(tmpdir(), 'han-media-'))
  const path = join(folder, 'asset')
  try {
    const hash = createHash('sha256')
    let size = 0
    let prefix: Buffer = Buffer.alloc(0)
    const inspect = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length
        if (size > expected.size || size > (expected.mime === 'video/mp4' ? 50 : 20) * 1024 * 1024) {
          return callback(new InvalidMedia('File exceeds its reserved size'))
        }
        if (prefix.length < 12) prefix = Buffer.concat([prefix, chunk.subarray(0, 12 - prefix.length)])
        hash.update(chunk)
        callback(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(stream as NodeReadableStream<Uint8Array>), inspect,
      createWriteStream(path, { flags: 'wx', mode: 0o600 }))
    const mime = sniff(prefix)
    const sha256 = hash.digest('hex')
    if (size !== expected.size || mime !== expected.mime || sha256 !== expected.sha256) {
      throw new InvalidMedia('Stored bytes do not match the finalized asset metadata')
    }
    return { size, mime, sha256, scan: await scanner.scan(path) }
  } finally {
    await rm(path, { force: true })
    await rmdir(folder)
  }
}

export type MediaVerifier = ReturnType<typeof mediaVerifier>

export function mediaVerifier(sql: Sql, scanner: MediaScanner, storageOrigin: string) {
  return async (ref: { signedUrl: string; assetId: string; organizationId: string; clientId: string; actor: string; aal: string },
    expected: { size: number; mime: string; sha256: string }) => {
    const url = new URL(ref.signedUrl)
    if (url.origin !== storageOrigin || url.username || url.password ||
        !url.pathname.startsWith('/storage/v1/object/sign/han-content-private/')) {
      throw new Error('Unexpected private Storage URL')
    }
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) })
    if (!response.ok || !response.body) throw new Error('Private object unavailable')
    const verified = await verifyMedia(response.body, expected, scanner)
    await sql.begin(async transaction => {
      await transaction.unsafe('set local role han_media_verifier')
      await transaction.unsafe('select han_jobs.record_asset_verification($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
        ref.organizationId, ref.clientId, ref.assetId, ref.actor, ref.aal, verified.size, verified.mime ?? '',
        verified.sha256, verified.scan,
      ])
    })
  }
}
