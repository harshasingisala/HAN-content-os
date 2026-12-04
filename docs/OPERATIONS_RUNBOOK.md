# Operations runbook

Use [local setup and verification](TESTING.md) for Phase 1. The [database and media recovery drill](RECOVERY_TEST_LOCAL.md) exercised a separate loopback stack. Hosted promotion requires its own evidence.

Before promotion identify owner, Git revision, backend project and frontend environment. Keep separate credentials and data for development, staging and production.

1. Verify database backup/restore point, review schema compatibility and migration impact, rehearse on representative staging data and obtain production approval. Record preflight counts and integrity checks privately.
2. Apply reviewed versioned migrations and deploy compatible code. Verify workflow, isolation, record counts and audit state. Pause on failed verification and follow the documented rollback or forward repair plan.
3. Restore a backup to an isolated target. Restore media separately, validate counts, links and checksums, and measure actual recovery gap/time. Initial database RPO ≤24h and core RTO ≤8h are targets pending validation.
4. On compromise, preserve evidence, restrict affected access, revoke sessions and provider tokens, rotate secrets and verify recovery. Define severity, owner, escalation and communications before production.

Track request/job IDs, failure rates, retry age, provider freshness, unusual export volume and backup failures. Confirm backup retention, media copy destination and alert ownership before production.
