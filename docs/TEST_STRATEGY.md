# Test strategy

Use synthetic fixtures for an owner, two same-org administrators with disjoint client grants, a second organization, revoked member and unauthenticated visitor. Test approval invalidation on revision, timezone boundaries, atomic audit and failed upload reconciliation. Verify both allow and deny cases for grants, RLS, parent ownership and private Storage access. Exercise the browser path from sign-in to approved content on the calendar, including keyboard use and loading, empty and failure states.

Use CI for formatting, lint, typecheck, unit and integration tests, and production build. Add contract/retry, replay, duplicate imports, decimal arithmetic, attribution integrity and report reproducibility tests with affected features. Rehearse clean and upgrade migrations, staging smoke, and database plus media restore. Record evidence. These tests are planned.
