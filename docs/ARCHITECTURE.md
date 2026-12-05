# Architecture

## Implemented locally

Phase 1 uses React, Vite, TypeScript, TanStack Query and Zod over Supabase Auth, PostgREST, PostgreSQL and private Storage. The browser uses an authenticated session with explicit RLS and grant checks. Changes to review state and upload finalization run in database transactions. The browser accepts loopback URLs for isolated development, or an HTTPS Supabase URL whose hostname exactly matches the explicitly configured project reference. The latter does not grant authorization or imply hosted verification. [Schema and migrations](DATABASE_SCHEMA.md)

The Phase 2 integration API verifies bearer identity with Supabase Auth and checks client visibility with the same session. Connection RPCs enforce active membership, explicit client authorization, and enrolled MFA. PostgreSQL commits integration audit and outbox events with the corresponding state changes. The separate worker assumes the restricted `han_worker` role within short claim and completion transactions. Job fences expire after 60 seconds.

## Initialization baseline on 2026-12-04

The supplied workspace had no app, dependency manifest, migration, CI or deploy configuration. No verified source-to-deployment link exists. The candidate HAN-OS Supabase project returned no public tables, recorded migrations or Edge Functions. See the [audit](INITIALIZATION_AUDIT.md) for coverage limits.

## Target from the master specification

React, Vite and TypeScript provide the internal UI. TanStack Query handles server state and Zod validates boundaries. Supabase Auth identifies provisioned administrators. PostgreSQL stores canonical records and enforces grants, RLS, referential integrity and workflow transitions. Private Storage holds media. Edge Functions handle privileged provider work as needed. Vercel is the planned frontend host.

Use a modular monolith with domains for identity, clients, planning, assets, production, review, publishing, analytics, CRM, finance, reporting and operations. Keep rules in typed services and database constraints. Durable job records own asynchronous state. n8n coordinates external workflows and notifications. Provider adapters expose capabilities, permissions, rate limits and errors. Calendar queries use bounded date ranges and client timezones. Introduce queue partitioning or further services only after measuring need.
