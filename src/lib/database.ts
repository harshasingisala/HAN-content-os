export type Status = 'draft' | 'planned' | 'in_production' | 'internal_review' |
  'revision_required' | 'approved' | 'scheduled' | 'publishing' | 'published' |
  'failed' | 'cancelled' | 'archived'

type Scope = { organization_id: string; client_id: string }
export type Client = { id: string; organization_id: string; name: string; timezone: string; created_at: string }
export type Membership = { organization_id: string; user_id: string; role: 'owner' | 'admin'; active: boolean }
export type Campaign = Scope & { id: string; name: string; created_at: string }
export type Content = Scope & { id: string; campaign_id: string; title: string; brief: string; scheduled_at: string; status: Status; revision: number; updated_at: string }
export type TeamMember = { id: string; organization_id: string; name: string }
export type Task = Scope & { id: string; content_id: string; assignee_id: string; title: string; created_at: string }
export type Approval = Scope & { content_id: string; revision: number; decision: 'approved' | 'revision_required'; note: string; reviewer_id: string; created_at: string }
export type Asset = Scope & { id: string; content_id: string; attached_revision: number; original_name: string; mime_type: string; byte_size: number; sha256: string; uploader_id: string; ready_at: string | null; abandoned_at: string | null; cleaned_at: string | null; object_key: string; created_at: string }
type AssetVerification = Scope & { asset_id: string; verified_at: string; verified_by: string; byte_size: number; mime_type: string; sha256: string; scan_status: 'clean' | 'infected' | 'unavailable' | 'failed' }
export type Activity = { id: string; organization_id: string; client_id: string | null; actor_id: string; entity_id: string; event: string; revision: number | null; created_at: string }
export type SocialPlatform = 'instagram' | 'facebook' | 'linkedin' | 'youtube'
export type SocialAccount = Scope & { id: string; platform: SocialPlatform; name: string; connection_id: string | null;
  external_id: string | null; created_by: string; created_at: string }
export type PublicationVariant = Scope & { id: string; content_id: string; content_revision: number; account_id: string; version: number;
  caption: string; headline: string; description: string; hashtags: string; call_to_action: string; created_by: string; created_at: string }
export type PublicationAsset = Scope & { variant_id: string; asset_id: string; position: number }
export type PublicationApproval = Scope & { variant_id: string; approved_at: string; approved_by: string }
export type Publication = Scope & { id: string; variant_id: string; account_id: string; mode: 'manual' | 'automatic';
  status: 'scheduled' | 'cancelled' | 'manually_confirmed' | 'queued' | 'provider_confirmed' | 'provider_failed' | 'reconcile_required';
  scheduled_at: string; published_at: string | null; post_url: string | null; external_id: string | null;
  evidence_note: string | null; evidence_asset_id: string | null; confirmed_by: string | null }
export type PublicationDeliveryHistory = { publication_id:string;publication_status:string;scheduled_at:string;account_name:string;platform:SocialPlatform;
  job_status:'queued'|'running'|'retry'|'succeeded'|'blocked'|'dead'|null;attempt_count:number|null;max_attempts:number|null;next_attempt_at:string|null;
  attempt_number:number|null;attempt_outcome:'succeeded'|'blocked'|'retry'|'dead'|'lease_expired'|null;result_code:string|null;
  attempt_started_at:string|null;attempt_finished_at:string|null }
export type AnalyticsMetric = { code: string; label: string; unit: 'count' | 'seconds' | 'minutes' | 'ratio' | 'currency';
  aggregation: 'sum' | 'latest' | 'weighted_mean'; paid_breakdown: boolean; description: string; active: boolean }
export type AnalyticsSnapshot = Scope & { id: string; idempotency_key: string; source: string; source_label: string;
  integration_connection_id: string | null; period_start: string; period_end: string; collected_at: string; collected_by: string;
  status: 'complete' | 'partial' | 'failed'; collection_job_id: string | null; request_fingerprint: string | null }
export type AnalyticsObservation = Scope & { id: string; snapshot_id: string; campaign_id: string | null; content_id: string | null;
  account_id: string | null; publication_id: string | null; metric_code: string; metric_value: number; metric_period: string; currency_code: string | null;
  paid_type: 'organic' | 'paid' | 'unknown' | 'total'; provider_metric: string | null; observed_at: string }
