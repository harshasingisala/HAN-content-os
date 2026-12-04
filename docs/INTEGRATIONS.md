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

The local connection screen supports scoped registration and disconnect. A newly registered connection awaits authorization. The worker records a blocked health check for a connection awaiting authorization. The local credential boundary requires an explicitly supplied AES-GCM key, authenticates the client and connection context, and can read an older key version during rotation.

### Google Drive v3

Enable Drive API in a Google Cloud project, configure the consent screen and test users, and register `http://127.0.0.1:8787/api/integrations/drive/callback` on the local web OAuth client. Set `HAN_GOOGLE_CLIENT_ID`, `HAN_GOOGLE_CLIENT_SECRET`, and `HAN_GOOGLE_REDIRECT_URI` in the server environment. Provision the restricted Drive database login locally. Set `HAN_DRIVE_DATABASE_URL`, `HAN_CREDENTIAL_KEY_VERSION`, and the explicitly supplied base64 keyring in `HAN_CREDENTIAL_KEYS`. Verify by authorizing a scoped connection and importing an allowed image through the Integrations screen. Disconnect through the API to revoke the Google token before removing local credentials. The account owner can also revoke the app through Google account permissions. [Google server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [Drive API scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)

The adapter uses `drive.file` to browse items already authorized for the app. Standard Picker would expose a token to browser scripts, so the current UI uses server-side browsing. Imported PNG, JPEG and WebP files retain their original Drive identity and version. Local test fixtures exercise OAuth and data contracts. Google authorization, quota behavior and live access remain unverified.

### Social publishing

The worker dispatches approved, text-only Facebook Page posts using Graph API `v27.0` and LinkedIn company posts using Marketing API version `202611`. It accepts only trusted platform destination IDs held on the account record. The implementation does not yet include social OAuth or destination discovery. Instagram image container and YouTube private resumable-upload adapter functions have mocked transport contract tests; neither is dispatched by the publication worker. Automatic publishing rejects media variants and unverified/unconnected accounts. If a provider response leaves the post outcome ambiguous, the durable record becomes `reconcile_required` and is not blindly resent. Provider authorization and live publishing remain unverified. See [Meta Graph API](https://developers.facebook.com/docs/graph-api/), [Instagram publishing](https://developers.facebook.com/documentation/instagram-platform/content-publishing), [LinkedIn Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api) and [YouTube resumable upload](https://developers.google.com/youtube/data/guides/using_resumable_upload_protocol).

### Analytics collectors

The worker can collect Facebook Page Insights with Graph API `v27.0`, LinkedIn organization share statistics with Marketing API version `202611`, and daily YouTube channel metrics using the YouTube Analytics API v2. Requests use server-side bearer credentials, fixed provider hosts and mocked-transport contract tests. The account must already have a trusted authorized connection and social-account record. Meta requests are bounded to 90 days and use `read_insights` plus `pages_read_engagement` and Page `ANALYZE` permission. Meta availability varies by Page eligibility and metrics were deprecated in June 2026. LinkedIn organization share statistics are organic-only with a rolling 12-month window. YouTube's daily report may omit recent days, which remains missing data. The YouTube API requires the `youtube.readonly` OAuth scope. Those social OAuth grants and live collector verification have not been configured. Provider results retain their source, collection period and freshness; omitted or unsupported metrics are stored as gaps, never as zero. See [Meta Page Insights](https://developers.facebook.com/docs/graph-api/reference/insights), [LinkedIn organization share statistics](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics?view=li-lms-2026-05), [YouTube Analytics query](https://developers.google.com/youtube/analytics/reference/reports/query) and [YouTube metric definitions](https://developers.google.com/youtube/analytics/metrics).
