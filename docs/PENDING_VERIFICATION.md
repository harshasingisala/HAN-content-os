# Pending verification

Updated 2026-12-06 after the Phase 2.5 production-readiness rehearsal. This file distinguishes isolated verification from hosted deployment and provider authorization. No hosted database schema, records or assets were modified during the audit.

## Database verification status

- **Isolated migration chain:** no migrations remain awaiting first-pass isolated verification. All 45 tracked migrations were applied in timestamp order to disposable project `han_content_phase2_audit_ec7a103` (API 55441, DB 55442, loopback only). The local migration ledger contains 45 entries. No `db reset` was used.
- **Isolated database contracts:** 16/16 passed, including administrator/MFA and tenant boundaries, Storage privacy, revisions/approvals, durable publishing attempts, analytics linkage, CRM assignments/intake, finance/attribution, AI guideline/draft persistence, outbox and reports.
- **Hosted database:** the 45-migration chain is still unapplied and unverified on the hosted project. Hosted grants, RLS policies, Auth/MFA and Storage behavior are therefore unknown. Do not treat the isolated results as hosted verification.
- **Upgrade path:** a populated Phase 1 baseline was upgraded forward through all 45 migrations in a new loopback-only disposable stack. Fifteen ID/count/content fingerprints matched afterward. The 16 database/Auth contracts passed 16/16 before an uncommitted trigger experiment; the final tracked-chain suite passed 16/16 on the clean release-audit stack. The `phase25_upgrade` local ledger includes that extra experiment and is not canonical release evidence.
- **Recovery:** synthetic Phase 1 records and one private object were restored into a separate empty loopback stack. Sign-in, content/revision, asset metadata, audit event, private download and object SHA-256 were verified. This is not a full Phase 2 or hosted backup. No hosted backup is claimed; an independent hosted restore remains required before production changes.
- **WSL/Docker:** WSL initially returned `Wsl/E_ACCESSDENIED` in the restricted context. Elevated diagnostics reached Ubuntu/Docker and verified the isolated project identity/loopback ports. Normal-sandbox WSL access remains unreliable; no existing stack or volume was reset/deleted.

See the [Mega Phase 2 release audit](../MEGA_PHASE_2_RELEASE_AUDIT.md) and [Phase 2.5 production-readiness report](../PHASE_2_5_PRODUCTION_READINESS.md) for migration inventory, dependency order, findings, test evidence and blockers.

## External authorization and deployment

- **AI providers:** set server-side OpenAI, Gemini and/or Anthropic credentials and models, and paired exact rates when cost estimation is required. Run model access checks, then verify a reviewed live generation. Provider contracts do not count as live verification.
- **Social publishing and analytics:** Meta app review/account permissions; LinkedIn developer approval/company page; Google project/OAuth/quota and an authorized YouTube channel. Verify each real provider operation separately.
- **Google Drive:** OAuth client configuration, user consent, real file selection and metadata/download verification.
- **Automation:** deployed n8n HTTPS endpoint, exact hostname allowlist, signing-key configuration, challenge and live delivery verification.
- **Website/POS/WhatsApp:** production HTTPS origin and authorized source records. Manual and CSV lead/financial workflows do not depend on these sources.
- **Production deployment:** recoverable backup and independent restore; reviewed populated upgrade rehearsal; approved release window; secure API/worker secrets; trusted administrator identity, membership, client access and MFA enforcement; same-origin `/api` routing; production tracking redirect/SPA fallback; hosted RLS/grants/Storage validation.
- **Quality/release:** formal accessibility and keyboard review, full mobile operational workflow, visual PDF inspection, deterministic UI loading/retry/error matrix and field performance profile remain pending.

Until these steps complete, providers must remain marked awaiting authorization/configuration and no live data or performance should be implied.
