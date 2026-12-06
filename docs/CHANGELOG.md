# Changelog

## 2026-12-06 · Local execution and browser regression

- Connected the local frontend and trusted API to the migrated Phase 2 audit stack. Added a local API liveness endpoint.
- Fixed calendar date windows and mobile views, workspace-local CRM follow-ups, analytics filter feedback, mobile dialog keyboard behavior, form labels and responsive table and report layouts.
- Lazy-loaded eight feature modules, reducing minified main JS from 541.30 kB to approximately 431 kB.
- Added desktop and mobile workflow regression coverage. See the [execution report](../HAN_CONTENT_OS_MEGA_EXECUTION_REPORT.md) for results and remaining release gates.

## 2026-12-05 · Mega Phase 2 release candidate audit

- Applied all 45 tracked migrations in order to isolated local Supabase project `han_content_phase2_audit_ec7a103` (loopback ports 55441/55442); no hosted database or existing local stack was changed.
- Fixed SQL failures found during disposable application: finance expression/row handling, automation composite FK, signed-intake variable/row handling, CRM assignee query ordering, report JSON syntax, attribution constraint reference, RPC execution boundaries, analytics rollups, campaign link validation and client-local analytics date validation.
- Full isolated database/Auth contracts pass 16/16; unit tests pass 46/46; Chromium tests pass 3/3. Lint, typecheck, production build and Postgres/Supabase advisors pass. Schema lint has an unused-variable warning; main JS bundle remains above the 500 kB warning threshold.
- Corrected a publishing test fixture that selected publication date before worker confirmation, and aligned the calendar empty-state E2E assertion with the actual selected-day empty state.
- Added [Mega Phase 2 release audit](../MEGA_PHASE_2_RELEASE_AUDIT.md) and reconciled [pending verification](PENDING_VERIFICATION.md). No Phase 2 backup or restore is claimed; hosted recovery, migrations and live provider verification remain release blockers.

## 2026-12-05 · CRM to revenue reporting

- Report snapshots now include client-local lead cohorts and conversion rates by campaign, and campaign ROI by currency using the selected attribution run, campaign-tagged client sales and campaign-tagged costs. Saved snapshots retain calculation version 2; existing snapshots remain readable.
- Reports disclose the cohort window, omitted unassigned costs, missing attribution runs and the separation between client revenue and HAN Media Factory service revenue. CSV export includes the new structured sections.
- Command Center now shows converted leads and current-month client sales, costs and attributed/unattributed amounts from persisted ledger summaries. CRM lead details now show attribution touchpoints, UTMs, linked client transactions and assignment/stage history.
- Migration `20261205190000_mega_phase2_revenue_intelligence_reports.sql` and its database/browser contracts await isolated database verification; no hosted database was changed.

## 2026-12-05 · Content-level revenue attribution

- New attribution runs now preserve the UTM content label on each exact-decimal allocation, in addition to its campaign. Historical allocation rows remain intact and are labeled as content not identified in new report views.
- Report snapshots add content-level allocated revenue by currency and campaign. Content-level ROI stays unavailable because marketing costs are stored at campaign scope only.
- Migration `20261205200000_mega_phase2_content_attribution.sql`, SQL execution and database/browser contracts await disposable database verification; no hosted database was changed.

## 2026-12-05 · Audited CRM lead assignment

- Added a client-scoped directory of active owners and administrators with access to the selected workspace, and working lead assignment/unassignment controls.
- Assignment changes are transactionally stored in append-only history, activity audit and the outbox. The server rechecks client membership and rejects inaccessible or inactive assignees; repeated assignments are idempotent.
- Migration `20261205180000_mega_phase2_crm_assignments.sql` and database/browser contracts remain pending isolated database verification.

## 2026-12-05 · Publication-linked analytics

- Manual analytics can now attach an immutable measurement to one confirmed publication destination, and analytics aggregation can scope to that exact publication ID. Account-wide provider metrics remain account-scoped.
- Added tenant-composite publication references, idempotency validation, an append-only audited recording RPC and analytics UI selection limited to confirmed publications. AI evidence context retains the publication reference.
- Migration `20261205170000_mega_phase2_publication_analytics.sql` and its database/browser contracts await isolated database verification; no hosted database was changed.

