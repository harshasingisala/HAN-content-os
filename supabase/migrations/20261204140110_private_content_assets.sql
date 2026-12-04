insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('han-content-private','han-content-private',false,20971520,array['image/png','image/jpeg','image/webp']);

create table public.asset_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  content_id uuid not null,
  attached_revision integer not null,
  original_name text not null check (length(btrim(original_name)) between 1 and 255),
  mime_type text not null check (mime_type in ('image/png','image/jpeg','image/webp')),
  byte_size integer not null check (byte_size between 1 and 20971520),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  uploader_id uuid not null references auth.users(id) on delete restrict,
  ready_at timestamptz,
  created_at timestamptz not null default now(),
  object_key text generated always as (organization_id::text || '/' || client_id::text || '/' || id::text) stored unique,
  foreign key (organization_id,client_id,content_id,attached_revision)
    references public.content_revisions(organization_id,client_id,content_id,revision) on delete restrict
);
create index asset_versions_content on public.asset_versions(organization_id,client_id,content_id,attached_revision);
create unique index asset_versions_reuse on public.asset_versions(content_id,attached_revision,uploader_id,sha256);

alter table public.asset_versions enable row level security;
revoke all on public.asset_versions from public, anon, authenticated;
grant select on public.asset_versions to authenticated;
create policy asset_versions_read on public.asset_versions for select to authenticated
using (han_private.can_access(organization_id,client_id) and (ready_at is not null or uploader_id = (select auth.uid())));

create function han_private.reserve_asset(item uuid, expected_revision integer,
  asset_name text, media_type text, asset_bytes integer, digest text)
returns public.asset_versions language plpgsql security definer set search_path = '' as $$
declare
  current_item public.content_items%rowtype;
  reserved public.asset_versions%rowtype;
begin
  select * into current_item from public.content_items c
  where c.id = item and han_private.can_access(c.organization_id,c.client_id) for update;
  if not found then raise exception 'Content unavailable' using errcode = '42501'; end if;
  if current_item.revision is distinct from expected_revision or current_item.status not in ('draft','planned','in_production') then
    raise exception 'Assets can be attached only to the current editable revision' using errcode = '22023';
  end if;
  select * into reserved from public.asset_versions a where a.content_id = item
    and a.attached_revision = current_item.revision and a.uploader_id = auth.uid() and a.sha256 = digest;
  if found then return reserved; end if;
  insert into public.asset_versions
    (organization_id,client_id,content_id,attached_revision,original_name,mime_type,byte_size,sha256,uploader_id)
  values
    (current_item.organization_id,current_item.client_id,item,current_item.revision,asset_name,media_type,asset_bytes,digest,auth.uid())
  returning * into reserved;
  return reserved;
end;
$$;

create function han_private.can_upload_asset(path text) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.asset_versions a join public.content_items c on c.id = a.content_id
    where a.object_key = path and a.uploader_id = (select auth.uid()) and a.ready_at is null
      and c.revision = a.attached_revision and c.status in ('draft','planned','in_production')
  );
$$;

create function han_private.finish_asset(asset uuid) returns void language plpgsql
security definer set search_path = '' as $$
declare
  reserved public.asset_versions%rowtype;
  current_item public.content_items%rowtype;
begin
  select * into reserved from public.asset_versions a
  where a.id = asset and a.uploader_id = auth.uid() and han_private.can_access(a.organization_id,a.client_id);
  if not found then raise exception 'Asset unavailable' using errcode = '42501'; end if;
  select * into current_item from public.content_items c where c.id = reserved.content_id for update;
  select * into reserved from public.asset_versions a where a.id = asset;
  if reserved.ready_at is not null then return; end if;
  if current_item.revision <> reserved.attached_revision or current_item.status not in ('draft','planned','in_production') then
    raise exception 'Content changed. Upload to the current editable revision.' using errcode = '40001';
  end if;
  if not exists (
    select 1 from storage.objects o where o.bucket_id = 'han-content-private' and o.name = reserved.object_key
    and o.owner_id = reserved.uploader_id::text
    and o.metadata->>'size' = reserved.byte_size::text and o.metadata->>'mimetype' = reserved.mime_type
  ) then
    raise exception 'Uploaded object does not match the reservation' using errcode = '22023';
  end if;
  update public.asset_versions set ready_at = statement_timestamp() where id = asset;
  insert into public.activity_logs (organization_id,client_id,actor_id,entity_id,event,revision)
  values (reserved.organization_id,reserved.client_id,auth.uid(),asset,'asset.attached',reserved.attached_revision);
end;
$$;

create function public.reserve_asset(item uuid,expected_revision integer,asset_name text,media_type text,asset_bytes integer,digest text)
returns public.asset_versions language sql security invoker set search_path = '' as $$
  select han_private.reserve_asset(item,expected_revision,asset_name,media_type,asset_bytes,digest);
$$;
create function public.finish_asset(asset uuid) returns void language sql security invoker set search_path = '' as $$
  select han_private.finish_asset(asset);
$$;

revoke execute on function han_private.reserve_asset(uuid,integer,text,text,integer,text), han_private.finish_asset(uuid),
  han_private.can_upload_asset(text), public.reserve_asset(uuid,integer,text,text,integer,text), public.finish_asset(uuid)
from public, anon, authenticated;
grant execute on function han_private.reserve_asset(uuid,integer,text,text,integer,text), han_private.finish_asset(uuid),
  han_private.can_upload_asset(text), public.reserve_asset(uuid,integer,text,text,integer,text), public.finish_asset(uuid)
to authenticated;

create policy han_private_object_insert on storage.objects for insert to authenticated
with check (bucket_id = 'han-content-private' and han_private.can_upload_asset(name));

create policy han_private_object_read on storage.objects for select to authenticated
using (bucket_id = 'han-content-private' and exists (
  select 1 from public.asset_versions a where a.object_key = name and a.ready_at is not null
));