export type AnalyticsGap = Scope & { id: string; snapshot_id: string; metric_code: string; reason: string; detail: string | null }
export type AnalyticsAggregate = { metric_code: string; label: string; unit: AnalyticsMetric['unit']; currency_code: string | null;
  paid_type: AnalyticsObservation['paid_type']; total: number; latest_at: string; source_count: number; source_labels: string[] }
export type AnalyticsCollectionStatus = { status: string; provider: string; period_start: string; period_end: string;
  attempt_count: number; due_at: string }
export type CrmStage = { id: string; organization_id: string; client_id: string; stage_key: string; label: string; position: number; active: boolean }
export type Lead = { id: string; organization_id: string; client_id: string; stage_id: string; assigned_to: string | null;
  campaign_id: string | null; full_name: string; email: string | null; phone: string | null; company: string | null;
  source: string; notes: string; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null;
  utm_term: string | null; utm_content: string | null; duplicate_of: string | null; created_at: string; updated_at: string; converted_at: string | null }
export type LeadDuplicateReview = Scope & { id: string; candidate_lead_id: string; matched_lead_id: string;
  decision: 'same_person'|'distinct_people'; note: string; reviewed_by: string; reviewed_at: string }
export type LeadActivity = { id: string; organization_id: string; client_id: string; lead_id: string; actor_id: string;
  kind: 'note' | 'call' | 'email' | 'meeting' | 'follow_up'; body: string; due_at: string | null; completed_at: string | null; created_at: string }
export type LeadAssignmentHistory = Scope & { id:string;lead_id:string;from_user_id:string|null;to_user_id:string|null;actor_id:string;created_at:string }
export type LeadAssignee = { user_id:string;display_label:string;role:'owner'|'admin' }
export type FinanceSummary = { currency_code: string; gross_sales: string; refunds: string; adjustments: string; net_sales: string;
  marketing_cost: string; attributed_revenue: string | null; unattributed_revenue: string | null; attribution_run_id: string | null; attribution_model: string | null }
export type FinanceLedgerEntry = { entry_id: string; entry_type: string; occurred_at: string; currency_code: string; amount: string;
  source: string; external_reference: string | null; original_transaction_id: string | null; lead_id: string | null;
  campaign_id: string | null; memo: string | null }
export type SalesTransaction=Scope & {id:string;record_type:'sale'|'refund'|'adjustment';occurred_at:string;currency_code:string;amount:string;
  original_transaction_id:string|null;lead_id:string|null;campaign_id:string|null;source:string;external_reference:string|null;memo:string;recorded_by:string;created_at:string}
export type MarketingCost=Scope & {id:string;incurred_on:string;currency_code:string;amount:string;source:string;campaign_id:string|null;
  external_reference:string|null;memo:string;recorded_by:string;created_at:string}
export type FinanceAttributionTotal = { campaign_id: string | null; currency_code: string; unattributed: boolean;
  allocated_revenue: string; transaction_count: number }
export type FinanceImportDuplicate = { row_number: number; existing_record: string; existing_kind: string }
export type FinanceReconciliation = { id: string; batch_id: string; category: 'client_sales'|'marketing_cost'; version: number;
  currency_code: string; source_total: string; imported_total: string; source_count: number; imported_count: number;
  discrepancy: string; matched: boolean; note: string; reconciled_at: string }
export type AiGeneration = Scope & { id: string; task: 'caption'|'adaptation'|'audit'|'analysis'|'strategy'|'experiment'; prompt_version: string; provider: 'openai'|'gemini'|'anthropic';
  model: string; input_tokens: number|null; output_tokens: number|null; input_cost_usd: string|null; output_cost_usd: string|null; total_cost_usd: string|null;
  output_data: Record<string,unknown>; review_status: 'pending'|'accepted'|'rejected';
  requested_by: string; created_at: string; reviewed_by: string|null; reviewed_at: string|null; brand_guidelines_version_id: string|null }
export type AiBrandGuidelineVersion = Scope & { id:string; version:number; guidelines:string; created_by:string; created_at:string }
export type AiGenerationEvidence=Scope & {generation_id:string;observation_id:string;created_at:string}
export type ReportSnapshot = Scope & { id: string; report_kind: 'internal'|'client_safe'; period_start: string; period_end: string;
  client_timezone: string; data: Record<string,unknown>; calculation_version: number; created_by: string; created_at: string }
