# HAN Content OS

Internal content operations for HAN Media Factory. Phase 1 is a local React and Supabase application for planning, producing and reviewing content across client workspaces.

## Run locally

Use Node 22.13 or later, npm, Docker and the pinned Supabase CLI 3.4.0. Supply synthetic records only. Keep the database and API on loopback and keep unrelated containers out of the project network.

```powershell
npm ci
docker network create -o com.docker.network.bridge.host_binding_ipv4=127.0.0.1 han-content-local-loopback
$env:DO_NOT_TRACK = '1'
$env:SUPABASE_TELEMETRY_DISABLED = '1'
npx --no-install supabase start --network-id han-content-local-loopback
. ./scripts/use-local-supabase.ps1
node scripts/provision-local-owner.mjs
$env:VITE_SUPABASE_URL = $env:HAN_TEST_API_URL
$env:VITE_SUPABASE_PUBLISHABLE_KEY = $env:HAN_TEST_PUBLIC_KEY
npm run dev
```

Create the Docker bridge on first setup. For an existing bridge verify the binding with `docker network inspect han-content-local-loopback`. The tested Windows setup runs the Linux CLI inside WSL because the Docker socket is there. See [WSL instructions and test commands](docs/TESTING.md). Use the generated synthetic owner credentials from your terminal to sign in at [local app](http://127.0.0.1:5173). The provisioning script creates a fresh synthetic organization and owner each time. Keep service credentials in the terminal. `.env.example` documents the only browser variables.

Create a workspace, add a directory member in Settings, and then use Content to create a campaign and a draft. Upload a private PNG, JPEG or WebP, assign a task and progress to internal review. Approve the current revision to publish its entry to the calendar. Editing reviewed content starts a new draft revision. Workspace settings control the calendar timezone.

| Reference | What it covers |
| --- | --- |
| [Current status](docs/IMPLEMENTATION_STATUS.md) and [testing](docs/TESTING.md) | Implemented behavior and observed checks |
| [Schema](docs/DATABASE_SCHEMA.md), [architecture](docs/ARCHITECTURE.md), [security](docs/SECURITY.md) | Data ownership, policies and design |
| [Local recovery drill](docs/RECOVERY_TEST_LOCAL.md) and [operations runbook](docs/OPERATIONS_RUNBOOK.md) | Recovery method and release gates |
| [PRD](docs/PRD.md), [master specification](docs/MASTER_SPEC.md), [audit](docs/INITIALIZATION_AUDIT.md), [roadmap](docs/ROADMAP.md) | Project history, requirements and delivery sequence |
| [Engineering instructions](AGENTS.md) | Repository instructions |
