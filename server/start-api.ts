import { integrationApi } from './api.ts'
import { localScanner, mediaVerifier } from './media.ts'
import postgres from 'postgres'
import { localCredentialVault } from './credential-vault.ts'
import { driveConnection } from './drive-connection.ts'
import { GoogleDrive } from './drive.ts'
import { aiRegistry } from './ai.ts'

const url = new URL(process.env.HAN_API_SUPABASE_URL ?? '')
const key = process.env.HAN_API_SUPABASE_PUBLISHABLE_KEY ?? ''
const databasePort = new Map([
  ['http://127.0.0.1:55341', '55342'],
  ['http://127.0.0.1:55441', '55442'],
]).get(url.origin)
if (!databasePort || url.href !== url.origin + '/') {
  throw new Error('Set HAN_API_SUPABASE_URL to the isolated Phase 2 development or audit loopback API')
}
if (!key.startsWith('sb_publishable_')) {
  throw new Error('Supply a local Supabase publishable key')
}
const mediaDb = process.env.HAN_MEDIA_DATABASE_URL ? new URL(process.env.HAN_MEDIA_DATABASE_URL) : undefined
if (mediaDb && (!['postgres:', 'postgresql:'].includes(mediaDb.protocol) ||
    mediaDb.hostname !== '127.0.0.1' || mediaDb.port !== databasePort || mediaDb.search || mediaDb.hash ||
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
    driveDb.hostname !== '127.0.0.1' || driveDb.port !== databasePort || driveDb.search || driveDb.hash ||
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
const webhookDb=process.env.HAN_N8N_DATABASE_URL?new URL(process.env.HAN_N8N_DATABASE_URL):undefined
if(webhookDb&&(!['postgres:','postgresql:'].includes(webhookDb.protocol)||webhookDb.hostname!=='127.0.0.1'||webhookDb.port!==databasePort||
  webhookDb.search||webhookDb.hash||!webhookDb.username||!webhookDb.password||webhookDb.pathname!=='/postgres'))
  throw new Error('Set HAN_N8N_DATABASE_URL to the restricted isolated Phase 2 webhook activation login')
const webhookSql=webhookDb?postgres(webhookDb.href,{max:2,connect_timeout:5,idle_timeout:5}):undefined
if(webhookSql){
  const [role]=await webhookSql`select rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,rolreplication,
    pg_has_role(session_user,'han_n8n_service','MEMBER') as webhook_member from pg_roles where rolname=session_user`
  if(!role?.webhook_member||role.rolsuper||role.rolbypassrls||role.rolcreaterole||role.rolcreatedb||role.rolreplication){
    await webhookSql.end({timeout:1});throw new Error('Webhook activation requires an unprivileged login with han_n8n_service membership')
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
const webhookKey=process.env.HAN_WEBHOOK_SIGNING_KEY
const webhookHosts=(process.env.HAN_WEBHOOK_ALLOWED_HOSTS??'').split(',').map(host=>host.trim().toLowerCase()).filter(Boolean)
let webhook: {secret:Buffer;allowedHosts:string[]}|undefined
if(webhookKey||webhookHosts.length){
  const secret=Buffer.from(webhookKey??'','base64')
  if(!webhookKey||secret.length!==32||secret.toString('base64')!==webhookKey||!webhookHosts.length||webhookHosts.some(host=>!/^([a-z0-9-]+\.)*[a-z0-9-]+$/.test(host)))
    throw new Error('Configure a base64 32-byte webhook signing key and exact allowed hostnames together')
  webhook={secret,allowedHosts:webhookHosts}
}
function rate(inputName:string,outputName:string) {
  const input=process.env[inputName],output=process.env[outputName]
  if(!input&&!output)return undefined
  if(!input||!output||!/^\d{1,6}(?:\.\d{1,6})?$/.test(input)||!/^\d{1,6}(?:\.\d{1,6})?$/.test(output))
    throw new Error(`Configure both ${inputName} and ${outputName} as nonnegative USD per million tokens`)
  return {input,output}
}
const api = integrationApi(url.origin,key,undefined,verify,driveService(),{adapters:aiRegistry(aiKeys),models:aiModels,
  rates:Object.fromEntries(Object.entries(aiRates).filter((entry):entry is [string,{input:string;output:string}]=>Boolean(entry[1])))},webhook&&webhookSql?{
    secret:webhook.secret,allowedHosts:webhook.allowedHosts,activate:async input=>{
      if(!webhookSql)throw new Error('Restricted webhook database login unavailable')
      await webhookSql.begin(async transaction=>{
        await transaction.unsafe('set local role han_n8n_service')
        await transaction.unsafe('select han_jobs.activate_n8n_webhook($1,$2,$3,$4,$5)',
          [input.organizationId,input.clientId,input.connectionId,input.actorId,input.aal])
      })
    }}:undefined)
api.listen(8787, '127.0.0.1', () => {
  process.stdout.write(`HAN API listening on http://127.0.0.1:8787; live AI providers configured: ${[...Object.keys(aiModels)]
    .filter(provider=>Boolean(aiKeys[provider as keyof typeof aiKeys]&&aiModels[provider as keyof typeof aiModels])).join(', ')||'none'}\n`)
})
process.once('SIGINT', () => api.close())
process.once('SIGTERM', () => api.close())
api.once('close', () => { void Promise.all([sql?.end({ timeout: 5 }), driveSql?.end({ timeout: 5 }),webhookSql?.end({timeout:5})]) })