## 2026-12-05 · Visible publishing job and attempt history

- Added an authenticated client-scoped RPC that exposes automatic publication job status, attempt count, retry due time and safe result codes without granting direct access to restricted worker tables.
- Added the Publishing workspace view for queued/running/retrying/succeeded/blocked/dead delivery, retained attempts and explicit reconciliation guidance when provider outcomes are uncertain. Manual publishing continues to show only its real database state.
- Added contract assertions for queued, confirmed and uncertain jobs plus cross-tenant denial. Migration `20261205160000_mega_phase2_publication_delivery_history.sql` and the database/browser contracts remain pending isolated runtime verification.

## 2026-12-05 · Explicit AI model-access checks

- AI provider readiness now reports configured model names, whether exact cost rates are available, and a distinct `configured_unverified` state without exposing secret values.
- Added explicit authenticated model-metadata checks against fixed OpenAI, Gemini and Anthropic HTTPS hosts. The Studio distinguishes model access from generation permission and reports configuration, credentials, model, rate-limit and upstream failures without claiming generation success.
- Added mocked transport contracts for fixed-host checks and failure classification, plus tenant-denial coverage. No live provider request has been made; AI provider environment secrets/models remain external configuration dependencies.

## 2026-12-05 · Versioned AI client brand guidance

- Added client-scoped append-only brand guideline versions with audited saves and transactional outbox events. AI Content Studio can view the current guidance and save a new version.
- Trusted content-draft generation now reads the latest authorized version server-side, treats it as reference data, and persists the exact version with each generated draft. No client-supplied guidance text is accepted by the generation endpoint.
- Added tenant denial and fixture-transport integration coverage. The migration remains unapplied and this database contract remains blocked while local Supabase is unavailable; AI provider transport in this contract is mocked and does not verify a live provider.

## 2026-12-05 · Authorized hosted project boundary

- Inventoried only Supabase project `ngwajtvbnxglaivwnzck` through its authorized connector. It is healthy and empty of application migrations, public tables, Auth users, buckets and objects; no hosted schema changes were made.
- Added a browser URL allowlist for loopback development or the exact HTTPS Supabase hostname identified by `VITE_SUPABASE_PROJECT_REF`, with unit coverage for lookalike and unauthorized hosts.
- Configured ignored `.env.local` with the authorized project's URL/reference and publishable key; no database password or server credential was written.
- Hosted DDL remains gated because the organization is on Free, a restorable backup/export could not be obtained, and the direct REST probe from this sandbox failed before an HTTP response. See [hosted checkpoint](HOSTED_PROJECT_CHECKPOINT.md).

## 2026-12-05 · CRM reviewed-import duplicate association

- Reviewed CSV duplicate rows now persist a server-validated `duplicate_of` relationship; imported candidates enter the same audit-backed review queue as website-intake leads, without merging records.
- The migration rejects ambiguous matches and rolls the full import back rather than linking a candidate arbitrarily. Unit coverage covers normalized email/phone detection; the tenant-scoped database contract covers same-batch linkage, audit decisions, ambiguous rejection and transaction rollback.
- The new migration is versioned but remains unapplied until a database runtime is available for SQL contract verification.

## 2026-12-05 · Same-origin AI API routing

- Removed the AI Studio's hard-coded localhost API target. AI requests now use a validated same-origin `/api/ai/...` path so the authenticated session stays on the application origin and can reach a deployed trusted API.
- Vite proxies the complete `/api` prefix to the local API during development. Added tests that reject cross-origin and non-API targets. Live AI still requires server provider configuration.
- Added an authenticated, tenant-checked AI capability endpoint. The Studio now shows configured providers and disables providers awaiting server credentials/model selection without returning secret configuration.

## 2026-12-05 · Reference-driven calendar experience

- Reworked the persisted calendar to show both content records and platform publication records with real status labels, client-timezone dates, campaign/platform filters, month/week/day views, and direct content navigation.
- Added a persisted light/dark preference, monochrome editorial component tokens, responsive bottom navigation with a functional More sheet, reduced-motion handling, and a touch-friendly mobile calendar agenda.
- Calendar browser comparison remains unverified because local Supabase access is blocked; no fixture metrics are presented as production data.

