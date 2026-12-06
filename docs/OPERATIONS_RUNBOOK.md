# Operations runbook

## Phase 2 local services

For an audit run, verify the existing audit project identity and loopback bindings, then load `mega_phase2_audit` through `scripts/use-local-supabase.ps1`. Configure Vite and the trusted API with the resulting local publishable key and URL on port 55441. Optional restricted API logins must target the paired audit Postgres port 55442. Check `GET /api/health` for process liveness and use an authenticated scoped API request to verify the dependency.

Use `scripts/start-mega-phase2-supabase.ps1` with `dev`, `clean`, or `restore` from the repository root. The script refuses pre-existing targets and checks the isolated project identity and loopback ports. Use the Phase 2 profile in the local status loader to populate development test settings. Keep WSL awake while the browser tests run.

Run `npm run dev:api` with the Phase 2 service URL and publishable key configured through `.env.example`. Vite forwards `/api` requests to loopback port 8787. For deployment, route the same-origin `/api` prefix to the trusted API so bearer tokens are not sent cross-origin. To run the worker, provision a separate local login through `scripts/phase2-worker-login.mjs` with an explicitly supplied local password, and set `HAN_WORKER_DATABASE_URL` for that login before `npm run dev:worker`. Keep the database password in the local environment. The worker role has no direct privileges on credential rows.

For the Phase 2 restore rehearsal, use two empty targets and run `scripts/test-local-recovery.ps1 -Stack mega_phase2`. Keep workers stopped during restore and review outstanding jobs before resuming execution. Store database dumps and the media manifest separately. Reauthorize connections after recovery until independent encrypted credential/key recovery is verified.

For n8n delivery, provision the separate activation login with `HAN_LOCAL_N8N_PASSWORD`, set `HAN_N8N_DATABASE_URL` only for the trusted API, and configure the same random base64 32-byte `HAN_WEBHOOK_SIGNING_KEY` in the API and worker environments. Set exact DNS hostnames in `HAN_WEBHOOK_ALLOWED_HOSTS`. Configure an HTTPS webhook in the Integrations screen and activate it only after the signed challenge response succeeds. Use `scripts/phase2-worker-login.mjs n8n` only against the verified isolated Phase 2 stack; never put its password in the browser or source control.

### Drive and media

Provision the local Drive and media-verification logins with `scripts/phase2-worker-login.mjs drive` and `scripts/phase2-worker-login.mjs media`. Supply their separate passwords through the local environment. See [Drive setup](INTEGRATIONS.md#google-drive-v3) and `.env.example` for server parameters. Configure `HAN_CLAMSCAN_PATH` to an installed, updated ClamAV scanner. Without it, stored-byte checks still run and the scan is recorded as unavailable. Detected malware blocks subsequent authenticated Storage reads. Previously issued signed links can remain valid until they expire.

Phase 2 local stacks allow private MP4s up to 50 MiB. Images retain their 20 MiB limit. Uploads over 6 MiB use Supabase TUS. To recover an interruption, select the same file on the same editable revision. To discard an incomplete reservation, use the Asset Library. Cleanup leaves an auditable reservation record and never targets ready objects. Use the Asset Library manifest to inventory object keys, checksums and Drive references alongside an independent media copy. [Supabase resumable uploads](https://supabase.com/docs/guides/storage/uploads/resumable-uploads)

Use [local setup and verification](TESTING.md) for Phase 1. The [database and media recovery drill](RECOVERY_TEST_LOCAL.md) exercised a separate loopback stack. Hosted promotion requires its own evidence.

Before promotion identify owner, Git revision, backend project and frontend environment. Keep separate credentials and data for development, staging and production.

1. Verify database backup/restore point, review schema compatibility and migration impact, rehearse on representative staging data and obtain production approval. Record preflight counts and integrity checks privately.
2. Apply reviewed versioned migrations and deploy compatible code. Verify workflow, isolation, record counts and audit state. Pause on failed verification and follow the documented rollback or forward repair plan.
3. Restore a backup to an isolated target. Restore media separately, validate counts, links and checksums, and measure actual recovery gap/time. Initial database RPO ≤24h and core RTO ≤8h are targets pending validation.
4. On compromise, preserve evidence, restrict affected access, revoke sessions and provider tokens, rotate secrets and verify recovery. Define severity, owner, escalation and communications before production.

Track request/job IDs, failure rates, retry age, provider freshness, unusual export volume and backup failures. Confirm backup retention, media copy destination and alert ownership before production.
