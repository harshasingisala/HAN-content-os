create table public.social_accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  platform text not null check (platform in ('instagram','facebook','linkedin','youtube')),
  name text not null check (length(btrim(name)) between 1 and 120),
  connection_id uuid,
  external_id text check (length(btrim(external_id)) between 1 and 255),
  created_by uuid not null default auth.uid() references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id,client_id,id),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  foreign key (organization_id,client_id,connection_id)
    references public.integration_connections(organization_id,client_id,id) on delete restrict,
  check (connection_id is null or external_id is not null)
);
create unique index social_accounts_manual_name on public.social_accounts(organization_id,client_id,platform,lower(btrim(name)))
  where connection_id is null;
create unique index social_accounts_external on public.social_accounts(organization_id,client_id,platform,external_id)
  where connection_id is not null;

create table public.publication_variants (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  content_id uuid not null,
  content_revision integer not null,
  account_id uuid not null,
  version integer not null check (version > 0),
  caption text not null check (length(caption) <= 5000),
  headline text not null default '' check (length(headline) <= 255),
  description text not null default '' check (length(description) <= 8000),
  hashtags text not null default '' check (length(hashtags) <= 1000),
  call_to_action text not null default '' check (length(call_to_action) <= 500),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id,client_id,id),
  unique (organization_id,client_id,id,account_id),
  unique (organization_id,client_id,content_id,account_id,version),
  foreign key (organization_id,client_id,content_id,content_revision)
    references public.content_revisions(organization_id,client_id,content_id,revision) on delete restrict,
  foreign key (organization_id,client_id,account_id) references public.social_accounts(organization_id,client_id,id) on delete restrict
);

create table public.publication_variant_assets (
  organization_id uuid not null,
  client_id uuid not null,
  variant_id uuid not null,
  asset_id uuid not null,
  position integer not null check (position between 1 and 20),
  primary key (variant_id,position),
  unique (variant_id,asset_id),
  foreign key (organization_id,client_id,variant_id) references public.publication_variants(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,asset_id) references public.asset_versions(organization_id,client_id,id) on delete restrict
);
create index publication_variant_assets_scope on public.publication_variant_assets(organization_id,client_id,variant_id);

create table public.publication_approvals (
  variant_id uuid primary key,
  organization_id uuid not null,
  client_id uuid not null,
  approved_by uuid not null references auth.users(id) on delete restrict,
  approved_at timestamptz not null default now(),
  foreign key (organization_id,client_id,variant_id) references public.publication_variants(organization_id,client_id,id) on delete restrict
);
create index publication_approvals_scope on public.publication_approvals(organization_id,client_id);

create table public.publications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  variant_id uuid not null unique,
  account_id uuid not null,
  status text not null check (status in ('scheduled','cancelled','manually_confirmed')),
  scheduled_at timestamptz not null,
  published_at timestamptz,
  external_id text check (length(external_id) between 1 and 255),
  post_url text check (length(post_url) <= 2000 and post_url ~ '^https://[^[:space:]/]+'),
  evidence_note text check (length(evidence_note) <= 2000),
  evidence_asset_id uuid,
  confirmed_by uuid references auth.users(id) on delete restrict,
  foreign key (organization_id,client_id,variant_id,account_id)
    references public.publication_variants(organization_id,client_id,id,account_id) on delete restrict,
  foreign key (variant_id) references public.publication_approvals(variant_id) on delete restrict,
  foreign key (organization_id,client_id,evidence_asset_id) references public.asset_versions(organization_id,client_id,id) on delete restrict,
  check ((status = 'manually_confirmed' and published_at is not null and confirmed_by is not null
    and (post_url is not null or external_id is not null or nullif(btrim(evidence_note),'') is not null))
    or (status <> 'manually_confirmed' and published_at is null and confirmed_by is null))
);
create index publications_calendar on public.publications(organization_id,client_id,scheduled_at,id);
create unique index publications_account_external on public.publications(organization_id,client_id,account_id,external_id)
  where external_id is not null;
create unique index publications_account_link on public.publications(organization_id,client_id,account_id,post_url)
  where post_url is not null;

do $$
declare relation text;
begin
  foreach relation in array array['social_accounts','publication_variants','publication_variant_assets','publication_approvals','publications']
  loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from public, anon, authenticated', relation);
    execute format('grant select on public.%I to authenticated', relation);
    execute format('create policy %I on public.%I for select to authenticated using (han_private.can_access(organization_id,client_id))',
      relation || '_read', relation);
  end loop;
end;
$$;

