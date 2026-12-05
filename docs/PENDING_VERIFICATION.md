# Pending verification

Updated 2026-12-05. This checklist separates isolated database verification from external authorization. No hosted migrations or provider requests were made for the CRM-to-revenue and content-attribution increments.

## Migrations awaiting isolated database verification

The latest explicitly recorded isolated migration verification is `20261204190333_mega_phase2_analytics_client_rollup.sql`. Subsequent migrations remain unapplied/unverified and must first be checked in a disposable database, then tested through PostgREST/RLS and representative upgrade paths:

- `20261204191203_mega_phase2_analytics_client_local_date.sql`
- `20261204191713_mega_phase2_crm.sql`
- `20261204193933_mega_phase2_finance_attribution.sql`
- `20261205110000_mega_phase2_ai_review.sql`
- `20261205111500_mega_phase2_reporting.sql`
- `20261205113000_mega_phase2_webhook_automation.sql`
- `20261205120000_mega_phase2_signed_crm_intake.sql`
- `20261205121500_mega_phase2_ai_evidence.sql`
- `20261205123000_mega_phase2_campaign_tracking.sql`
- `20261205130000_mega_phase2_crm_duplicate_review.sql`
- `20261205140000_mega_phase2_crm_import_duplicate_association.sql`
- `20261205150000_mega_phase2_ai_brand_guidelines.sql`
- `20261205160000_mega_phase2_publication_delivery_history.sql`
- `20261205170000_mega_phase2_publication_analytics.sql`
- `20261205180000_mega_phase2_crm_assignments.sql`
- `20261205190000_mega_phase2_revenue_intelligence_reports.sql`
- `20261205200000_mega_phase2_content_attribution.sql`

Current blocker: WSL returns `Wsl/E_ACCESSDENIED`, so the isolated Supabase database runtime is unavailable. Do not apply this migration chain to the hosted Supabase project as a substitute.

## External credentials and live approvals

- **AI providers:** provision server-side OpenAI, Gemini and/or Anthropic keys, choose the model in the server environment, and configure paired exact input/output rates if cost estimates are required. Then run the explicit model-access check and separately verify a reviewed live generation. No key is needed to run credential-independent tests.
- **Social publishing and analytics:** Meta app/account permissions, LinkedIn developer approval/company page, and Google project/OAuth/quota plus an authorized YouTube channel. Mocked contract results are not live verification.
- **Google Drive:** OAuth client, user authorization and live metadata/file-selection verification.
- **Automation:** deployed n8n HTTPS endpoint, exact hostname allowlist, signing-key configuration and signed challenge/response.
- **Production deployment:** verifiable hosted recovery/export checkpoint, reviewed migrations exercised in an isolated disposable target, secure server secrets, and production routing for same-origin `/api` to the trusted API. Hosted database writes remain held.
- **Website/POS/WhatsApp:** production HTTPS origin and authorized source data; manual and CSV paths remain available independently.
