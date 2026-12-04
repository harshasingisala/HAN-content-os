# Local database and media recovery rehearsal

The Mega Phase 2 foundation rehearsal used new loopback stacks `han_content_mega_phase2_clean` (55351/55352) and `han_content_mega_phase2_restore` (55361/55362). It restored representative sign-in, content, private media and its audit record, integration connection metadata, and a matching transactional outbox event. Media SHA-256 matched. The synthetic fixture, backup, and validation took approximately three seconds after startup. Provider credentials and full Auth state are outside this rehearsal.

Executed 2026-12-04. Result: passed. This rehearsal used synthetic data only.

- Source: `han_content_phase1` on loopback API 55321 and database 55322. Target: separately named `han_content_restore` on loopback API 55331 and database 55332. Verified Docker published both stacks only on 127.0.0.1.
- Applied all four migrations to a fresh target. Provisioned a synthetic operator and created a workspace, campaign, content item and private PNG in the source.
- Exported application and selected Auth rows using local `pg_dump`. Downloaded one private object through the source user's authorized Storage session and recorded its key and SHA-256 in a separate manifest.
- Restored the data inside one transaction with triggers disabled solely on the disposable target. The first attempt rolled back because the local `postgres` role does not own `auth.users`. Retried with the container's `supabase_admin` role and confirmed the target was still empty before the retry.
- Uploaded the media bytes through the target Storage API. Signed in as the restored operator, read the recovered content, asset metadata and audit event, and downloaded the target object through its private policy. The downloaded bytes matched the original SHA-256.
- The successful scripted fixture, dump, restore and verification took about 2 seconds after both stacks were running. That timing covers only this local fixture.

To reproduce on the tested WSL setup, run [start-local-recovery.ps1](../scripts/start-local-recovery.ps1) followed by [test-local-recovery.ps1](../scripts/test-local-recovery.ps1). The script checks loopback and refuses an existing populated target. Dumps, logs, manifest and media are under ignored `.recovery/` and must remain private. The rehearsal restores representative application records, sign-in and one object. It does not cover complete Auth state such as MFA enrollments, all source media, hosted backups, point-in-time recovery or production RPO/RTO.
