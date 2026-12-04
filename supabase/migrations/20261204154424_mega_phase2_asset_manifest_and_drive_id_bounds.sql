alter table public.drive_asset_sources drop constraint drive_asset_sources_file_id_check,
  add constraint drive_asset_sources_file_id_check
    check (length(file_id) between 1 and 256 and file_id ~ '^[A-Za-z0-9_-]+$');

create function han_private.asset_manifest(org uuid, client uuid, after_asset uuid default null,
  cutoff timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare report_time timestamptz := coalesce(cutoff, statement_timestamp());
declare assets jsonb;
begin
  if not han_private.can_access(org,client) or not exists (
    select 1 from public.clients c where c.organization_id = org and c.id = client
  ) then raise exception 'Client access required' using errcode = '42501'; end if;
  if cutoff is null and after_asset is not null then raise exception 'Snapshot time is required' using errcode = '22023'; end if;
  if after_asset is null then
    insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
      values(org,client,auth.uid(),client,'asset.manifest_exported');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'contentId',v.content_id,'revision',v.attached_revision,
    'fileName',v.original_name,'mimeType',v.mime_type,'byteSize',v.byte_size,'sha256',v.sha256,'objectKey',v.object_key,
    'verifiedAt',r.verified_at,'scanStatus',r.scan_status,'driveSources',coalesce((
      select jsonb_agg(jsonb_build_object('connectionId',s.connection_id,'fileId',s.file_id,
        'version',s.file_version,'modifiedAt',s.modified_at) order by s.connection_id,s.file_id,s.file_version)
      from public.drive_asset_sources s where s.asset_id = v.id and s.linked_at <= report_time
    ),'[]'::jsonb)) order by v.id),'[]'::jsonb) into assets
  from (
    select a.* from public.asset_versions a
      where a.organization_id = org and a.client_id = client and a.ready_at <= report_time
        and (after_asset is null or a.id > after_asset) order by a.id limit 250
  ) v left join public.asset_verifications r on r.asset_id = v.id and r.verified_at <= report_time;
  return jsonb_build_object('snapshotAt',report_time,'assets',assets,'nextAsset',
    case when jsonb_array_length(assets) = 250 then assets->249->>'id' else null end);
end;
$$;
create function public.asset_manifest(org uuid, client uuid, after_asset uuid default null, cutoff timestamptz default null)
returns jsonb language sql security invoker set search_path = '' as $$
  select han_private.asset_manifest(org,client,after_asset,cutoff);
$$;
revoke execute on function han_private.asset_manifest(uuid,uuid,uuid,timestamptz),
  public.asset_manifest(uuid,uuid,uuid,timestamptz) from public, anon, authenticated, service_role;
grant execute on function han_private.asset_manifest(uuid,uuid,uuid,timestamptz),
  public.asset_manifest(uuid,uuid,uuid,timestamptz) to authenticated;
