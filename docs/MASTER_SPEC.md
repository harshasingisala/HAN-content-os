# Master specification

The complete authoritative source is [Master PRD and Technical Specification v1.0](sources/HAN_CONTENT_OS_Master_PRD_and_Technical_Specification_v1.pdf), dated 4 December 2026, nine pages. The [execution and continuity reference](sources/HAN_CONTENT_OS_Codex_Master_Prompt_and_Project_Memory_v1.md) is archived for provenance. [AGENTS.md](../AGENTS.md) holds the active repository instructions. The initialization request defines the current stop point.

| PDF sections | Requirements and working notes |
| --- | --- |
| 1–5 | Internal administrator-only operations, HAN and client workspaces, staged delivery with manual fallback. [Product requirements](PRD.md) |
| 6.1–6.4 | Tenant-owned client records, campaigns, master content and variants; explicit draft/planned/production/review/revision/approved/scheduled/publishing/published/failed/cancelled/archived transitions; asset versions, assignment and review evidence. [Data model](DATA_MODEL.md) |
| 6.5–6.8 | Manual confirmation or provider evidence; per-variant durable attempts, retry classification and partial success; snapshot analytics; separate leads, touchpoints, conversions, transactions and allocations; reproducible internal and client-safe reports. [Integrations](INTEGRATIONS.md) |
| 7–10 | Accessibility, pagination, indexes, bounded processing, UTC and client display settings, exports, modular architecture, environment separation and normalized relational ownership. [Architecture](ARCHITECTURE.md) |
| 11 | Version metric definitions. Engagement by reach uses declared interactions divided by reach. Lead conversion uses converted leads divided by eligible cohort leads. CPL and CAC divide disclosed costs by leads and new customers respectively. AOV divides net sales by completed orders. ROAS divides attributed revenue by ad spend. Marketing ROI is (attributed net revenue minus defined marketing cost) divided by defined marketing cost. Disclose periods, exclusions, refunds, deduplication, timezone and attribution. |
| 12–15 | Least privilege, audit, privacy, independent database/media recovery, structured operations, negative authorization tests, retry and data quality tests. [Security](SECURITY.md), [runbook](OPERATIONS_RUNBOOK.md), [test strategy](TEST_STRATEGY.md) |
| 16–19 | Sequenced delivery, evidence-based completion, open decisions and persistent documentation. [Roadmap](ROADMAP.md), [ADRs](ADR/0002-environments-and-open-decisions.md) |

Analytics must distinguish zero, uncollected and unavailable values. Preserve snapshots, version calculations and identify collection time, provider and API version. Show benchmark cohort and sample size. Cross-platform reach can only represent unique people when verified deduplication exists. AI audits cite the observed metrics and label hypotheses.

Financial records use decimal amounts and ISO currency codes. Store gross, discount, tax, refunds and net separately. Preserve history with adjustments and use stable import IDs. Version first-touch, last-touch, linear and position-based rules, and test allocations against eligible sale value. Label tracked, imported/reconciled, manually confirmed, modeled and unattributed values. Claims of incremental revenue require defensible causal evidence.
