# Security

Controls below are design requirements. Live enforcement remains unverified.

| Risk | Required control and evidence |
| --- | --- |
| Cross-client or cross-organization access | Trusted active membership and client grants; least-privilege API grants plus RLS, composite foreign keys, private Storage, negative tests at UI/backend/database boundaries. |
| Privilege escalation or compromised admin | Provision individuals, disable public signup, enforce MFA where supported, deny role changes to operators, test revocation and session behavior. |
| Secret or token exposure | Browser gets only public configuration. Store provider credentials encrypted server-side, narrowly scope access, redact logs, scan diffs, document rotation. |
| Unsafe or orphaned media | Validate ownership, size and content type, record checksum, isolate object paths, issue short-lived URLs and reconcile failed uploads. Scan where practical. |
| Provider misuse and replay | Validate OAuth state, redirect and ownership, verify webhook signatures, deduplicate events by stable IDs and rate-limit sensitive entry points. |
| Report/PII leakage | Tenant scope and audit every export, use a client-safe allowlist and minimize personal data. Confirm retention, privacy notices, subprocessors and data residency before rollout. |

Approval, publication, access, export and financial events need attributable audit history. Keep service credentials off browser paths. Review security-sensitive functions and views for permissions and policy bypass. Verify deny cases for revoked members and different client scopes even within the same organization.
