alter table public.publications add column mode text not null default 'manual',
  add column provider_api_version text,
  drop constraint publications_status_check,
  drop constraint publications_check,
  add constraint publications_valid_outcome check (
    (mode = 'manual' and (
      (status in ('scheduled','cancelled') and published_at is null and confirmed_by is null)
      or (status = 'manually_confirmed' and published_at is not null and confirmed_by is not null
        and (post_url is not null or external_id is not null or nullif(btrim(evidence_note),'') is not null))
    )) or (mode = 'automatic' and confirmed_by is null and (
      (status in ('queued','cancelled','provider_failed','reconcile_required') and published_at is null)
      or (status = 'provider_confirmed' and published_at is not null and external_id is not null and provider_api_version is not null)
    ))
  );

create table han_jobs.social_deliveries (
  job_id uuid primary key references han_jobs.jobs(id) on delete restrict,
  publication_id uuid not null unique references public.publications(id) on delete restrict,
  dispatch_fence uuid
);
alter table han_jobs.social_deliveries enable row level security;
revoke all on han_jobs.social_deliveries from public, anon, authenticated, service_role, han_worker;

create function han_private.automatic_publication(org uuid, client uuid, variant uuid, action text, scheduled timestamptz default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare selected public.publication_variants;
declare item public.content_items;
declare destination public.social_accounts;
declare publication public.publications;
declare delivery han_jobs.social_deliveries;
declare job uuid;
declare correlation uuid := gen_random_uuid();
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  select * into selected from public.publication_variants v where v.id = variant and v.organization_id = org and v.client_id = client;
  if not found then raise exception 'Variant unavailable' using errcode = '42501'; end if;
  select * into item from public.content_items c where c.id = selected.content_id for update;
  select * into publication from public.publications p where p.variant_id = variant;
  if action = 'cancel' then
    if publication.mode is distinct from 'automatic' or publication.status is distinct from 'queued' then
      raise exception 'Publication cannot be cancelled' using errcode = '22023';
    end if;
    select d.* into delivery from han_jobs.social_deliveries d where d.publication_id = publication.id;
    perform 1 from han_jobs.jobs j where j.id = delivery.job_id and j.status in ('queued','retry') for update;
    if not found or delivery.dispatch_fence is not null then raise exception 'Publication dispatch started' using errcode = '40001'; end if;
    update public.publications p set status = 'cancelled' where p.id = publication.id;
    update han_jobs.jobs j set status = 'dead' where j.id = delivery.job_id;
  elsif action = 'schedule' then
    if publication.id is not null and publication.mode = 'automatic' and publication.status = 'queued'
      and publication.scheduled_at = scheduled then return publication.id; end if;
    if scheduled is null or publication.id is not null or item.status <> 'approved' or item.revision <> selected.content_revision
      or not exists (select 1 from public.publication_approvals a where a.variant_id = variant)
      or exists (select 1 from public.publication_variants newer where newer.content_id = selected.content_id
        and newer.account_id = selected.account_id and newer.version > selected.version) then
      raise exception 'Use an approved current variant with no existing publication' using errcode = '22023';
    end if;
    select * into destination from public.social_accounts a where a.id = selected.account_id;
    if destination.platform not in ('facebook','linkedin') or destination.connection_id is null
      or nullif(btrim(selected.caption),'') is null
      or exists (select 1 from public.publication_variant_assets va where va.variant_id = variant)
      or not exists (select 1 from public.integration_connections c join han_jobs.credentials k on k.connection_id = c.id
        where c.id = destination.connection_id and c.provider = destination.platform and c.status = 'authorized')
    then raise exception 'Automatic publishing needs an authorized text-capable account and a text-only variant' using errcode = '22023'; end if;
    insert into public.publications(organization_id,client_id,variant_id,account_id,mode,status,scheduled_at)
      values(org,client,variant,selected.account_id,'automatic','queued',scheduled) returning * into publication;
    insert into han_jobs.jobs(organization_id,client_id,connection_id,kind,idempotency_key,correlation_id,requested_by,due_at)
      values(org,client,destination.connection_id,'social.publish',publication.id,correlation,auth.uid(),scheduled)
      returning id into job;
    insert into han_jobs.social_deliveries(job_id,publication_id) values(job,publication.id);
  else raise exception 'Unknown automatic publishing action' using errcode = '22023'; end if;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event,revision)
    values(org,client,auth.uid(),publication.id,'publication.automatic_' || action,selected.content_revision);
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,publication.id,correlation,'publication.automatic_' || action);
  return publication.id;
end;
$$;
create function public.automatic_publication(org uuid, client uuid, variant uuid, action text, scheduled timestamptz default null)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.automatic_publication(org,client,variant,action,scheduled);
$$;
revoke execute on function han_private.automatic_publication(uuid,uuid,uuid,text,timestamptz),
  public.automatic_publication(uuid,uuid,uuid,text,timestamptz) from public, anon, authenticated, service_role;
