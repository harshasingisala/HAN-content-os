# HAN CONTENT OS engineering instructions

Read [implementation status](docs/IMPLEMENTATION_STATUS.md), [roadmap](docs/ROADMAP.md), the relevant ADRs and domain docs before editing. Inspect Git root, status and history for this project specifically. Follow the current task scope. Use [PRD](docs/PRD.md) and [Master Specification](docs/MASTER_SPEC.md) as the product baseline.

- Preserve existing code, data, media, stable IDs and operational history. Get explicit approval before destructive, irreversible or production-impacting work. Production database changes require a verified backup, reviewed migration, recovery plan and validation.
- Version every schema change. Exercise clean installation and representative upgrade paths in isolated environments. Use synthetic data unless sanitized production fixtures are explicitly authorized.
- Use individual provisioned administrators, no public signup, trusted active membership and explicit client access. Enforce organization/client scope in constraints, server operations, RLS, Storage, jobs and exports. Review grants separately from RLS and verify both allow and deny cases.
- Keep secrets server-side. Keep credentials, client exports and real data out of source control and logs. Use private objects, validated uploads and expiring access.
- Keep PostgreSQL authoritative. Use typed domain boundaries, durable jobs and capability-aware adapters. Preserve manual workflows. Maintain audit history and reproducible metrics and reports. Distinguish missing metrics, measured results and modeled attribution.
- Test each feature through its supported entry points. Run relevant lint, types, tests, build and staging checks. Record evidence and failures. Update status, changelog, runbooks and ADRs with each milestone and record the next concrete task.
- Maintain recoverable database and media copies independently. Treat portability, retention and restore drills as release requirements.