grant insert(organization_id,client_id,platform,name) on public.social_accounts to authenticated;
create policy social_accounts_insert on public.social_accounts for insert to authenticated
  with check (connection_id is null and external_id is null and created_by = auth.uid()
    and han_private.can_access(organization_id,client_id));

create function han_private.audit_social_account()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(new.organization_id,new.client_id,new.created_by,new.id,'publication.account_created');
  return new;
end;
$$;
revoke execute on function han_private.audit_social_account() from public, anon, authenticated, service_role;
create trigger social_account_audit after insert on public.social_accounts
  for each row execute function han_private.audit_social_account();

create function han_private.create_publication_variant(org uuid, client uuid, content uuid, revision integer,
  social_account uuid, previous uuid, caption text, headline text, description text,
  hashtags text, call_to_action text, assets uuid[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare item public.content_items;
declare current_variant public.publication_variants;
declare destination public.social_accounts;
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  select * into item from public.content_items c where c.id = content and c.organization_id = org and c.client_id = client for update;
  select * into destination from public.social_accounts a where a.id = social_account and a.organization_id = org and a.client_id = client;
  if item.id is null or destination.id is null then raise exception 'Content or account unavailable' using errcode = '42501'; end if;
  if item.revision <> revision or item.status in ('archived','cancelled') then
    raise exception 'Content revision changed' using errcode = '40001';
  end if;
  select * into current_variant from public.publication_variants v
    where v.organization_id = org and v.client_id = client and v.content_id = content and v.account_id = social_account
    order by v.version desc limit 1;
  if current_variant.id is distinct from previous then raise exception 'Variant changed' using errcode = '40001'; end if;
  if caption is null or char_length(caption) > (case destination.platform
      when 'instagram' then 2200 when 'linkedin' then 3000 else 5000 end) then
    raise exception 'Caption exceeds the supported destination limit' using errcode = '22023';
  end if;
  if assets is null or cardinality(assets) > 20 or array_position(assets,null) is not null or exists (
    select 1 from unnest(assets) as candidate(id) where not exists (
      select 1 from public.asset_versions a where a.id = candidate.id and a.organization_id = org and a.client_id = client
        and a.content_id = content and a.attached_revision = revision and a.ready_at is not null
        and not han_private.asset_malware_detected(a.object_key)
    )
  ) then raise exception 'Use ready assets from this revision' using errcode = '22023'; end if;
  if not exists (select 1 from unnest(assets))
    and nullif(btrim(coalesce(caption,'') || coalesce(headline,'') || coalesce(description,'')), '') is null then
    raise exception 'Enter publication copy or select media' using errcode = '22023';
  end if;
  insert into public.publication_variants(organization_id,client_id,content_id,content_revision,account_id,version,
    caption,headline,description,hashtags,call_to_action,created_by)
  values(org,client,content,revision,social_account,coalesce(current_variant.version,0)+1,caption,headline,description,
    hashtags,call_to_action,auth.uid()) returning id into result;
  insert into public.publication_variant_assets(organization_id,client_id,variant_id,asset_id,position)
    select org,client,result,source.asset_id,source.position::integer from unnest(assets) with ordinality as source(asset_id,position);
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event,revision)
    values(org,client,auth.uid(),result,'publication.variant_created',revision);
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,result,gen_random_uuid(),'publication.variant_created');
  return result;
end;
$$;

create function public.create_publication_variant(org uuid, client uuid, content uuid, revision integer,
  social_account uuid, previous uuid, caption text, headline text, description text,
  hashtags text, call_to_action text, assets uuid[])
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.create_publication_variant(org,client,content,revision,social_account,previous,caption,
    headline,description,hashtags,call_to_action,assets);
$$;