## 2026-12-05 · Command Center drill-downs

- Added persisted AI review counts and the latest saved report to the workspace overview, with direct navigation into those modules.
- The workspace shell now selects only active administrator memberships.
- Database-backed rendering and browser verification remain blocked by WSL access denial.

## 2026-12-05 · CRM duplicate review

- Added append-only, client-scoped review decisions for signed-intake duplicate candidates. Staff can mark records as the same person or distinct people without merging/deleting records; reviewer and timestamp remain queryable.
- Added tenant-scoped review controls in CRM and a database contract covering duplicate association, review persistence and cross-tenant denial. Local database execution remains blocked by WSL access denial.

## 2026-12-05 · Campaign QR and WhatsApp tracking

- Added client/campaign-bound tracked links with channel-specific UTM parameters, anonymous HTTPS redirect handling and daily raw-visit aggregates that store no IP or device identifiers.
- Added pause/reactivate controls, QR SVG encoding, WhatsApp share links, and tenant-isolated visit reporting in the CRM workspace.
- Added redirect/counting and authorization contract tests. Public link sharing requires a deployed HTTPS app origin and SPA route fallback; database integration remains blocked by WSL access denial.

## 2026-12-05 · Persisted Command Center overview

- Replaced the four-card placeholder with client-filtered live counts for campaigns, content, approvals, private assets, scheduled publications, leads and overdue follow-ups.
- Added actual pending approvals, publication queue statuses, latest analytics source/freshness and integration health states with direct navigation to the corresponding workflows.
- Empty states distinguish no saved measurements or connections from zero performance. Database-backed Command Center behavior remains unverified while local WSL access is denied.

## 2026-12-05 · Evidence-linked AI analytics recommendations

- Added performance analysis, strategy recommendation and experiment suggestion tasks over persisted client analytics observations and missing-metric disclosures.
- Validated all model citations against the fetched client evidence set, persisted immutable observation links and exposed source/freshness details to human reviewers.
- Added an AI analysis RPC that verifies tenant scope and every referenced observation before recording a pending review draft.
- Added citation validation unit and isolated database contract tests. AI analysis remains awaiting provider configuration; database integration remains blocked by local WSL access.

## 2026-12-05 · Signed website lead intake

- Added tenant/campaign-scoped HMAC key management with one-time secret display and audited revocation; only the derived digest is stored.
- Added public signed lead intake with five-minute request age, exact raw-body signatures, replay-safe request IDs, a per-key 30-per-minute limit and duplicate linkage.
- Intake records a stage-history entry, lead, campaign/UTM attribution touchpoint and transactional outbox event in one database transaction.
- Added CRM key-management UI, backend integration instructions and unit/database contract tests. The migration and database contract remain unverified because local WSL access is denied.

## 2026-12-05 · Signed n8n automation delivery

- Added tenant-scoped event subscriptions with disabled-by-default configuration and an explicit signed challenge before activation.
- Added transactional outbox fan-out into durable fenced jobs, stable event idempotency, HMAC signatures, bounded retries, dead-letter handling and delivery-attempt history.
- Added exact host allowlists and a restricted local database role for connection activation; n8n never becomes authoritative for application state.
- Added signature/replay validation and mock transport contracts. Live n8n delivery and the database migration remain unverified pending isolated local runtime access and n8n setup.

## 2026-12-05 · Persisted reports and audited exports

- Added database-generated immutable internal/client-safe report snapshots over persisted analytics, publishing, client finance and latest overlapping attribution records.
- Added client-local date windows, metric definitions, explicit missing-metric disclosures, freshness summaries and separate client sales versus agency service revenue statements.
- Added RLS-scoped snapshot browsing, export audit records, formula-safe CSV generation and print-layout PDF export.
- Added unit and isolated database integration contracts. The reporting migration and DB integration remain pending because local Supabase access is unavailable in this session.

## 2026-12-05 · AI generation and human review foundation

