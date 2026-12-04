# Phase 1 database schema

| Migration | Relations and controls |
| --- | --- |
| [20261204135755](../supabase/migrations/20261204135755_identity_and_tenant_access.sql) | Organizations, admin memberships, explicit client grants, client settings and directory records. Trusted membership and tenant policy helpers live in a private schema. |
| [20261204135801](../supabase/migrations/20261204135801_content_workflow_and_audit.sql) | Campaigns, content, revisions, tasks, approvals, audit, calendar indexes, audited state transitions. |
| [20261204140110](../supabase/migrations/20261204140110_private_content_assets.sql) | Private bucket, immutable object paths, attachment versions, reservation/finalization RPCs and object policies. |
| [20261204140916](../supabase/migrations/20261204140916_enforce_enrolled_admin_mfa.sql) | An enrolled administrator must present an AAL2 session before policy or RPC access. |
| [20261204151254](../supabase/migrations/20261204151254_mega_phase2_integration_foundation.sql) | Scoped integration connections, private credential envelopes, durable jobs and attempts, transactional outbox, and restricted worker functions. |
| [20261204152526](../supabase/migrations/20261204152526_mega_phase2_drive_and_media.sql) | Server verification, malware read denial, and scoped Drive authorization, credentials and refresh functions. |
| [20261204153549](../supabase/migrations/20261204153549_mega_phase2_drive_asset_lineage.sql) | Stable Drive file and version references on private imported assets. |
| [20261204153915](../supabase/migrations/20261204153915_mega_phase2_resumable_media.sql) | MP4 bounds, resumable reservation support, and uploader-scoped cleanup that keeps abandoned asset records. |
| [20261204154424](../supabase/migrations/20261204154424_mega_phase2_asset_manifest_and_drive_id_bounds.sql) | Drive ID validation and paginated, scoped asset manifests with export audit. |

Client-owned foreign keys include organization and client scope. Assignments use an organization-scoped directory foreign key. Deletion is restricted and no application DELETE grants are exposed. Authenticated table grants are independent from RLS and narrow writable columns. Trusted bootstrap owns organization, membership and client grant provisioning. An active owner can create and configure clients. Active administrators can operate only on assigned clients. Directory records are readable within their active organization and only owners can add records.

Content stores a current revision and a UTC timestamp. Editing title, brief or schedule creates an immutable revision snapshot and returns the item to draft. A locked state transition validates the expected revision and status. Review decisions reference a specific revision and a reviewer, and are immutable to API users. Important writes and audit events commit together. Approval and returning for revision are alternative outcomes. The calendar filters current approved rows by the selected client's local-month boundaries converted to UTC.

The asset record reserves a random object key under its organization/client path. Only that uploader can write the pending object. The bucket enforces a 20 MiB limit and a raster image MIME allowlist. Finalization checks object owner, length and content type before creating its audit event. The browser checks the image header and supplies a SHA-256 digest. The digest is client-reported. Readers can access finalized assets in authorized workspaces through 60-second signed downloads. Existing objects are immutable through browser roles. A network interruption can leave a pending upload; reselect the same file to retry. Abandoned or superseded pending uploads need an operator reconciliation procedure before shared deployment.
