import { createHash } from 'node:crypto'
import { z } from 'zod'
import { DriveError } from './drive.ts'
import type { DriveActor, DriveConnection } from './drive-connection.ts'
import { InvalidMedia, localScanner, verifyMedia } from './media.ts'

export const driveImportRequest = z.object({
  organizationId: z.uuid(), clientId: z.uuid(), contentId: z.uuid(),
  revision: z.number().int().positive(),
  fileId: z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/),
}).strict()
const maxBytes = 20 * 1024 * 1024
const imageType = z.enum(['image/png', 'image/jpeg', 'image/webp'])

export async function readDriveImage(drive: DriveConnection, actor: DriveActor, fileId: string) {
  const { metadata, stream } = await drive.download(actor, fileId, maxBytes)
  const mime = imageType.safeParse(metadata.mimeType)
  if (!mime.success || !metadata.version || !metadata.size) {
    await stream.cancel()
    throw new DriveError('restricted')
  }
  const length = Number(metadata.size)
  const buffer = new Uint8Array(length)
  let cursor = 0
  const reader = stream.getReader()
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      if (cursor + part.value.length > length) {
        await reader.cancel()
        throw new InvalidMedia('Drive file exceeded its declared size')
      }
      buffer.set(part.value, cursor)
      cursor += part.value.length
    }
  } finally {
    reader.releaseLock()
  }
  if (cursor !== length) throw new InvalidMedia('Drive file length changed during download')
  const latest = await drive.metadata(actor, fileId)
  if (latest.version !== metadata.version || latest.size !== metadata.size) throw new DriveError('retry')
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const blob = new Blob([buffer], { type: mime.data })
  await verifyMedia(blob.stream(), { size: length, mime: mime.data, sha256 }, localScanner())
  return { name: metadata.name.trim().slice(0, 255) || 'Drive image', blob, mime: mime.data, sha256,
    source: { id: metadata.id, version: metadata.version, modifiedTime: metadata.modifiedTime } }
}
