# Roadmap

Mega Phase 2 covers milestones 2–5 as one product milestone. The local implementation includes the integration foundation, Drive/media, publishing, analytics, CRM, finance/attribution, signed website intake, QR/WhatsApp campaign tracking, AI content/review and evidence-linked AI analysis, reporting, credential-independent automation foundations and a persisted-data Command Center. CRM CSV duplicate associations and CRM-to-revenue report snapshots are implemented in versioned migrations. WSL access remains denied, so later migrations and database/browser verification are still pending; no hosted migration was applied.

| Milestone | Dependency and exit |
| --- | --- |
| 0. Initialization | Read sources, inventory workspace and available infrastructure, document gaps and preservation assumptions. Project source and production inventory remain unverified. |
| 1. Secure calendar workflow | Local implementation and recovery verified. Hosted staging requires a separately approved target and release verification. |
| 2. Operational breadth | Build on stable content and asset IDs. Add Drive, resumable upload, asset versions, production board, notifications, search, tenant export and manual publishing tracker. |
| 3. Publishing and analytics | Requires approved account and scopes, durable jobs, media preparation and retry controls. Ship one adapter and historical, source-labeled snapshots. |
| 4. CRM and revenue | Implemented locally: manual/imported leads, duplicate review, assignments and history, campaign/UTM touchpoints, exact client ledger, versioned campaign/content attribution, explicit unattributed revenue, campaign ROI and lead conversion reporting. Disposable database verification, import/reconciliation upgrade paths and browser workflow remain release gates. Content ROI awaits content-level cost records. |
| 5. Intelligence and scale | Requires sufficient measured data and reviewed AI terms. Add benchmarks, AI audits, scheduled client reports and broader recovery/portability drills. Reassess scale using observed load. |

## First vertical slice

A provisioned owner creates a client and campaign. A scoped administrator creates a draft, attaches one private Supabase Storage asset, assigns one task to a directory record and submits for internal review. An authorized reviewer approves the current revision. The item appears in the client calendar at an explicit scheduled time, and its approval and changes are auditable. A reviewer can request revision, and an edited submitted revision requires a fresh approval. Use the same path for HAN and client workspaces.

- Provision identities and use trusted active roles. Deny anonymous users, inactive members, other organizations and admins scoped only to a different client. Confirm owner permissions, no public signup and MFA handling.
- Persist the workflow through reload. Validate parent ownership, required input, valid transitions and revision identity. A failed upload or transition must leave recoverable, consistent records.
- Use one private upload with validated MIME and size, checksum and short-lived download access. Verify cross-client access fails even with known IDs and paths.
- Use a client timezone and bounded calendar window. Verify schedule display across a local date boundary and include loading, empty, error and keyboard-accessible states.
- Prove audit entries match committed changes, including actor, client, revision and timestamps. Ensure users cannot forge approval or modify its audit history.
- Pass local checks and staging smoke, review migration clean/upgrade results, and demonstrate recovery of representative database records plus one media object with checksum. Set release monitoring and recovery ownership before production.

Drive OAuth, automatic/manual publishing operations, metrics, financial data and client portals fall outside this slice. Milestone 2 adds the manual publishing tracker before provider automation.
