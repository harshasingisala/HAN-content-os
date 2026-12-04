import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { ProviderRegistry, providerName } from './providers.ts'

const scopeSchema = z.object({ organizationId: z.uuid(), clientId: z.uuid() })
const createConnection = scopeSchema.extend({ connectionId: z.uuid(), provider: providerName, label: z.string().trim().min(1).max(120) }).strict()
const checkConnection = scopeSchema.extend({ requestId: z.uuid() }).strict()

class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function json(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(data))
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json') {
    throw new HttpError(415, 'Expected a JSON request')
  }
  const limit = 8192
  if (Number(request.headers['content-length']) > limit) throw new HttpError(413, 'Request is too large')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) {
      request.resume()
      throw new HttpError(413, 'Request is too large')
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
}

export function integrationApi(supabaseUrl: string, publishableKey: string, registry = new ProviderRegistry()) {
  return createServer({ requestTimeout: 15000 }, async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const parts = url.pathname.split('/').filter(Boolean)
      if (parts[0] !== 'api' || parts[1] !== 'integrations' || parts.length > 4) {
        throw new HttpError(404, 'Route not found')
      }
      const token = request.headers.authorization?.match(/^Bearer ([^\s]+)$/i)?.[1]
      if (!token) throw new HttpError(401, 'Sign in to continue')
      const db = createClient(supabaseUrl, publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { headers: { Authorization: 'Bearer ' + token } },
      })
      const identity = await db.auth.getUser(token)
      if (identity.error || !identity.data.user) throw new HttpError(401, 'Session unavailable')

      const body = request.method === 'POST' ? await readBody(request) : undefined
      const scope = scopeSchema.parse(body ?? Object.fromEntries(url.searchParams))
      const owned = await db.from('clients').select('id').eq('organization_id', scope.organizationId)
        .eq('id', scope.clientId).maybeSingle()
      if (owned.error) throw new HttpError(503, 'Client authorization unavailable')
      if (!owned.data) throw new HttpError(403, 'Client access required')
      const args = { org: scope.organizationId, client: scope.clientId }

      if (request.method === 'GET' && parts.length === 2) {
        const connections = await db.from('integration_connections')
          .select('id,provider,label,status,health,created_at,checked_at')
          .eq('organization_id', args.org).eq('client_id', args.client).order('created_at').order('id').limit(100)
        if (connections.error) throw new HttpError(503, 'Connections unavailable')
        json(response, 200, { connections: connections.data, providers: registry.list() })
        return
      }
      if (request.method === 'POST' && parts.length === 2) {
        const input = createConnection.parse(body)
        const result = await db.rpc('change_integration', { ...args, action: 'create',
          connection: input.connectionId, selected_provider: input.provider, connection_label: input.label })
        return mutation(response, result, 201)
      }
      const connectionId = z.uuid().parse(parts[2])
      if (request.method === 'DELETE' && parts.length === 3) {
        return mutation(response, await db.rpc('change_integration', {
          ...args, action: 'disconnect', connection: connectionId,
        }), 200)
      }
      if (request.method === 'POST' && parts[3] === 'checks') {
        const input = checkConnection.parse(body)
        return mutation(response, await db.rpc('request_integration_check', {
          ...args, connection: connectionId, request_id: input.requestId,
        }), 202)
      }
      throw new HttpError(404, 'Route not found')
    } catch (error) {
      if (error instanceof z.ZodError) json(response, 400, { error: 'Invalid request data' })
      else if (error instanceof HttpError) json(response, error.status, { error: error.message })
      else json(response, 500, { error: 'Request failed' })
    }
  })
}

function mutation(response: ServerResponse, result: { data: unknown; error: { code: string } | null }, status: number) {
  if (result.error?.code === '42501') throw new HttpError(403, 'Client access required')
  if (result.error?.code === '23505') throw new HttpError(409, 'Request conflicts with existing data')
  if (result.error) throw new HttpError(503, 'Connection operation unavailable')
  json(response, status, { id: result.data })
}
