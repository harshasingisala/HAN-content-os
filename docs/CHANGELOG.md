# Changelog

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
