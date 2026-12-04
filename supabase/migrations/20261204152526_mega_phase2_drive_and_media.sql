-- Keep the Phase 1 asset row, object key and client-reported digest as history.
-- Add trusted server verification as separate metadata for downstream consumers.
alter table public.asset_versions add constraint asset_versions_scope_id
  unique (organization_id,client_id,id);

create table public.asset_verifications (
  asset_id uuid primary key,
  organization_id uuid not null,
  client_id uuid not null,
  verified_by uuid not null references auth.users(id) on delete restrict,
  verified_at timestamptz not null default now(),
  byte_size bigint not null check (byte_size > 0),
  mime_type text not null,
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  scan_status text not null check (scan_status in ('clean','infected','unavailable','failed')),
  foreign key (organization_id,client_id,asset_id)
    references public.asset_versions(organization_id,client_id,id) on delete restrict
);
alter table public.asset_verifications enable row level security;
revoke all on public.asset_verifications from public, anon, authenticated;
grant select on public.asset_verifications to authenticated;
create policy asset_verifications_read on public.asset_verifications for select to authenticated
  using (han_private.can_access(organization_id,client_id));

create function han_private.asset_malware_detected(path text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from public.asset_versions v
    join public.asset_verifications r on r.asset_id = v.id
    where v.object_key = path and r.scan_status = 'infected');
$$;
revoke execute on function han_private.asset_malware_detected(text) from public, anon, authenticated, service_role;
grant execute on function han_private.asset_malware_detected(text) to authenticated;
create policy han_deny_infected_object on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'han-content-private' or not han_private.asset_malware_detected(name));

do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'han_media_verifier') then
    create role han_media_verifier nologin noinherit;
  elsif exists (select 1 from pg_catalog.pg_roles where rolname = 'han_media_verifier'
    and (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)) then
    raise exception 'Existing han_media_verifier role has unexpected privileges';
  end if;
end;
$$;

grant usage on schema han_jobs to han_media_verifier;
create function han_jobs.record_asset_verification(org uuid, client uuid, asset uuid, actor uuid,
  session_aal text, size_bytes bigint, media_type text, digest text, scan text)
returns void language plpgsql security definer set search_path = '' as $$
declare original public.asset_versions;
begin
  if not exists (select 1 from public.admin_memberships m where m.organization_id = org
    and m.user_id = actor and m.active and (m.role = 'owner' or exists (
      select 1 from public.admin_client_access a where a.organization_id = org
        and a.client_id = client and a.user_id = actor)))
    or (session_aal is distinct from 'aal2' and exists (
      select 1 from auth.mfa_factors f where f.user_id = actor and f.status = 'verified')) then
    raise exception 'Client access required' using errcode = '42501';
  end if;

  select * into original from public.asset_versions v where v.id = asset
    and v.organization_id = org and v.client_id = client and v.ready_at is not null for share;
  if not found then raise exception 'Asset unavailable' using errcode = '42501'; end if;
  if original.byte_size is distinct from size_bytes or original.mime_type is distinct from media_type
     or original.sha256 is distinct from digest then
    raise exception 'Verified file does not match the finalized asset' using errcode = '22023';
  end if;

  insert into public.asset_verifications(asset_id,organization_id,client_id,verified_by,byte_size,mime_type,sha256,scan_status)
    values(asset,org,client,actor,size_bytes,media_type,digest,scan)
    on conflict (asset_id) do update set scan_status = excluded.scan_status,
      verified_by = excluded.verified_by, verified_at = clock_timestamp()
    where public.asset_verifications.scan_status is distinct from excluded.scan_status
      and (public.asset_verifications.scan_status in ('failed','unavailable') or excluded.scan_status = 'infected');
  if found then
    insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
      values(org,client,actor,asset,'asset.verified');
    insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
      values (org,client,asset,gen_random_uuid(),'asset.verified',jsonb_build_object('scan',scan));
  end if;
