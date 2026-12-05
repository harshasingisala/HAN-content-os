# Phase 1 testing

## CRM verification

CRM CSV parsing unit tests cover quoted commas/newlines, CRLF, normalization, invalid contacts, malformed headers, byte/row limits and duplicate keys. Web intake key generation and exact raw-body HMAC signing have unit tests. Database contract tests cover tenant isolation, campaign linkage, activity completion, configurable stages, atomic imports, duplicate overrides, signed intake, replay idempotency, touchpoint persistence, revocation and rollback. They could not run because WSL returns `Wsl/E_ACCESSDENIED`; the signed-intake migration is unapplied. No hosted or public live intake was tested.

Campaign tracking adds a local contract for public redirect resolution, raw daily visit counts, tenant isolation and paused-link denial. QR encoding tests cover the supported payload size, matrix shape and quiet-zone SVG. The database contract and scan validation on a device have not run; public link sharing requires a deployed HTTPS host and SPA route fallback.

Signed-intake duplicate candidates have a database contract for same-person review persistence and cross-tenant denial. Review decisions are append-only; neither candidate record is merged or deleted. This migration and contract have not run locally while WSL access is denied.

## Finance verification

Unit tests cover exact six-decimal parsing/formatting, bounded CSV validation, external-reference requirements, all five attribution methods, exact micro-unit allocations and preservation of unattributed balances. The local database integration contract covers refund caps, adjustment math, currency isolation, duplicate preview, atomic/idempotent import, matched and mismatched reconciliation history, tenant denial and text-safe summary values. It has not run because WSL access is denied; the finance migration remains unapplied. Hosted or live financial sources were not connected.

## AI verification

Mocked provider contract tests cover fixed official hosts, server-side authorization headers, provider-specific structured output requests, response parsing, normalized usage, rate-limit classification, explicit-key requirements, JSON Schema checks and exact configured-rate cost arithmetic. Citation unit tests reject missing or out-of-scope observation IDs. Local database integration contracts cover scoped persisted drafts, pending review, accept/reject transitions, audit persistence, exact analytics observation links and cross-tenant denial. Those database tests have not run because WSL access is denied; AI and evidence migrations are unapplied. No live AI keys were configured or real model calls made.

## Report verification

Unit tests cover nested snapshot CSV flattening, quotation, spreadsheet-formula prefixing and explicit not-calculated values. The local database integration contract snapshots synthetic client finance records, confirms client timezone and missing analytics remain empty (not zero), verifies no attribution is claimed without a saved run, and checks export auditing and cross-tenant denial. The integration contract has not run; the reporting migration is unapplied while WSL access is denied. CSV and print-to-PDF code are local only; browser PDF output has not been verified.

## Automation verification

Unit contracts cover HTTPS and exact host allowlisting, authenticated request signatures, timestamp/replay checks, signed challenge/response, stable delivery idempotency, transient retry classification and permanent failures using mocked HTTP. The migration gates fan-out behind an explicitly verified connection and stores delivery attempts privately. Local database/outbox worker integration and live n8n delivery have not run; the migration is unapplied while WSL access is denied.

## Command Center verification

The dashboard queries client-filtered database records for counts, approval work, scheduled/failing publication records, overdue follow-ups, analytics freshness and integration status. UI logic typechecks and builds; persisted rendering against local Supabase and Chromium verification are pending because WSL access is denied.

The reference-driven calendar joins scoped content, publication variants and social accounts, and filters on real campaign/platform data. Month/week/day interaction, timezone rendering, theme persistence and responsive navigation build and lint successfully. Database-backed rendering and Chromium screenshot comparison remain blocked by WSL access denial.

## AI brand guidance verification

The AI integration contract now saves successive client-specific guideline versions, denies an outsider save, verifies the saved versions cannot be edited or deleted, checks that the trusted API selects the latest saved version, and confirms the resulting draft references that persisted version. Its provider response is synthetic and used only inside this isolated test contract. This migration and database contract have not run because local Supabase is unavailable; it is not evidence of hosted persistence or a live AI connection.

Current credential-independent checks for this increment: lint, typecheck, unit tests (44 passed), production build, and Node syntax validation of the expanded integration contract passed. The integration contract and migration remain blocked until an isolated local database is available.

## AI provider readiness and health verification

Unit contracts exercise model metadata GETs against fixed provider hosts, server-only authorization headers, success parsing, invalid responses, rejected credentials, missing models, rate limiting, upstream failure and transport failure. The API integration contract checks configured/unconfigured status and denies cross-tenant checks before provider transport. The added provider status remains a runtime response, not a persisted health history; no live provider was contacted. Generation continues to record the selected server model, usage, optional exact rates and the content draft's exact brand-guideline version.

## Publishing delivery history

The publishing integration contract now verifies scoped history for queued jobs, persisted rate-limited retry and due time, subsequent provider-confirmed success, ambiguous outcomes and cross-tenant denial. It also constrains the RPC's returned fields so restricted credentials, fences and payloads are not exposed. The browser contract checks the empty state alongside manual publication. These database/browser contracts cannot run while local Supabase is unavailable. The history RPC reads restricted `han_jobs` tables through a security-definer boundary and grants only authenticated execution; the new migration has not been applied to any database.

