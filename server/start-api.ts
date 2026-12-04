import { integrationApi } from './api.ts'
import { localScanner, mediaVerifier } from './media.ts'
import postgres from 'postgres'
import { localCredentialVault } from './credential-vault.ts'
import { driveConnection } from './drive-connection.ts'
import { GoogleDrive } from './drive.ts'
import { aiRegistry } from './ai.ts'

const url = new URL(process.env.HAN_API_SUPABASE_URL ?? '')
const key = process.env.HAN_API_SUPABASE_PUBLISHABLE_KEY ?? ''
if (url.origin !== 'http://127.0.0.1:55341' || url.href !== url.origin + '/') {
  throw new Error('Set HAN_API_SUPABASE_URL to the isolated Phase 2 loopback API')
}
if (!key.startsWith('sb_publishable_')) {
  throw new Error('Supply a local Supabase publishable key')
}
const mediaDb = process.env.HAN_MEDIA_DATABASE_URL ? new URL(process.env.HAN_MEDIA_DATABASE_URL) : undefined
if (mediaDb && (!['postgres:', 'postgresql:'].includes(mediaDb.protocol) ||
    mediaDb.hostname !== '127.0.0.1' || mediaDb.port !== '55342' || mediaDb.search || mediaDb.hash ||
    !mediaDb.username || !mediaDb.password || mediaDb.pathname !== '/postgres')) {
  throw new Error('Set HAN_MEDIA_DATABASE_URL to the restricted Phase 2 loopback login')
}
const sql = mediaDb ? postgres(mediaDb.href, { max: 2, connect_timeout: 5, idle_timeout: 5 }) : undefined
if (sql) {
  const [role] = await sql`select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication,
    pg_has_role(session_user, 'han_media_verifier', 'MEMBER') as media_member
    from pg_roles where rolname = session_user`
  if (!role?.media_member || role.rolsuper || role.rolbypassrls || role.rolcreaterole || role.rolcreatedb || role.rolreplication) {
    await sql.end({ timeout: 1 })
    throw new Error('Media verification requires an unprivileged login with han_media_verifier membership')
  }
}
const verify = sql ? mediaVerifier(sql, localScanner(process.env.HAN_CLAMSCAN_PATH), url.origin) : undefined
const driveDb = process.env.HAN_DRIVE_DATABASE_URL ? new URL(process.env.HAN_DRIVE_DATABASE_URL) : undefined
const driveSettings = [process.env.HAN_GOOGLE_CLIENT_ID, process.env.HAN_GOOGLE_CLIENT_SECRET,
  process.env.HAN_GOOGLE_REDIRECT_URI, process.env.HAN_CREDENTIAL_KEY_VERSION, process.env.HAN_CREDENTIAL_KEYS] as const
if (driveDb && (!['postgres:', 'postgresql:'].includes(driveDb.protocol) ||
    driveDb.hostname !== '127.0.0.1' || driveDb.port !== '55342' || driveDb.search || driveDb.hash ||
    !driveDb.username || !driveDb.password || driveDb.pathname !== '/postgres')) {
  throw new Error('Set HAN_DRIVE_DATABASE_URL to the restricted Phase 2 loopback login')
}
const driveSql = driveDb ? postgres(driveDb.href, { max: 2, connect_timeout: 5, idle_timeout: 5 }) : undefined
if (driveSql) {
  const [role] = await driveSql`select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication,
    pg_has_role(session_user, 'han_drive_service', 'MEMBER') as drive_member
    from pg_roles where rolname = session_user`
  if (!role?.drive_member || role.rolsuper || role.rolbypassrls || role.rolcreaterole || role.rolcreatedb || role.rolreplication) {
    await driveSql.end({ timeout: 1 })
    throw new Error('Drive operations require an unprivileged login with han_drive_service membership')
  }
}
function driveService() {
  const [clientId, clientSecret, redirectUri, version, keys] = driveSettings
  if (!driveSql || !clientId || !clientSecret || !redirectUri || !version || !keys) return undefined
  if (redirectUri !== 'http://127.0.0.1:8787/api/integrations/drive/callback') throw new Error('Unexpected local Drive redirect URI')
  return driveConnection(driveSql, new GoogleDrive({ clientId, clientSecret, redirectUri }),
    localCredentialVault(version, JSON.parse(keys)))
}
const aiKeys={openai:process.env.HAN_OPENAI_API_KEY,gemini:process.env.HAN_GEMINI_API_KEY,anthropic:process.env.HAN_ANTHROPIC_API_KEY}
const aiModels={openai:process.env.HAN_OPENAI_MODEL,gemini:process.env.HAN_GEMINI_MODEL,anthropic:process.env.HAN_ANTHROPIC_MODEL}
const aiRates={openai:rate('HAN_OPENAI_INPUT_USD_PER_MILLION','HAN_OPENAI_OUTPUT_USD_PER_MILLION'),
  gemini:rate('HAN_GEMINI_INPUT_USD_PER_MILLION','HAN_GEMINI_OUTPUT_USD_PER_MILLION'),
  anthropic:rate('HAN_ANTHROPIC_INPUT_USD_PER_MILLION','HAN_ANTHROPIC_OUTPUT_USD_PER_MILLION')}
function rate(inputName:string,outputName:string) {
  const input=process.env[inputName],output=process.env[outputName]
  if(!input&&!output)return undefined
  if(!input||!output||!/^\d{1,6}(?:\.\d{1,6})?$/.test(input)||!/^\d{1,6}(?:\.\d{1,6})?$/.test(output))
    throw new Error(`Configure both ${inputName} and ${outputName} as nonnegative USD per million tokens`)
  return {input,output}
}
const api = integrationApi(url.origin,key,undefined,verify,driveService(),{adapters:aiRegistry(aiKeys),models:aiModels,
  rates:Object.fromEntries(Object.entries(aiRates).filter((entry):entry is [string,{input:string;output:string}]=>Boolean(entry[1])))})
api.listen(8787, '127.0.0.1', () => {
  process.stdout.write(`HAN API listening on http://127.0.0.1:8787; live AI providers configured: ${[...Object.keys(aiModels)]
    .filter(provider=>Boolean(aiKeys[provider as keyof typeof aiKeys]&&aiModels[provider as keyof typeof aiModels])).join(', ')||'none'}\n`)
})
process.once('SIGINT', () => api.close())
process.once('SIGTERM', () => api.close())
api.once('close', () => { void Promise.all([sql?.end({ timeout: 5 }), driveSql?.end({ timeout: 5 })]) })
