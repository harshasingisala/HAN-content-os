alter table public.asset_versions
  add column abandoned_at timestamptz,
  add column cleaned_at timestamptz,
  drop constraint asset_versions_mime_type_check,
  drop constraint asset_versions_byte_size_check,
  add constraint asset_versions_media_bounds check (
    (mime_type in ('image/png','image/jpeg','image/webp') and byte_size between 1 and 20971520)
    or (mime_type = 'video/mp4' and byte_size between 1 and 52428800)
  ),
  add constraint asset_versions_not_ready_and_abandoned check (ready_at is null or abandoned_at is null),
  add constraint asset_versions_cleanup_requires_abandonment check (cleaned_at is null or abandoned_at is not null);

update storage.buckets set file_size_limit = 52428800,
  allowed_mime_types = array['image/png','image/jpeg','image/webp','video/mp4']
where id = 'han-content-private';

drop index public.asset_versions_reuse;
create unique index asset_versions_reuse on public.asset_versions(content_id,attached_revision,uploader_id,sha256)
  where abandoned_at is null;

create or replace function han_private.reserve_asset(item uuid,expected_revision integer,
  asset_name text, media_type text, asset_bytes integer, digest text)
returns public.asset_versions language plpgsql security definer set search_path = '' as $$
declare current_item public.content_items;
declare reserved public.asset_versions;
begin
  select * into current_item from public.content_items c
    where c.id = item and han_private.can_access(c.organization_id,c.client_id) for update;
  if not found then raise exception 'Content unavailable' using errcode = '42501'; end if;
  if current_item.revision is distinct from expected_revision or current_item.status not in ('draft','planned','in_production') then
    raise exception 'Assets can be attached only to the current editable revision' using errcode = '22023';
  end if;
  select * into reserved from public.asset_versions a where a.content_id = item
    and a.attached_revision = current_item.revision and a.uploader_id = auth.uid() and a.sha256 = digest
    and a.abandoned_at is null;
  if found then return reserved; end if;
  insert into public.asset_versions
    (organization_id,client_id,content_id,attached_revision,original_name,mime_type,byte_size,sha256,uploader_id)
    values(current_item.organization_id,current_item.client_id,item,current_item.revision,asset_name,media_type,asset_bytes,digest,auth.uid())
    returning * into reserved;
  return reserved;
end;
$$;

create or replace function han_private.can_upload_asset(path text) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.asset_versions a join public.content_items c on c.id = a.content_id
    where a.object_key = path and a.uploader_id = (select auth.uid()) and a.ready_at is null
      and a.abandoned_at is null and c.revision = a.attached_revision
      and c.status in ('draft','planned','in_production')
  );
$$;

create or replace function han_private.finish_asset(asset uuid) returns void language plpgsql
security definer set search_path = '' as $$
declare reserved public.asset_versions;
declare current_item public.content_items;
begin
  select * into reserved from public.asset_versions a
    where a.id = asset and a.uploader_id = auth.uid() and han_private.can_access(a.organization_id,a.client_id);
  if not found then raise exception 'Asset unavailable' using errcode = '42501'; end if;
  select * into current_item from public.content_items c where c.id = reserved.content_id for update;
  select * into reserved from public.asset_versions a where a.id = asset for update;
  if reserved.ready_at is not null then return; end if;
  if reserved.abandoned_at is not null or current_item.revision <> reserved.attached_revision
    or current_item.status not in ('draft','planned','in_production') then
    raise exception 'Reserve a new upload for the current editable revision.' using errcode = '40001';
  end if;
  if not exists (
    select 1 from storage.objects o where o.bucket_id = 'han-content-private' and o.name = reserved.object_key
      and o.owner_id = reserved.uploader_id::text
      and o.metadata->>'size' = reserved.byte_size::text and o.metadata->>'mimetype' = reserved.mime_type
  ) then raise exception 'Uploaded object does not match the reservation' using errcode = '22023'; end if;
  update public.asset_versions set ready_at = statement_timestamp() where id = asset;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event,revision)
    values(reserved.organization_id,reserved.client_id,auth.uid(),asset,'asset.attached',reserved.attached_revision);
end;
$$;

create function han_private.abandon_asset(asset uuid) returns text language plpgsql
security definer set search_path = '' as $$
declare reserved public.asset_versions;
begin
  select * into reserved from public.asset_versions a where a.id = asset and a.uploader_id = auth.uid()
    and han_private.can_access(a.organization_id,a.client_id) for update;
  if not found or reserved.ready_at is not null then
    raise exception 'Pending asset unavailable' using errcode = '42501';
  end if;
  if reserved.abandoned_at is null then
    update public.asset_versions set abandoned_at = clock_timestamp() where id = asset;
    insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event,revision)
      values(reserved.organization_id,reserved.client_id,auth.uid(),asset,'asset.reservation_abandoned',reserved.attached_revision);
  end if;
  return reserved.object_key;
end;
$$;
create function public.abandon_asset(asset uuid) returns text language sql security invoker set search_path = '' as $$
  select han_private.abandon_asset(asset);
$$;
revoke execute on function han_private.abandon_asset(uuid), public.abandon_asset(uuid) from public, anon, authenticated;
grant execute on function han_private.abandon_asset(uuid), public.abandon_asset(uuid) to authenticated;

create function han_private.can_remove_abandoned_asset(path text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from public.asset_versions a where a.object_key = path
    and a.uploader_id = (select auth.uid()) and a.abandoned_at is not null and a.ready_at is null);
$$;
revoke execute on function han_private.can_remove_abandoned_asset(text) from public, anon, authenticated;
grant execute on function han_private.can_remove_abandoned_asset(text) to authenticated;
create policy han_abandoned_object_read on storage.objects for select to authenticated
  using (bucket_id = 'han-content-private' and han_private.can_remove_abandoned_asset(name));
create policy han_abandoned_object_delete on storage.objects for delete to authenticated
  using (bucket_id = 'han-content-private' and han_private.can_remove_abandoned_asset(name));

create function han_private.finish_asset_cleanup(asset uuid) returns void language plpgsql
security definer set search_path = '' as $$
declare abandoned public.asset_versions;
begin
  select * into abandoned from public.asset_versions a where a.id = asset and a.uploader_id = auth.uid()
    and a.abandoned_at is not null and a.ready_at is null and han_private.can_access(a.organization_id,a.client_id) for update;
  if not found then raise exception 'Abandoned asset unavailable' using errcode = '42501'; end if;
  if exists (select 1 from storage.objects o where o.bucket_id = 'han-content-private' and o.name = abandoned.object_key) then
    raise exception 'Remove the private object before closing its reservation' using errcode = '22023';
  end if;
  if abandoned.cleaned_at is null then
    update public.asset_versions set cleaned_at = clock_timestamp() where id = asset;
    insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event,revision)
      values(abandoned.organization_id,abandoned.client_id,auth.uid(),asset,'asset.reservation_cleaned',abandoned.attached_revision);
  end if;
end;
$$;
create function public.finish_asset_cleanup(asset uuid) returns void language sql security invoker set search_path = '' as $$
  select han_private.finish_asset_cleanup(asset);
$$;
revoke execute on function han_private.finish_asset_cleanup(uuid), public.finish_asset_cleanup(uuid)
  from public, anon, authenticated;
grant execute on function han_private.finish_asset_cleanup(uuid), public.finish_asset_cleanup(uuid) to authenticated;