## CRM to revenue intelligence

The report integration contract creates a campaign lead, converts it, records an attributed client sale and campaign cost plus an unlinked sale, runs a persisted attribution snapshot and verifies version 2's cohort conversion rate, campaign ROI, exact currency strings and explicit unattributed allocation. It also denies cross-tenant report creation. Browser coverage follows a lead through assignment, sale, cost, attribution, Command Center and report views; CSV tests flatten the new sections. Database/browser contracts require the unavailable isolated Supabase runtime; migration `20261205190000` has not been applied to a database.

## Publication-linked analytics

The integration contract records a manual metric only against a provider-confirmed publication, verifies retry idempotency and publication-scoped aggregation, rejects an uncertain publication and denies cross-tenant recording. The browser workflow uses its manually confirmed post as the selected analytics dimension. These database/browser contracts require the disposable local Supabase runtime; the migration has not been applied to any database.

## CRM lead assignments

The integration contract checks the client-access directory, owner/admin assignability, append-only assignment and unassignment history, idempotent same-assignee updates, invalid/inactive target rejection and cross-tenant denial. The browser workflow assigns a created lead and checks that its history appears. These persistence checks require the unavailable isolated database runtime; no hosted database changes were made.

## Analytics verification

Earlier on 2026-12-05, the analytics migration chain through `20261204190333` applied to the isolated Phase 2 stack, and eight serialized integration tests plus the persisted-measurement Chromium workflow passed. A follow-up client-timezone migration (`20261204191203`) was added after the UTC/local-date boundary was reproduced. In this session, lint, typecheck, build, and all 17 unit tests pass, including the timezone-boundary unit case. The migration and database-backed integration/browser checks are currently blocked: even `wsl --list --verbose` returns `Wsl/E_ACCESSDENIED`, so the guarded stack script refuses to query or modify Docker. The new migration has not been applied. The eight prior integration passes do not verify this new migration. Provider HTTP tests use mocked responses only; live credentials and collection were not tested.

## Manual and automatic publishing verification

On 2026-12-04, the 11 unit tests, lint, typecheck and production build passed. Six isolated local integration tests passed, including exact variant approval, stale revision denial, unauthorized client denial, idempotent manual confirmation, restricted worker delivery, one confirmed LinkedIn fixture post and one ambiguous Facebook fixture response. Two Chromium scenarios passed, including the persisted manual publication workflow. Fixtures use synthetic accounts and transport responses; no social connection or real post was created. The publishing migrations were applied to the populated local `mega_phase2` database. No hosted target was linked or modified.

## Mega Phase 2 foundation verification

On 2026-12-04, all four Phase 1 migrations and both Phase 1 integration and Chromium scenarios passed on the isolated Phase 2 development stack before upgrade. A repeat Chromium run passed with WSL kept awake after the first run lost its loopback connection. After applying the foundation migration to the populated development stack, lint, typecheck, build, five unit tests, three integration tests, and two Chromium tests passed. The new integration test exercises the trusted API, tenant denials, a restricted worker login, idempotency, and stale-fence rejection. The migration also applied on two empty Phase 2 stacks. Local security advisors reported no warnings on development and clean-install targets. The npm audit endpoint was unreachable in the sandbox.

## Drive and private media verification

The media migration chain applied both to the populated development database and to a new database at loopback port 55372. Security advisors reported no warnings on either. Local integration uses a fixture HTTP transport for Drive and a fixture malware verdict for quarantine. The browser scenario uploads a 21 MiB synthetic MP4 through the resumable endpoint. Production dependency audit passed after upgrading Zod. Live Google operations and a local ClamAV scan require configured provider access and a scanner respectively.

Tested on Node 24.18.0, npm 11.16.0, Supabase CLI 3.4.0 and Docker 29.1.3 under Windows/WSL Ubuntu. The CLI help showed `db push` is local by default and `migration new` is local only. No project was linked.

## WSL setup

From the repository root in WSL Ubuntu, use Linux Node with the pinned project dependency or extract the exact Linux CLI npm archive. The second route was tested on this Windows host:

```bash
mkdir -p .recovery/cli
curl -fsSL https://registry.npmjs.org/@supabase/cli-linux-x64/-/cli-linux-x64-3.4.0.tgz | tar -xz -C .recovery/cli
docker network create -o com.docker.network.bridge.host_binding_ipv4=127.0.0.1 han-content-local-loopback
DO_NOT_TRACK=1 SUPABASE_TELEMETRY_DISABLED=1 .recovery/cli/package/bin/supabase start --network-id han-content-local-loopback
```

