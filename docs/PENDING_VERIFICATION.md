# Pending verification

Updated 2026-12-05 after the Mega Phase 2 release-candidate audit. This file distinguishes isolated verification from hosted deployment and provider authorization. No hosted database schema, records or assets were modified during the audit.

## Database verification status

- **Isolated migration chain:** no migrations remain awaiting first-pass isolated verification. All 45 tracked migrations were applied in timestamp order to disposable project `han_content_phase2_audit_ec7a103` (API 55441, DB 55442, loopback only). The local migration ledger contains 45 entries. No `db reset` was used.
- **Isolated database contracts:** 16/16 passed, including administrator/MFA and tenant boundaries, Storage privacy, revisions/approvals, durable publishing attempts, analytics linkage, CRM assignments/intake, finance/attribution, AI guideline/draft persistence, outbox and reports.
- **Hosted database:** the 45-migration chain is still unapplied and unverified on the hosted project. Hosted grants, RLS policies, Auth/MFA and Storage behavior are therefore unknown. Do not treat the isolated results as hosted verification.
- **Upgrade path:** clean application to a disposable local schema passed. A populated Phase 1-to-Phase 2 upgrade was not run in this audit.
- **Recovery:** no Phase 2 backup/restore was performed and no Phase 2 backup is claimed. The earlier synthetic Phase 1 local recovery rehearsal is documented in [RECOVERY_TEST_LOCAL.md](RECOVERY_TEST_LOCAL.md), with explicit limits. A hosted backup/export and independent successful restore are required before production changes.
- **WSL/Docker:** WSL initially returned `Wsl/E_ACCESSDENIED` in the restricted context. Elevated diagnostics reached Ubuntu/Docker and verified the isolated project identity/loopback ports. Normal-sandbox WSL access remains unreliable; no existing stack or volume was reset/deleted.

See the detailed [Mega Phase 2 release audit](../MEGA_PHASE_2_RELEASE_AUDIT.md) for migration inventory, dependency order, findings, test evidence and blockers.

## External authorization and deployment

- **AI providers:** set server-side OpenAI, Gemini and/or Anthropic credentials and models, and paired exact rates when cost estimation is required. Run model access checks, then verify a reviewed live generation. Provider contracts do not count as live verification.
- **Social publishing and analytics:** Meta app review/account permissions; LinkedIn developer approval/company page; Google project/OAuth/quota and an authorized YouTube channel. Verify each real provider operation separately.
- **Google Drive:** OAuth client configuration, user consent, real file selection and metadata/download verification.
- **Automation:** deployed n8n HTTPS endpoint, exact hostname allowlist, signing-key configuration, challenge and live delivery verification.
- **Website/POS/WhatsApp:** production HTTPS origin and authorized source records. Manual and CSV lead/financial workflows do not depend on these sources.
- **Production deployment:** recoverable backup and independent restore; reviewed populated upgrade rehearsal; approved release window; secure API/worker secrets; trusted administrator identity, membership, client access and MFA enforcement; same-origin `/api` routing; production tracking redirect/SPA fallback; hosted RLS/grants/Storage validation.

Until these steps complete, providers must remain marked awaiting authorization/configuration and no live data or performance should be implied.
