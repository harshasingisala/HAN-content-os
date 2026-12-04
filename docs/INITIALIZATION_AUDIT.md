# Initialization audit

## 1. Repository inventory and preservation

On 2026-12-04, `dir /a` showed zero entries other than dot and parent. `rg --files --hidden` returned no files. Git initially discovered an ancestor repository at the Windows profile and could not change into its work tree. A read-only path-scoped query found no indexed files for this workspace and an unborn main branch in the ancestor. The owner then authorized a new local repository. `git init --initial-branch=main .` succeeded in the workspace. No commit or remote was created.

No existing source, manifests, lockfiles, environment templates, local schema, RLS, buckets, generated types, tests, CI, deployment or data files were available. Preserve any externally held code, IDs, assets, database records, audit history and production dependencies until ownership and recovery are verified. The two supplied source documents are archived unchanged.

## 2. Architecture and environment

The blueprint specifies React, Vite, TypeScript, Supabase, Vercel, Drive and n8n. The workspace provides no evidence of an implemented stack or Vercel/n8n deployment. Supabase lists an active Seoul project called HAN-OS. Read-only metadata returned zero public tables, migrations and Edge Functions. Application ownership, Auth, Storage, private schemas, backups, live consumers and provider integrations remain unverified. Existing projects were left intact. The owner authorized a separate development project. Supabase rejected creation of HAN Content OS Dev in Mumbai at the two-active-free-project limit. [Architecture](ARCHITECTURE.md)

## 3. PRD coverage

| PDF | Evidence and gap |
| --- | --- |
| §§4, 6.1, 12 | No provisioned admin flow, membership, client scoping or policy tests verified. Establish them first. |
| §§6.2–6.4 | No campaign, content, asset, task, review, audit or calendar workflow verified. Exercise one complete flow. |
| §§5, 6.3–6.5 | No Drive, resumable upload, library, manual tracker or durable provider jobs verified. Add manual operations before platform integration. |
| §§6.6, 11 | No metrics, freshness, historical snapshots or source coverage verified. Introduce versioned definitions and one measured source. |
| §§6.7–6.8, 11 | No CRM, transaction ledger, attribution or reporting verified. Reconcile source transactions before attribution. |
| §§7–8, 12–15 | No accessibility, backups, recovery, portability, observability or test evidence. Establish gates and extend coverage with each feature. |

No broken features were reproducible because there was no application baseline to run.

## 4. Risk assessment

| Priority | Risk | Control and evidence |
| --- | --- | --- |
| Critical | Cross-tenant access in API, object store, jobs and exports | Compound tenant relationships, explicit grants and RLS, private objects and deny tests with disjoint same-org admins. |
| Critical | Mutation of unrelated live data or unrecoverable migration | Confirm environment ownership, verify backup, rehearse upgrade and recovery, and obtain production approval. |
| High | Database backups omit original media or Drive loses access | Separate backup inventory, checksums and representative media restore. |
| High | Admin and provider secrets leak | MFA, server-only credentials, redacted logs, encryption and a revocation drill. |
| High | Slow calendar and large uploads | Bounded tenant/date queries and indexes, direct uploads, measured query plans and representative volume tests. |
| High | Provider retries duplicate work, metrics or revenue are overstated | Durable idempotency, reconciliation, source freshness and versioned calculations. |

## 5. Roadmap and 6. first vertical slice

[Dependencies and acceptance criteria](ROADMAP.md) cover identity and isolation, one complete calendar workflow, expanded manual operations, provider publishing and analytics, CRM and revenue, then intelligence.

## 7. Expected files and migrations for the first slice

These are proposed paths for the new repository, using npm as the proposed package manager.

- App/build: `package.json`, `package-lock.json`, `.gitignore`, `.env.example`, `index.html`, `tsconfig.json`, `vite.config.ts`, `eslint.config.js`, `playwright.config.ts`, `.github/workflows/ci.yml`.
- UI, services and data: `src/main.tsx`, `src/App.tsx`, `src/styles.css`, `src/lib/supabase.ts`, `src/lib/database.types.ts`, `src/features/auth/SignIn.tsx`, `src/features/clients/ClientSetup.tsx`, `src/features/content/ContentWorkflow.tsx`, `src/features/content/content-service.ts`, `src/features/content/content-schema.ts`, `src/features/assets/asset-service.ts`, `src/features/calendar/ClientCalendar.tsx`.
- Verification: `supabase/config.toml`, `supabase/seed.sql` with synthetic fixtures, `supabase/tests/tenant_isolation.test.sql`, `supabase/tests/content_workflow.test.sql`, `src/features/content/content-schema.test.ts`, `tests/e2e/content-workflow.spec.ts`.
- Documentation: `README.md`, `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/SECURITY.md`, `docs/IMPLEMENTATION_STATUS.md`, `docs/CHANGELOG.md`, `docs/OPERATIONS_RUNBOOK.md`, and the affected ADRs.

| Expected path under supabase/migrations | Scope |
| --- | --- |
| `<timestamp>_identity_and_tenant_access.sql` | Organizations, memberships, client access, grants and RLS. |
| `<timestamp>_content_workflow_and_audit.sql` | Campaign, content revisions, directory, tasks, approvals, audit, safe transitions and calendar indexes. |
| `<timestamp>_private_content_assets.sql` | Private bucket, tenant policies, asset metadata and checksums. |

Generate timestamps with the Supabase CLI. No migrations were created/applied during initialization. There were no app commands to run. Once available, verify lockfile install, lint, typecheck, unit/build, clean migration plus upgrade, grants/RLS/Storage integration, browser workflow, staging smoke and isolated restore. Record actual outcomes in implementation status.