- Added server-only OpenAI Responses, Gemini Interactions and Anthropic Messages adapters with bounded payloads, fixed provider hosts, normalized usage, retry/error classification and JSON Schema validation.
- Added versioned caption, platform adaptation and content audit prompts plus client-scoped persisted drafts and audited accept/reject review.
- Added provider token-usage records and optional exact rate-based USD cost estimates; missing usage or prices remain unknown rather than zero.
- Added an AI Studio workspace screen and provider key/model/rate names to `.env.example`. All live model execution remains awaiting local server configuration and API authorization.
- Provider transport and schema contracts use synthetic mocked responses only; the migration and database integration test are pending isolated local Supabase access.

## 2026-12-05 · Finance and attribution foundation

- Added an append-only, exact-decimal client ledger for sales, refunds and adjustments, plus separate marketing costs and linked lead touchpoints.
- Added atomic idempotent CSV import, client-currency-separated summaries, text-preserved decimal outputs and client-local date windows.
- Added immutable calculation runs and first-touch, last-touch, linear, position-based and campaign-specific attribution with exact micro-unit remainder distribution and explicit unattributed revenue.
- Kept client sales distinct from HAN service revenue. Migration and database-backed tests await isolated local Supabase access.
- Disclosed that attribution groups by original sale date and applies linked refunds/adjustments through calculation time, while ledger net sales group by transaction date.
- Added cross-import external-reference duplicate previews and versioned source-total/count reconciliation for sales and marketing-cost imports.

## 2026-12-05 · CRM foundation

- Added tenant-scoped lead records, workspace-configurable pipeline stages, immutable stage history, follow-up activities, campaign and UTM fields.
- Added manual lead intake and a bounded CSV preview/import flow with email/phone duplicate review and an atomic, idempotent batch RPC.
- Added server-authorized transactional lead creation, stage movement and activity RPCs; all direct client mutations are revoked.
- Database integration remains unverified until the isolated local stack is accessible again. Signed public intake and QR/WhatsApp redirect links remain outstanding.

## 2026-12-05 · Analytics

- Added source-labelled manual metric entry, immutable normalized snapshots, an explicit metric dictionary and missing-value reasons.
- Added client, campaign, post and account-scoped aggregation, freshness and a durable collection queue.
- Added mocked-contract Meta Page Insights, LinkedIn organization statistics and YouTube Analytics collectors with provider-specific range and authorization errors.
- Persisted provider results through a restricted, fenced worker path. No live social account was authorized or queried.
- Added client-timezone date validation after the UTC/local-day boundary surfaced in browser verification. The migration remains unapplied pending safe access to the isolated local stack.

## 2026-12-04 · Publishing

- Added immutable per-destination copy versions tied to an exact reviewed content revision and ready media versions.
- Added manual schedule, calendar, confirmation, private evidence and immutable activity history.
- Added a durable Facebook Page and LinkedIn company text delivery path with job leases, fencing, rate-limit retries and ambiguous-outcome reconciliation. Instagram and YouTube clients remain contract-tested capabilities until their media workflows are dispatched.

## 2026-12-04 · Drive and private media

- Added tenant-scoped Google Drive authorization, folder and file browsing, and private image imports with version provenance.
- Added resumable MP4 uploads, stored-byte verification, scan status and quarantine, incomplete-upload cleanup, and an auditable asset manifest.

## 2026-12-04 · Mega Phase 2 foundation

- Added isolated Phase 2 stack tooling and endpoint checks.
- Added scoped integration connection management, an API boundary, a restricted worker login, fenced attempts, bounded retries, a transactional outbox, and versioned local AES-GCM encryption.
- Made provider capability and authorization state explicit in the workspace.

## 2026-12-04 • Phase 1

- Added local sign-in, workspace and campaign setup, content revision workflow, private image uploads, team assignments, calendar, internal approvals, application settings and audit history.
- Added four Supabase migrations, explicit grants/RLS, private object policies and enrolled MFA enforcement.
- Verified local integration, browser workflow and database plus media restore. No hosted operations or deployments.

## 2026-12-04 • Initialization

Established local Git and the initialization documentation. Archived both sources. Read candidate Supabase metadata and recorded the free-project quota blocker for separate development infrastructure. No application, migration or deployment changes.
