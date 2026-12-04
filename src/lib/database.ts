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
  }
  Enums: { content_status: Status }
  CompositeTypes: Record<never, never>
} }