export type IntegrationConnection = Scope & { id: string; provider: string; label: string;
  status: 'awaiting_authorization' | 'authorized' | 'reconnect_required' | 'disconnected';
  health: 'unverified' | 'healthy' | 'degraded' | 'unavailable'; created_by: string; created_at: string }
export type WebhookSubscription = Scope & { id:string;connection_id:string;target_url:string;event_types:string[];
  status:'awaiting_authorization'|'active'|'paused';created_by:string;created_at:string;updated_at:string }
export type CrmIntakeKey=Scope & {id:string;campaign_id:string|null;label:string;created_by:string;created_at:string;
  last_used_at:string|null;revoked_at:string|null}
export type LeadTouchpoint=Scope & {id:string;lead_id:string;campaign_id:string|null;occurred_at:string;source:string;utm_source:string|null;
  utm_medium:string|null;utm_campaign:string|null;utm_term:string|null;utm_content:string|null;recorded_by:string;created_at:string}
export type CampaignTrackingLink=Scope & {id:string;campaign_id:string;slug:string;label:string;channel:'qr'|'whatsapp'|'social'|'email'|'other';
  destination_url:string;status:'active'|'paused';created_by:string;created_at:string;updated_at:string;last_clicked_at:string|null}
export type CampaignLinkDailyVisit=Scope & {link_id:string;visit_day:string;visit_count:number;updated_at:string}

