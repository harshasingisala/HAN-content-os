# ADR 0003. Local phase 1 foundation

Accepted for Phase 1, 2026-12-04.

Phase 2 local audit follow-up, 2026-12-06. The trusted API accepts the named audit stack at loopback port 55441 in addition to the original development API at 55341. Optional restricted server database logins must match the selected stack's paired port. Use the audit stack for browser and integration evidence when the development stack fails the migration drift guard.

Use a local-only browser client and a dedicated Docker bridge bound to loopback. The Windows host uses the pinned Linux CLI inside WSL and high project-specific ports. No hosted Supabase project is linked. The browser accepts a loopback API URL and a publishable or legacy anon key. Privileged provisioning and recovery use local scripts.

Separate owners from assigned administrators. Store authorization in relational membership and client-access rows. The same scoped administrator can author and review content during Phase 1. The presence of a verified authenticator requires AAL2 at both UI and database boundaries. Enrollment UI and an organization-wide MFA enrollment requirement are outside this release.

Use column-level grants for ordinary edits and transactional functions for state changes and media finalization. A review references a revision, and broad publishing states are reserved for later milestones. Preserve media objects with immutable keys; upload before finalization and provide safe retry for interruptions. Trusted content scanning and automated stale-upload reconciliation remain open before handling third-party assets outside local development.
