import { integrationApi } from './api.ts'

const url = new URL(process.env.HAN_API_SUPABASE_URL ?? '')
const key = process.env.HAN_API_SUPABASE_PUBLISHABLE_KEY ?? ''
if (url.origin !== 'http://127.0.0.1:55341' || url.href !== url.origin + '/') {
  throw new Error('Set HAN_API_SUPABASE_URL to the isolated Phase 2 loopback API')
}
if (!key.startsWith('sb_publishable_')) {
  throw new Error('Supply a local Supabase publishable key')
}
const server = integrationApi(url.origin, key)
server.listen(8787, '127.0.0.1', () => {
  process.stdout.write('HAN API listening on http://127.0.0.1:8787\n')
})
process.once('SIGINT', () => server.close())
process.once('SIGTERM', () => server.close())