type Table<Row, Insert = never, Update = never> = { Row: Row; Insert: Insert; Update: Update; Relationships: [] }
export type Database = { public: {
  Tables: {
    organizations: Table<{ id: string; name: string }>
    admin_memberships: Table<Membership>
    clients: Table<Client, Pick<Client, 'organization_id' | 'name' | 'timezone'>, Pick<Client, 'name' | 'timezone'>>
    campaigns: Table<Campaign, Scope & { name: string }, { name: string }>
    content_items: Table<Content, Scope & Pick<Content, 'campaign_id' | 'title' | 'brief' | 'scheduled_at'>, Pick<Content, 'title' | 'brief' | 'scheduled_at'>>
    team_members: Table<TeamMember, Pick<TeamMember, 'organization_id' | 'name'>>
    tasks: Table<Task, Scope & Pick<Task, 'content_id' | 'assignee_id' | 'title'>>
    approvals: Table<Approval>
    asset_versions: Table<Asset>
    asset_verifications: Table<AssetVerification>
    activity_logs: Table<Activity>
    social_accounts: Table<SocialAccount, Scope & Pick<SocialAccount, 'platform' | 'name'>>
    publication_variants: Table<PublicationVariant>
    publication_variant_assets: Table<PublicationAsset>
    publication_approvals: Table<PublicationApproval>
    publications: Table<Publication>
    analytics_metric_dictionary: Table<AnalyticsMetric>
    analytics_snapshots: Table<AnalyticsSnapshot>
    analytics_observations: Table<AnalyticsObservation>
    analytics_metric_gaps: Table<AnalyticsGap>
    crm_pipeline_stages: Table<CrmStage>
    leads: Table<Lead>
    sales_transactions: Table<SalesTransaction>
    marketing_costs: Table<MarketingCost>
    lead_stage_history: Table<Scope & { id: string; lead_id: string; from_stage_id: string | null; to_stage_id: string;
      actor_id: string; note: string; created_at: string }>
    lead_activities: Table<LeadActivity>
    lead_assignment_history: Table<LeadAssignmentHistory>
    integration_connections: Table<IntegrationConnection>
    ai_generations: Table<AiGeneration>
    client_brand_guideline_versions: Table<AiBrandGuidelineVersion>
    ai_generation_evidence: Table<AiGenerationEvidence>
    report_snapshots: Table<ReportSnapshot>
    report_export_audit: Table<{ id: string; organization_id: string; client_id: string; report_id: string; export_format: 'csv'|'pdf'; actor_id: string; created_at: string }>
    webhook_subscriptions: Table<WebhookSubscription>
    crm_intake_keys: Table<CrmIntakeKey>
    lead_touchpoints: Table<LeadTouchpoint>
    campaign_tracking_links: Table<CampaignTrackingLink>
    campaign_link_daily_visits: Table<CampaignLinkDailyVisit>
    lead_duplicate_reviews: Table<LeadDuplicateReview>
  }
  Views: Record<never, never>
  Functions: {
    transition_content: { Args: { item: string; expected_revision: number; expected_status: Status; next_status: Status; review_note: string }; Returns: undefined }
    reserve_asset: { Args: { item: string; expected_revision: number; asset_name: string; media_type: string; asset_bytes: number; digest: string }; Returns: Asset }
    finish_asset: { Args: { asset: string }; Returns: undefined }
    abandon_asset: { Args: { asset: string }; Returns: string }
    finish_asset_cleanup: { Args: { asset: string }; Returns: undefined }
    asset_manifest: { Args: { org: string; client: string; after_asset?: string; cutoff?: string };
      Returns: { snapshotAt: string; assets: unknown[]; nextAsset: string | null } }
    create_publication_variant: { Args: { org: string; client: string; content: string; revision: number; social_account: string;
      previous: string | null; caption: string; headline: string; description: string; hashtags: string; call_to_action: string;
      assets: string[] }; Returns: string }
    change_manual_publication: { Args: { org: string; client: string; variant: string; action: 'approve' | 'schedule' | 'confirm' | 'cancel';
      scheduled?: string; published?: string; provider_ref?: string; public_link?: string; evidence?: string; attached_evidence?: string };
      Returns: string }
    automatic_publication: { Args: { org: string; client: string; variant: string; action: 'schedule' | 'cancel'; scheduled?: string };
      Returns: string }
    publication_delivery_history: { Args: { org:string;client:string }; Returns:PublicationDeliveryHistory[] }
    record_manual_analytics_snapshot: { Args: { org: string; client: string; snapshot: string; idempotency: string;
      period_from: string; period_to: string; metric: string; amount: number; currency?: string | null; paid?: string;
      dimension?: string; dimension_id?: string | null }; Returns: string }
    record_manual_publication_analytics: { Args: { org: string; client: string; snapshot: string; idempotency: string;
      period_from: string; period_to: string; metric: string; amount: number; currency?: string | null; paid?: string;
      publication: string }; Returns: string }
    analytics_aggregate: { Args: { org: string; client: string; period_from: string; period_to: string;
      dimension?: string; dimension_id?: string | null }; Returns: AnalyticsAggregate[] }
    request_analytics_sync: { Args: { org: string; client: string; account: string; request_id: string;
      period_from: string; period_to: string }; Returns: string }
    analytics_collection_status: { Args: { org: string; client: string; requested_job: string }; Returns: AnalyticsCollectionStatus[] }
    crm_create_lead: { Args: { org: string; client: string; lead_name: string; lead_email?: string | null; lead_phone?: string | null;
      lead_company?: string | null; lead_source?: string; lead_notes?: string; campaign?: string | null; assigned?: string | null;
      utm_source?: string | null; utm_medium?: string | null; utm_campaign?: string | null; utm_term?: string | null; utm_content?: string | null };
      Returns: string }
    crm_move_lead: { Args: { org: string; client: string; lead: string; next_stage: string; note?: string }; Returns: undefined }
    crm_assignment_directory: { Args: { org:string;client:string }; Returns:LeadAssignee[] }
    crm_assign_lead: { Args: { org:string;client:string;lead:string;assigned:string|null }; Returns:undefined }
    crm_record_activity: { Args: { org: string; client: string; lead: string; activity_kind: string; body: string; due?: string | null };
      Returns: string }
    crm_add_stage: { Args: { org: string; client: string; stage_label: string }; Returns: string }
    crm_complete_activity: { Args: { org: string; client: string; lead: string; activity: string }; Returns: undefined }
    crm_import_leads: { Args: { org: string; client: string; batch: string;
      records: Array<Record<string, string | boolean | null>> }; Returns: string[] }
    create_crm_intake_key: { Args: { org:string;client:string;key_id:string;secret_hash:string;key_label:string;campaign?:string|null }; Returns:string }
    revoke_crm_intake_key: { Args: { org:string;client:string;key_id:string }; Returns:undefined }
    ingest_signed_crm_lead: { Args: { p_key_id:string;p_sent_at:number;p_request_id:string;p_signature:string;p_raw_body:string }; Returns:string }
    crm_review_duplicate: { Args: { org:string;client:string;candidate:string;decision:'same_person'|'distinct_people';note?:string }; Returns:string }
    create_campaign_tracking_link: { Args:{org:string;client:string;link_id:string;slug_value:string;campaign:string;link_label:string;selected_channel:string;target_url:string}; Returns:string }
    set_campaign_tracking_link: { Args:{org:string;client:string;link_id:string;selected_status:string}; Returns:undefined }
    record_campaign_link_visit: { Args:{p_slug:string}; Returns:string }
    record_financial_transaction: { Args: { org: string; client: string; transaction_type: string; occurred: string; currency: string;
      amount_value: number | string; original?: string | null; lead?: string | null; campaign?: string | null; source?: string;
      external_ref?: string | null; memo?: string }; Returns: string }
    record_marketing_cost: { Args: { org: string; client: string; incurred: string; currency: string; amount_value: number | string;
      source?: string; campaign?: string | null; external_ref?: string | null; memo?: string }; Returns: string }
    record_lead_touchpoint: { Args: { org: string; client: string; lead: string; campaign?: string | null; occurred?: string;
      source?: string; utm_source?: string | null; utm_medium?: string | null; utm_campaign?: string | null;
      utm_term?: string | null; utm_content?: string | null }; Returns: string }
    import_finance_records: { Args: { org: string; client: string; batch: string;
      records: Array<Record<string, string | null>> }; Returns: string[] }
    finance_import_preview: { Args: { org: string; client: string; records: Array<Record<string, string | null>> };
      Returns: FinanceImportDuplicate[] }
    reconcile_finance_import: { Args: { org: string; client: string; batch: string; category: string; currency: string;
      source_total: number | string; source_count: number; note?: string }; Returns: string }
    finance_reconciliation_history: { Args: { org: string; client: string; batch: string }; Returns: FinanceReconciliation[] }
    run_revenue_attribution: { Args: { org: string; client: string; run: string; model: string; period_from: string;
      period_to: string; focus_campaign?: string | null }; Returns: number }
    finance_period_summary: { Args: { org: string; client: string; period_from: string; period_to: string }; Returns: FinanceSummary[] }
    finance_ledger_entries: { Args: { org: string; client: string; period_from: string; period_to: string }; Returns: FinanceLedgerEntry[] }
    finance_attribution_totals: { Args: { org: string; client: string; requested_run: string }; Returns: FinanceAttributionTotal[] }
    record_ai_generation: { Args: { org: string; client: string; generation: string; task_name: string; prompt_rev: string;
      selected_provider: string; selected_model: string; input_count: number|null; output_count: number|null; input_cost: string|null; output_cost: string|null;
      result: Record<string,unknown> }; Returns: string }
    save_client_brand_guidelines: { Args: { org:string; client:string; guidelines:string }; Returns:string }
    record_ai_generation_with_context: { Args: { org:string; client:string; generation:string; task_name:string; prompt_rev:string;
      selected_provider:string; selected_model:string; input_count:number|null; output_count:number|null; input_cost:string|null; output_cost:string|null;
      result:Record<string,unknown>; guidelines_version?:string|null }; Returns:string }
    record_ai_analysis: { Args: { org:string;client:string;generation:string;task_name:string;prompt_rev:string;selected_provider:string;
      selected_model:string;input_count:number|null;output_count:number|null;input_cost:string|null;output_cost:string|null;
      result:Record<string,unknown>;evidence_ids:string[] }; Returns:string }
    review_ai_generation: { Args: { org: string; client: string; generation: string; decision: 'accepted'|'rejected' }; Returns: undefined }
    create_report_snapshot: { Args: { org: string; client: string; report: string; report_kind: 'internal'|'client_safe';
      period_from: string; period_to: string }; Returns: string }
    record_report_export: { Args: { org: string; client: string; report: string; format: 'csv'|'pdf' }; Returns: string }
    configure_n8n_webhook: { Args: { org:string;client:string;connection:string;target:string;events:string[] }; Returns:string }
  }
  Enums: { content_status: Status }
  CompositeTypes: Record<never, never>
} }
