# Integrations

| Provider | Planned capability and verification |
| --- | --- |
| Supabase | Auth, PostgreSQL, private objects and Edge Functions. Confirm environments, quotas, permissions, backup plan and keys. |
| Drive | OAuth/Picker and secure file IDs. Confirm ownership model, scopes, quotas and allowed backup copies. |
| Social | Pick first eligible provider after account/app permission, media capability and metrics checks. Retain manual publishing fallback. |
| Vercel | Confirm frontend site, environment isolation, deployment revision and region. |
| n8n | Coordinate notifications and external workflows; durable app jobs remain authoritative. |
| Web, CRM, sales, AI | Verify real data sources, privacy terms, cost and portability before selection. |

Record adapter owner, API versions, scopes, rate limits, retention, capability, retries, health and revocation before enabling each provider. Live capabilities remain unverified.

The local connection screen supports scoped registration and disconnect. A newly registered connection awaits authorization. The registry identifies capabilities with no configured adapter as unimplemented. The worker records a blocked health check for a connection awaiting authorization. The local credential boundary requires an explicitly supplied AES-GCM key, authenticates the client and connection context, and can read an older key version during rotation. Provider token exchange, durable credential writes, and external revocation are connector work.