Create the bridge only if it does not exist. Inspect Docker port bindings before using the stack. Source ports are 55321 (HTTP) and 55322 (Postgres). Keep an Ubuntu terminal open while running Windows-side tests. On the tested machine, letting WSL go idle interrupted the API connection during a repeat browser run. From PowerShell set `$env:HAN_SUPABASE_CLI_IN_WSL='1'` before dot sourcing the status loader below. The loader reads local keys without printing them. To persist browser settings across terminals, copy only the API URL and publishable key into ignored `.env.local`.

```powershell
npm ci
npm exec -- playwright install chromium
npm run lint
npm run typecheck
npm test
npm run build
. ./scripts/use-local-supabase.ps1
npm run test:integration
npm run test:e2e
```

## Observed results

| Check | Result |
| --- | --- |
| Lint, TypeScript, production build | Passed |
| Unit tests | 3 passed covering UTC/client boundaries, DST ambiguity and image validation |
| Integration tests | 2 passed covering real Auth and disabled signup, scoped reads and writes under PostgREST and direct SQL, same-org and cross-org Storage denials, revoked membership, audit, file validation, stale review and MFA |
| Chromium | 2 passed: persisted workspace-to-calendar workflow and mobile denial for an authenticated user without membership |
| Migrations | Base migrations applied on an empty stack; MFA migration applied as a local upgrade; all four applied cleanly to the independent restore stack |
| Local restore | Passed relational and media checks; [recovery evidence](RECOVERY_TEST_LOCAL.md) |

Tests create unique synthetic data and leave it in this isolated development environment. The recovery script deliberately refuses a populated restore target. Hosted staging, production and other browsers were outside this run.

## 2026-12-05 hosted configuration sprint

- Read-only Supabase MCP connection to the user-authorized project succeeded. Inventory confirmed no application migrations, public tables, Auth users, Storage buckets or objects. Security checks completed with no findings on the empty baseline.
- Direct REST request from the restricted Windows sandbox failed before an HTTP response; application-level hosted persistence is not verified.
- Hosted migrations were not applied. The organization is on the Free plan, for which Supabase's current backup guidance says downloadable daily database backups are unavailable; no separate restorable checkpoint/export was available through the connected tools.
- Exact-project endpoint allowlist tests pass. `npm run lint`, `npm run typecheck`, `npm test` (41 tests), and `npm run build` pass. The production build reports the existing chunk-size warning.
- Docker/WSL checks remain blocked by `Wsl/E_ACCESSDENIED`; Phase 2 local API ports 55341 and 55351 were not listening. No database reset or hosted write was attempted.

## CRM import duplicate association increment

- Added normalized email/phone duplicate matching coverage; current unit suite passes 42 tests.
- Added an isolated database integration contract for same-batch duplicate linkage, audited follow-up decision, ambiguous match rejection and atomic rollback. It was not run because the Phase 2 database runtime is unavailable.
- Added versioned migration `20261205140000_mega_phase2_crm_import_duplicate_association.sql`. It replaces the tenant-scoped import function and does not drop tables, records, or audit history. SQL execution and tenant/RLS database contracts remain pending isolated runtime access.
- `npm run lint`, `npm run typecheck`, and `npm run build` pass. The build retains existing dependency annotation and chunk-size warnings.

## Same-origin trusted API routing increment

- AI Studio requests now target a validated same-origin API path; Vite proxies `/api` to the trusted local API. Static route tests reject external hosts, URL credentials, and non-API paths before any session bearer token is sent.
- Unit tests pass (43 total); lint, typecheck, and production build pass. No production reverse proxy or live AI provider was available to verify end-to-end delivery.

## AI provider readiness increment

- The new `/api/ai/capabilities` route verifies the caller session and client access before returning only configured/not-configured booleans. Provider readiness requires both a server adapter and selected model.
- Added unit coverage for readiness and a local integration contract for authenticated status, cross-tenant denial, and unauthenticated denial. The integration contract is not run until the isolated database is available.
- `npm run lint`, `npm run typecheck`, `npm test` (44 tests), and `npm run build` pass; production dependency annotation and bundle-size warnings remain.

## CRM-to-revenue reporting increment

- Added a database integration contract covering a converted campaign lead, exact-decimal sales and campaign cost, last-touch allocations, explicit unattributed sales, client-safe report snapshot content, and cross-tenant report/export denial. Added a browser workflow from lead assignment through sale/cost entry, attribution, conversion, Command Center and campaign report.
- Added content-level persistence to the existing attribution allocation model using each lead touchpoint's UTM content label. The integration contract asserts the exact content allocation; the browser workflow checks the report section. Campaign-only cost records are not used to infer content-level ROI.
- Database integration and Chromium checks remain pending because WSL returns `Wsl/E_ACCESSDENIED`; migrations `20261205190000_mega_phase2_revenue_intelligence_reports.sql` and `20261205200000_mega_phase2_content_attribution.sql` have not been applied to any database.
- `npm run lint`, `npm run typecheck`, `npm test` (46 tests), `npm run build`, `node --check` for the integration/browser tests and `git diff --check` pass. Build retains existing dependency annotation and bundle-size warnings. No hosted database changes or provider requests were made.
