# ADR 0001. Reference architecture

Accepted product baseline, pending implementation. Use the modular monolith in PDF §§9–10 with React/Vite/TypeScript, Supabase and provider adapters. PostgreSQL owns records and durable job state. n8n coordinates external workflows. Introduce more services only after measuring need.
