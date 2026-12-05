# Hosted Supabase Project Checkpoint

Checked on 2026-12-05 through the Supabase connection named `han calendar content`.

## Target identity

- Project reference: `ngwajtvbnxglaivwnzck`
- Project name: `han content calendar`
- Status: `ACTIVE_HEALTHY`
- Region: `ap-northeast-1`
- PostgreSQL: `17.12.0.002`
- Organization plan: Free

## Read-only baseline

- `public` application tables: 0
- recorded Supabase migrations: 0
- Auth users: 0
- Storage buckets: 0
- Storage objects: 0
- public RLS tables and policies: 0
- Storage object policies: 0
- Supabase security checks: completed with no findings at baseline
- Direct browser REST probe from this restricted development sandbox: failed before an HTTP response; MCP database access succeeds, but the browser API path is not verified

No application rows, identities, or Storage objects were present at the time of inspection. Supabase's current backup guide says Free plan database backups are not available for download. The connected Supabase tools provide no backup listing/export operation, and no independent restore target has been provisioned. This document records an inventory only; it is **not** a database backup or proof of recoverability.

## Change gate

No hosted schema changes have been applied. The database remains unchanged until a genuine, independently verifiable backup/recovery checkpoint is available. Do not reset, restore, or point local migration tooling at this hosted project. Continue schema and application work in isolated local environments. The browser configuration targets only this project reference, but the sandbox could not reach its REST API. Server-side privileged roles, admin identity, tenant authorization, and hosted workflows remain unverified.

## Configuration boundary

Use `VITE_SUPABASE_URL=https://ngwajtvbnxglaivwnzck.supabase.co`, `VITE_SUPABASE_PROJECT_REF=ngwajtvbnxglaivwnzck`, and that project's publishable key in an ignored local `.env.local`. Do not place the database password, service-role key, OAuth secrets, or provider keys in Vite variables, source files, logs, or Git. Provision an individual administrator through the trusted identity process before testing authenticated workflows. Public-key configuration alone is not a connected or authorized application session.

## Live verification still required

Backup/recovery, hosted migrations, Auth signup restrictions, administrator/MFA access, grants and RLS allow/deny behavior, Storage policies, and persisted application workflows must be rechecked after the change gate is satisfied. Social, Drive, AI-provider, and n8n live operations remain separate authorization-dependent checks.