end;
$$;
revoke execute on function han_jobs.record_asset_verification(uuid,uuid,uuid,uuid,text,bigint,text,text,text)
  from public, anon, authenticated, service_role, han_worker;
grant execute on function han_jobs.record_asset_verification(uuid,uuid,uuid,uuid,text,bigint,text,text,text)
  to han_media_verifier;

create table han_jobs.drive_authorizations (
  state_hash text primary key check (state_hash ~ '^[a-f0-9]{64}$'),
  browser_hash text not null check (browser_hash ~ '^[a-f0-9]{64}$'),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  actor_id uuid not null references auth.users(id) on delete restrict,
  session_aal text not null check (session_aal in ('aal1','aal2')),
  key_version text not null,
  nonce bytea not null check (octet_length(nonce) = 12),
  ciphertext bytea not null,
  tag bytea not null check (octet_length(tag) = 16),
  expires_at timestamptz not null default (clock_timestamp() + interval '10 minutes'),
  consumed_at timestamptz,
  foreign key (organization_id,client_id,connection_id)
    references public.integration_connections(organization_id,client_id,id) on delete restrict
);
create index drive_authorizations_connection on han_jobs.drive_authorizations(connection_id, expires_at);
alter table han_jobs.drive_authorizations enable row level security;
revoke all on han_jobs.drive_authorizations from public, anon, authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'han_drive_service') then
    create role han_drive_service nologin noinherit;
  elsif exists (select 1 from pg_catalog.pg_roles where rolname = 'han_drive_service'
    and (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)) then
    raise exception 'Existing han_drive_service role has unexpected privileges';
  end if;
end;
$$;
grant usage on schema han_jobs to han_drive_service;

create function han_jobs.drive_access(org uuid, client uuid, actor uuid, aal text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from public.admin_memberships m where m.organization_id = org
    and m.user_id = actor and m.active and (m.role = 'owner' or exists (
      select 1 from public.admin_client_access a where a.organization_id = org
        and a.client_id = client and a.user_id = actor)))
    and (aal = 'aal2' or not exists (
      select 1 from auth.mfa_factors f where f.user_id = actor and f.status = 'verified'));
$$;

create function han_jobs.begin_drive(org uuid, client uuid, connection uuid, actor uuid, aal text,
  state text, browser text, version text, iv bytea, secret bytea, auth_tag bytea)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not han_jobs.drive_access(org,client,actor,aal) or not exists (
    select 1 from public.integration_connections c where c.id = connection and c.organization_id = org
      and c.client_id = client and c.provider = 'drive' and c.status in ('awaiting_authorization','reconnect_required')
  ) then raise exception 'Drive connection unavailable' using errcode = '42501'; end if;
  delete from han_jobs.drive_authorizations a where a.connection_id = connection and a.expires_at <= clock_timestamp();
  insert into han_jobs.drive_authorizations(state_hash,browser_hash,organization_id,client_id,connection_id,
    actor_id,session_aal,key_version,nonce,ciphertext,tag)
    values(state,browser,org,client,connection,actor,aal,version,iv,secret,auth_tag);
end;
$$;

create function han_jobs.consume_drive(state text, browser text)
returns table(organization_id uuid,client_id uuid,connection_id uuid,key_version text,nonce bytea,ciphertext bytea,tag bytea)
language sql security definer set search_path = '' as $$
  update han_jobs.drive_authorizations a set consumed_at = clock_timestamp()
    where a.state_hash = state and a.browser_hash = browser and a.consumed_at is null
      and a.expires_at > clock_timestamp()
      and han_jobs.drive_access(a.organization_id,a.client_id,a.actor_id,a.session_aal)
      and exists (select 1 from public.integration_connections c where c.id = a.connection_id
        and c.status in ('awaiting_authorization','reconnect_required'))
    returning a.organization_id,a.client_id,a.connection_id,a.key_version,a.nonce,a.ciphertext,a.tag;
