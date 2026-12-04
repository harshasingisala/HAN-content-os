# Data model

No local schema or migration is verified. Logical model below is proposed for review.

| Entity group | Ownership and constraints |
| --- | --- |
| Organizations, admin memberships and client access | Admin identity links to Auth. Membership specifies active role. Explicit access relates administrator and client in the same organization. Owner access is organization-wide. |
| Clients, campaigns, directory members | Store locale, IANA timezone and ISO currency on client. Campaign belongs to one client. Directory records are organization scoped and assigned work only within authorized scope. |
| Content, variants, captions and scripts | Master content belongs to a client and campaign. Link variants by stable IDs. Schedule uses UTC with client timezone boundaries preserved for viewing. |
| Assets, versions and manifests | Store checksum, original name, MIME, byte length, provider and private object key or Drive ID. Bind objects and metadata to tenant and content; preserve version history. |
| Tasks, approvals and audit | Link task and reviewed revision to content. Record actor, action, scope and time. Enforce review outcomes through constrained transitions and write audit records atomically with state changes. |
| Jobs, metrics, CRM, finance and reports | Later milestones add durable attempts, append-only metric snapshots, separate touchpoints and transactions, adjustments and versioned allocations, and reproducible report inputs. |

Carry organization and client IDs through client-owned foreign keys. Use composite constraints to prevent linking children across clients. Index tenant keys, membership/access lookups, calendar windows and job claim predicates as applicable. Test foreign keys, grants, RLS, Storage and audit integrity. See [migration plan](INITIALIZATION_AUDIT.md).
