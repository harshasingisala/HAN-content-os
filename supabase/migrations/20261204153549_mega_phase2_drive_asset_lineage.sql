create table public.drive_asset_sources (
  organization_id uuid not null,
  client_id uuid not null,
  asset_id uuid not null,
  connection_id uuid not null,
  file_id text not null check (file_id ~ '^[A-Za-z0-9_-]{1,256}$'),
  file_version text not null check (file_version ~ '^[0-9]{1,32}$'),
  modified_at timestamptz,
  linked_at timestamptz not null default now(),
  primary key (asset_id,connection_id,file_id,file_version),
  foreign key (organization_id,client_id,asset_id)
    references public.asset_versions(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,connection_id)
    references public.integration_connections(organization_id,client_id,id) on delete restrict
);
alter table public.drive_asset_sources enable row level security;
revoke all on public.drive_asset_sources from public, anon, authenticated, service_role;
grant select on public.drive_asset_sources to authenticated;
create policy drive_asset_sources_read on public.drive_asset_sources for select to authenticated
  using (han_private.can_access(organization_id,client_id));

create function han_jobs.link_drive_asset(org uuid, client uuid, connection uuid, actor uuid, aal text,
  asset uuid, source_file text, source_version text, source_modified timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not han_jobs.drive_access(org,client,actor,aal) or not exists (
    select 1 from public.integration_connections c where c.id = connection and c.organization_id = org
      and c.client_id = client and c.provider = 'drive' and c.status = 'authorized'
  ) or not exists (
    select 1 from public.asset_versions a where a.id = asset and a.organization_id = org and a.client_id = client
      and a.uploader_id = actor and a.ready_at is not null
  ) then raise exception 'Drive asset unavailable' using errcode = '42501'; end if;
  insert into public.drive_asset_sources(organization_id,client_id,asset_id,connection_id,file_id,file_version,modified_at)
    values(org,client,asset,connection,source_file,source_version,source_modified)
    on conflict do nothing;
  if found then
    insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
      values(org,client,actor,asset,'asset.drive_imported');
    insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
      values (org,client,asset,gen_random_uuid(),'asset.drive_imported');
  end if;
end;
$$;
revoke execute on function han_jobs.link_drive_asset(uuid,uuid,uuid,uuid,text,uuid,text,text,timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function han_jobs.link_drive_asset(uuid,uuid,uuid,uuid,text,uuid,text,text,timestamptz)
  to han_drive_service;