$$;

create function han_jobs.finish_drive(state text, browser text, version text, iv bytea, secret bytea, auth_tag bytea)
returns boolean language plpgsql security definer set search_path = '' as $$
declare request han_jobs.drive_authorizations;
begin
  select * into request from han_jobs.drive_authorizations a
    where a.state_hash = state and a.browser_hash = browser and a.consumed_at is not null and a.expires_at > clock_timestamp()
    for update;
  if not found or not han_jobs.drive_access(request.organization_id,request.client_id,request.actor_id,request.session_aal) then
    return false;
  end if;
  update public.integration_connections c set status = 'authorized', health = 'unverified', checked_at = null
    where c.id = request.connection_id and c.status in ('awaiting_authorization','reconnect_required');
  if not found then return false; end if;
  insert into han_jobs.credentials(connection_id,organization_id,client_id,key_version,nonce,ciphertext,tag)
    values (request.connection_id,request.organization_id,request.client_id,version,iv,secret,auth_tag)
    on conflict (connection_id) do update set key_version=excluded.key_version, nonce=excluded.nonce,
      ciphertext=excluded.ciphertext,tag=excluded.tag,stored_at=clock_timestamp();
  delete from han_jobs.drive_authorizations where state_hash = state;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values (request.organization_id,request.client_id,request.actor_id,request.connection_id,'integration.authorized');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values (request.organization_id,request.client_id,request.connection_id,gen_random_uuid(),'integration.authorized');
  return true;
end;
$$;

create function han_jobs.read_drive(org uuid, client uuid, connection uuid, actor uuid, aal text)
returns table(key_version text,nonce bytea,ciphertext bytea,tag bytea)
language sql security definer set search_path = '' as $$
  select k.key_version,k.nonce,k.ciphertext,k.tag
    from han_jobs.credentials k join public.integration_connections c on c.id = k.connection_id
    where k.organization_id = org and k.client_id = client and k.connection_id = connection
      and c.provider = 'drive' and c.status = 'authorized' and han_jobs.drive_access(org,client,actor,aal);
$$;

create function han_jobs.refresh_drive(org uuid, client uuid, connection uuid, actor uuid, aal text,
  old_nonce bytea, version text, iv bytea, secret bytea, auth_tag bytea)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not han_jobs.drive_access(org,client,actor,aal) then return false; end if;
  update han_jobs.credentials k set key_version = version, nonce = iv, ciphertext = secret,
    tag = auth_tag, stored_at = clock_timestamp()
    where k.organization_id = org and k.client_id = client and k.connection_id = connection and k.nonce = old_nonce
      and exists (select 1 from public.integration_connections c where c.id = connection
        and c.provider = 'drive' and c.status = 'authorized');
  return found;
end;
$$;

revoke execute on function han_jobs.drive_access(uuid,uuid,uuid,text),
  han_jobs.begin_drive(uuid,uuid,uuid,uuid,text,text,text,text,bytea,bytea,bytea),
  han_jobs.consume_drive(text,text), han_jobs.finish_drive(text,text,text,bytea,bytea,bytea),
  han_jobs.read_drive(uuid,uuid,uuid,uuid,text),
  han_jobs.refresh_drive(uuid,uuid,uuid,uuid,text,bytea,text,bytea,bytea,bytea)
  from public, anon, authenticated, service_role, han_worker, han_media_verifier;
grant execute on function han_jobs.begin_drive(uuid,uuid,uuid,uuid,text,text,text,text,bytea,bytea,bytea),
  han_jobs.consume_drive(text,text), han_jobs.finish_drive(text,text,text,bytea,bytea,bytea),
  han_jobs.read_drive(uuid,uuid,uuid,uuid,text),
  han_jobs.refresh_drive(uuid,uuid,uuid,uuid,text,bytea,text,bytea,bytea,bytea)
  to han_drive_service;