grant execute on function han_private.automatic_publication(uuid,uuid,uuid,text,timestamptz),
  public.automatic_publication(uuid,uuid,uuid,text,timestamptz) to authenticated;

create function han_jobs.begin_social_dispatch(job uuid, token uuid)
returns table(decision text,organization_id uuid,client_id uuid,connection_id uuid,
  account_reference text,caption text,key_version text,nonce bytea,ciphertext bytea,tag bytea)
language plpgsql security definer set search_path = '' as $$
declare j han_jobs.jobs;
declare d han_jobs.social_deliveries;
begin
  select * into j from han_jobs.jobs q where q.id = job and q.kind = 'social.publish' and q.status = 'running'
    and q.fence = token and q.lease_until > clock_timestamp() for update;
  if not found then return; end if;
  select * into d from han_jobs.social_deliveries s where s.job_id = job for update;
  if d.dispatch_fence is not null then
    return query select 'publication_uncertain'::text,null::uuid,null::uuid,null::uuid,
      null::text,null::text,null::text,null::bytea,null::bytea,null::bytea;
    return;
  end if;
  return query select 'dispatch'::text,j.organization_id,j.client_id,j.connection_id,
    a.external_id,v.caption,k.key_version,k.nonce,k.ciphertext,k.tag
    from public.publications p join public.publication_variants v on v.id = p.variant_id
    join public.content_items i on i.id = v.content_id
    join public.social_accounts a on a.id = p.account_id
    join public.integration_connections c on c.id = j.connection_id and c.provider = a.platform
    join han_jobs.credentials k on k.connection_id = c.id
    where p.id = d.publication_id and p.status = 'queued' and i.status = 'approved'
      and i.revision = v.content_revision and c.status = 'authorized' and a.connection_id = j.connection_id
      and not exists (select 1 from public.publication_variants newer where newer.content_id = v.content_id
        and newer.account_id = v.account_id and newer.version > v.version)
      and exists (select 1 from public.admin_memberships m where m.organization_id = j.organization_id
        and m.user_id = j.requested_by and m.active and (m.role = 'owner' or exists (
          select 1 from public.admin_client_access x where x.organization_id = j.organization_id
            and x.client_id = j.client_id and x.user_id = j.requested_by)));
  if found then update han_jobs.social_deliveries s set dispatch_fence = token where s.job_id = job; end if;
end;
$$;

create function han_jobs.finish_social_dispatch(job uuid, token uuid, result text, code text, retry_after integer,
  reference text default null, api_version text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare d han_jobs.social_deliveries;
declare j han_jobs.jobs;
begin
  select * into j from han_jobs.jobs q where q.id = job and q.kind = 'social.publish' and q.status = 'running'
    and q.fence = token and q.lease_until > clock_timestamp() for update;
  if not found then return false; end if;
  select * into d from han_jobs.social_deliveries s where s.job_id = job for update;
  if not found then return false; end if;
  if result = 'succeeded' then
    if d.dispatch_fence is distinct from token or reference is null or api_version is null then
      raise exception 'Provider confirmation requires evidence' using errcode = '22023';
    end if;
    update public.publications set status = 'provider_confirmed', external_id = reference,
      provider_api_version = api_version, published_at = clock_timestamp() where id = d.publication_id;
  elsif result = 'retry' and code = 'rate_limited' and j.attempt_count < j.max_attempts then
    update han_jobs.social_deliveries s set dispatch_fence = null where s.job_id = job;
  else
    update public.publications set status = case when code = 'publication_uncertain'
      then 'reconcile_required' else 'provider_failed' end where id = d.publication_id;
  end if;
  if not han_jobs.finish(job,token,result,code,retry_after) then
    raise exception 'Publishing lease expired' using errcode = '40001';
  end if;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(j.organization_id,j.client_id,j.requested_by,d.publication_id,'publication.provider_' || code);
  return true;
end;
$$;

create function han_jobs.dead_social_dispatch() returns trigger language plpgsql
security definer set search_path = '' as $$
begin
  update public.publications p set status = case when d.dispatch_fence is null then 'provider_failed' else 'reconcile_required' end
    from han_jobs.social_deliveries d where d.job_id = new.id and d.publication_id = p.id and p.status = 'queued';
  return new;
end;
$$;
create trigger dead_social_dispatch after update of status on han_jobs.jobs for each row
  when (new.kind = 'social.publish' and new.status = 'dead' and old.status is distinct from new.status)
  execute function han_jobs.dead_social_dispatch();

revoke execute on function han_jobs.begin_social_dispatch(uuid,uuid),
  han_jobs.finish_social_dispatch(uuid,uuid,text,text,integer,text,text), han_jobs.dead_social_dispatch()
  from public, anon, authenticated, service_role, han_media_verifier, han_drive_service;
grant execute on function han_jobs.begin_social_dispatch(uuid,uuid),
  han_jobs.finish_social_dispatch(uuid,uuid,text,text,integer,text,text) to han_worker;
