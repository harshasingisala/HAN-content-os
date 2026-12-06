import { spawnSync } from 'node:child_process'
import { createHash, createHmac, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import postgres from 'postgres'

function target() {
  const db = new URL(process.env.HAN_TEST_DB_URL)
  const name = process.env.HAN_TEST_STACK
  const selected = {
    mega_phase2: { port: '55342', container: 'supabase_db_han_content_mega_phase2' },
    mega_phase2_clean: { port: '55352', container: 'supabase_db_han_content_mega_phase2_clean' },
    mega_phase2_audit: { port: '55442', container: 'supabase_db_han_content_phase2_audit_ec7a103' },
    phase25_upgrade: { port: '55462', container: 'supabase_db_han_content_phase25_upgrade' },
  }[name]
  if (!selected || !['postgresql:', 'postgres:'].includes(db.protocol) ||
      db.hostname !== '127.0.0.1' || db.port !== selected.port || db.pathname !== '/postgres') {
    throw new Error('Expected an isolated local Phase 2 database')
  }
  return { ...selected, db }
}

function docker(args, input) {
  const result = spawnSync('wsl.exe', ['-d', 'Ubuntu', '-e', 'docker', ...args], {
    input, encoding: 'utf8', timeout: 15000,
  })
  if (result.error || result.status !== 0) throw new Error('Local worker login provisioning failed')
  return result.stdout.trim()
}

function verifier(password) {
  const salt = randomBytes(18)
  const derived = pbkdf2Sync(password, salt, 4096, 32, 'sha256')
  const client = createHmac('sha256', derived).update('Client Key').digest()
  const stored = createHash('sha256').update(client).digest('base64')
  const server = createHmac('sha256', derived).update('Server Key').digest('base64')
  return 'SCRAM-SHA-256$4096:' + salt.toString('base64') + '$' + stored + ':' + server
}

export function provisionPhase2Worker({ name = 'han_worker_' + randomUUID().replaceAll('-', ''),
  password = randomBytes(24).toString('base64url'), role = 'han_worker' } = {}) {
  if (!['han_worker', 'han_media_verifier', 'han_drive_service', 'han_n8n_service'].includes(role) ||
      !/^han_worker_[a-z0-9_]{1,40}$/.test(name) || !/^[a-zA-Z0-9_-]{24,128}$/.test(password)) {
    throw new Error('Supply a valid local worker login and a strong base64url password')
  }
  const { port, container, db } = target()
  if (docker(['port', container, '5432']) !== '127.0.0.1:' + port) throw new Error('Unexpected local worker target')
  const psql = ['exec', '-i', container, 'psql', '-X', '-U', 'supabase_admin', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']
  docker(psql, "begin; create role " + name + " login noinherit nosuperuser nobypassrls password '" +
    verifier(password) + "'; grant " + role + ' to ' + name + ' with inherit false; commit;')
  db.username = name
  db.password = password
  const sql = postgres(db.href, { max: 1, connect_timeout: 5 })
  return { sql, async close() {
    await sql.end({ timeout: 5 })
    docker(psql, 'drop role ' + name + ';')
  } }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const selected = {
    worker: ['han_worker_dev', process.env.HAN_LOCAL_WORKER_PASSWORD, 'han_worker'],
    media: ['han_worker_media', process.env.HAN_LOCAL_MEDIA_PASSWORD, 'han_media_verifier'],
    drive: ['han_worker_drive', process.env.HAN_LOCAL_DRIVE_PASSWORD, 'han_drive_service'],
    n8n: ['han_worker_n8n', process.env.HAN_LOCAL_N8N_PASSWORD, 'han_n8n_service'],
  }[process.argv[2] ?? 'worker']
  if (!selected) throw new Error('Choose worker, media, drive, or n8n')
  const [name, password, role] = selected
  if (!password) throw new Error('Supply the local login password in the environment')
  const worker = provisionPhase2Worker({ name, password, role })
  await worker.sql.end()
  console.log('Created restricted login ' + name + ' on the verified Phase 2 database.')
}