create function han_private.change_manual_publication(org uuid, client uuid, variant uuid, action text,
  scheduled timestamptz default null, published timestamptz default null, provider_ref text default null,
  public_link text default null, evidence text default null, attached_evidence uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare selected public.publication_variants;
declare item public.content_items;
declare current_job public.publications;
declare approval public.publication_approvals;
declare entity uuid := variant;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  select * into selected from public.publication_variants v where v.id = variant and v.organization_id = org and v.client_id = client;
  if not found then raise exception 'Variant unavailable' using errcode = '42501'; end if;
  select * into item from public.content_items c where c.id = selected.content_id for update;
  select * into current_job from public.publications p where p.variant_id = selected.id for update;
  if action = 'cancel' then
    if current_job.status is distinct from 'scheduled' then raise exception 'Publication is not scheduled' using errcode = '22023'; end if;
    update public.publications p set status = 'cancelled' where p.id = current_job.id;
    entity := current_job.id;
  else
    if item.status <> 'approved' or item.revision <> selected.content_revision or exists (
      select 1 from public.publication_variants newer where newer.organization_id = org and newer.client_id = client
        and newer.content_id = selected.content_id and newer.account_id = selected.account_id and newer.version > selected.version
    ) or exists (
      select 1 from public.publication_variant_assets va join public.asset_verifications av on av.asset_id = va.asset_id
        where va.variant_id = variant and av.scan_status = 'infected'
    ) then raise exception 'Approval is stale or media is unavailable' using errcode = '40001'; end if;

    select * into approval from public.publication_approvals a where a.variant_id = variant;
    if action = 'approve' then
      if approval.variant_id is not null then return variant; end if;
      insert into public.publication_approvals(variant_id,organization_id,client_id,approved_by)
        values(variant,org,client,auth.uid());
    elsif approval.variant_id is null then
      raise exception 'Exact variant approval required' using errcode = '42501';
    elsif action = 'schedule' then
      if scheduled is null or current_job.status = 'manually_confirmed' then
        raise exception 'Choose a schedule for an unpublished variant' using errcode = '22023';
      end if;
      insert into public.publications(organization_id,client_id,variant_id,account_id,status,scheduled_at)
        values(org,client,variant,selected.account_id,'scheduled',scheduled)
        on conflict (variant_id) do update set status = 'scheduled', scheduled_at = excluded.scheduled_at
        returning id into entity;
    elsif action = 'confirm' then
      if current_job.status = 'manually_confirmed' then
        if current_job.published_at = published and current_job.external_id is not distinct from nullif(btrim(provider_ref),'')
          and current_job.post_url is not distinct from nullif(btrim(public_link),'')
          and current_job.evidence_note is not distinct from nullif(btrim(evidence),'')
          and current_job.evidence_asset_id is not distinct from attached_evidence then return current_job.id; end if;
        raise exception 'Publication confirmation is already recorded' using errcode = '23505';
      end if;
      if current_job.status is distinct from 'scheduled' or published is null or published < approval.approved_at
        or published > clock_timestamp() + interval '2 minutes' then
        raise exception 'Record an actual publishing time after approval on a scheduled publication' using errcode = '22023';
      end if;
      if attached_evidence is not null and not exists (
        select 1 from public.asset_versions a where a.id = attached_evidence and a.organization_id = org and a.client_id = client
          and a.content_id = selected.content_id and a.attached_revision = selected.content_revision
          and a.ready_at is not null and not han_private.asset_malware_detected(a.object_key)
      ) then raise exception 'Evidence asset unavailable' using errcode = '42501'; end if;
      update public.publications p set status = 'manually_confirmed', published_at = published,
        external_id = nullif(btrim(provider_ref),''), post_url = nullif(btrim(public_link),''),
        evidence_note = nullif(btrim(evidence),''), evidence_asset_id = attached_evidence, confirmed_by = auth.uid()
        where p.id = current_job.id;
      entity := current_job.id;
    else raise exception 'Unknown publishing action' using errcode = '22023'; end if;
  end if;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event,revision)
    values(org,client,auth.uid(),entity,'publication.' || action,selected.content_revision);
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,entity,gen_random_uuid(),'publication.' || action);
  return entity;
end;
$$;

create function public.change_manual_publication(org uuid, client uuid, variant uuid, action text,
  scheduled timestamptz default null, published timestamptz default null, provider_ref text default null,
  public_link text default null, evidence text default null, attached_evidence uuid default null)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.change_manual_publication(org,client,variant,action,scheduled,published,provider_ref,
    public_link,evidence,attached_evidence);
$$;

revoke execute on function han_private.create_publication_variant(uuid,uuid,uuid,integer,uuid,uuid,text,text,text,text,text,uuid[]),
  public.create_publication_variant(uuid,uuid,uuid,integer,uuid,uuid,text,text,text,text,text,uuid[]),
  han_private.change_manual_publication(uuid,uuid,uuid,text,timestamptz,timestamptz,text,text,text,uuid),
  public.change_manual_publication(uuid,uuid,uuid,text,timestamptz,timestamptz,text,text,text,uuid)
  from public, anon, authenticated, service_role;
grant execute on function han_private.create_publication_variant(uuid,uuid,uuid,integer,uuid,uuid,text,text,text,text,text,uuid[]),
  public.create_publication_variant(uuid,uuid,uuid,integer,uuid,uuid,text,text,text,text,text,uuid[]),
  han_private.change_manual_publication(uuid,uuid,uuid,text,timestamptz,timestamptz,text,text,text,uuid),
  public.change_manual_publication(uuid,uuid,uuid,text,timestamptz,timestamptz,text,text,text,uuid) to authenticated;
