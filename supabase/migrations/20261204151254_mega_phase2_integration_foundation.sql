-- Browser users get scoped connection metadata. Credential, job and outbox data
-- stay in an unexposed schema with no grants for browser roles.
create table public.integration_connections (
  id uuid primary key,
  organization_id uuid not null,
  client_id uuid not null,
  provider text not null check (provider in ('drive','instagram','facebook','linkedin','youtube','openai','gemini','anthropic','n8n')),
  label text not null check (length(btrim(label)) between 1 and 120),
  status text not null default 'awaiting_authorization'
    check (status in ('awaiting_authorization','authorized','reconnect_required','disconnected')),
  health text not null default 'unverified' check (health in ('unverified','healthy','degraded','unavailable')),
  checked_at timestamptz,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id, client_id, id),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict
);

alter table public.integration_connections enable row level security;
revoke all on public.integration_connections from public, anon, authenticated;
grant select on public.integration_connections to authenticated;
create policy connections_read on public.integration_connections for select to authenticated
using (han_private.can_access(organization_id,client_id));

create schema han_jobs;
revoke all on schema han_jobs from public, anon, authenticated;

create table han_jobs.credentials (
  connection_id uuid primary key,
  organization_id uuid not null,
  client_id uuid not null,
  key_version text not null check (length(key_version) between 1 and 64),
  nonce bytea not null check (octet_length(nonce) = 12),
  ciphertext bytea not null check (octet_length(ciphertext) > 0),
  tag bytea not null check (octet_length(tag) = 16),
  stored_at timestamptz not null default now(),
  foreign key (organization_id,client_id,connection_id)
    references public.integration_connections(organization_id,client_id,id) on delete restrict
);

create table han_jobs.outbox (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  event_type text not null,
  entity_id uuid not null,
  correlation_id uuid not null,
  payload_version integer not null default 1 check (payload_version > 0),
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
  occurred_at timestamptz not null default now(),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict
);
create index outbox_scope_time on han_jobs.outbox(organization_id,client_id,occurred_at,id);

create table han_jobs.jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  kind text not null,
  idempotency_key uuid not null,
  correlation_id uuid not null,
  requested_by uuid not null references auth.users(id) on delete restrict,
  status text not null default 'queued' check (status in ('queued','running','retry','succeeded','blocked','dead')),
  due_at timestamptz not null default now(),
  attempt_count integer not null default 0,
  max_attempts integer not null default 5 check (max_attempts between 1 and 10),
  fence uuid,
  lease_until timestamptz,
  check (attempt_count between 0 and max_attempts),
  check ((status = 'running' and fence is not null and lease_until is not null)
      or (status <> 'running' and fence is null and lease_until is null)),
  unique (organization_id,client_id,kind,idempotency_key),
  foreign key (organization_id,client_id,connection_id)
    references public.integration_connections(organization_id,client_id,id) on delete restrict
);
create index jobs_due on han_jobs.jobs(due_at,id) where status in ('queued','retry');
create index jobs_leased on han_jobs.jobs(lease_until,id) where status = 'running';

create table han_jobs.attempts (
  job_id uuid not null references han_jobs.jobs(id) on delete restrict,
  attempt integer not null check (attempt > 0),
  fence uuid not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  outcome text check (outcome in ('succeeded','blocked','retry','dead','lease_expired')),
  result_code text check (result_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  primary key (job_id,attempt),
  check ((finished_at is null) = (outcome is null))
);

alter table han_jobs.credentials enable row level security;
alter table han_jobs.outbox enable row level security;
alter table han_jobs.jobs enable row level security;
alter table han_jobs.attempts enable row level security;
revoke all on all tables in schema han_jobs from public, anon, authenticated, service_role;

create function han_private.change_integration(org uuid, client uuid, connection uuid,
  action text, selected_provider text, connection_label text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare current_connection public.integration_connections;
declare actor uuid := auth.uid();
begin
  if not han_private.can_access(org,client) then
    raise exception 'Client access required' using errcode = '42501';
  end if;

  if action = 'create' then
    insert into public.integration_connections(id,organization_id,client_id,provider,label,created_by)
      values (connection,org,client,selected_provider,btrim(connection_label),actor)
      on conflict (id) do nothing returning * into current_connection;
    if not found then
      if exists (
        select 1 from public.integration_connections existing
        where existing.id = connection and existing.organization_id = org and existing.client_id = client
          and existing.provider = selected_provider and existing.label = btrim(connection_label)
          and existing.created_by = actor
      ) then return connection; end if;
      raise exception 'Connection ID conflict' using errcode = '23505';
    end if;
  elsif action = 'disconnect' then
    select * into current_connection from public.integration_connections
      where id = connection and organization_id = org and client_id = client for update;
    if not found then raise exception 'Connection unavailable' using errcode = '42501'; end if;
    if current_connection.status = 'disconnected' then return connection; end if;
    update public.integration_connections set status = 'disconnected', health = 'unverified', checked_at = null
      where id = connection;
    delete from han_jobs.credentials where connection_id = connection;
  else
    raise exception 'Unknown connection action' using errcode = '22023';
  end if;

  insert into public.activity_logs(organization_id, client_id, actor_id, entity_id, event)
    values (org,client,actor,connection,'integration.' || action);
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values (org,client,connection,gen_random_uuid(),'integration.' || action);
  return connection;
end;
$$;

create function public.change_integration(org uuid, client uuid, connection uuid,
  action text, selected_provider text default null, connection_label text default null)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.change_integration(org,client,connection,action,selected_provider,connection_label);
$$;

create function han_private.request_integration_check(org uuid, client uuid, connection uuid, request_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare job uuid;
begin
  if not han_private.can_access(org,client) or not exists (
    select 1 from public.integration_connections c
      where c.id = connection and c.organization_id = org and c.client_id = client and c.status <> 'disconnected'
  ) then raise exception 'Connection unavailable' using errcode = '42501'; end if;

  insert into han_jobs.jobs(organization_id,client_id,connection_id,kind,idempotency_key,correlation_id,requested_by)
    values (org,client,connection,'integration.check',request_id,request_id,auth.uid())
    on conflict (organization_id,client_id,kind,idempotency_key) do nothing returning id into job;
  if job is null then
    select j.id into job from han_jobs.jobs j
      where j.organization_id = org and j.client_id = client and j.kind = 'integration.check'
        and j.idempotency_key = request_id and j.connection_id = connection and j.requested_by = auth.uid();
    if job is null then raise exception 'Job request conflict' using errcode = '23505'; end if;
  else
    insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
      values (org,client,connection,request_id,'integration.check_requested');
  end if;
  return job;
end;
$$;

create function public.request_integration_check(org uuid, client uuid, connection uuid, request_id uuid)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.request_integration_check(org,client,connection,request_id);
$$;

revoke execute on function han_private.change_integration(uuid,uuid,uuid,text,text,text),
  public.change_integration(uuid,uuid,uuid,text,text,text),
  han_private.request_integration_check(uuid,uuid,uuid,uuid),
  public.request_integration_check(uuid,uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function han_private.change_integration(uuid,uuid,uuid,text,text,text),
  public.change_integration(uuid,uuid,uuid,text,text,text),
  han_private.request_integration_check(uuid,uuid,uuid,uuid),
  public.request_integration_check(uuid,uuid,uuid,uuid) to authenticated;

do $$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'han_worker') then
    create role han_worker nologin noinherit;
  elsif exists (select 1 from pg_catalog.pg_roles where rolname = 'han_worker'
    and (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)) then
    raise exception 'Existing han_worker role has unexpected privileges';
  end if;
end;
$$;
grant usage on schema han_jobs to han_worker;

create function han_jobs.claim()
returns table(job_id uuid, kind text, provider text, fence uuid, attempt integer, correlation_id uuid)
language plpgsql security definer set search_path = '' as $$
declare next_job han_jobs.jobs;
declare connection_provider text;
begin
  -- Expired claims retain their attempts. Reclaim only while a retry remains.
  for next_job in select * from han_jobs.jobs j
    where j.status = 'running' and j.lease_until <= clock_timestamp()
    order by j.lease_until,j.id limit 25 for update skip locked
  loop
    update han_jobs.attempts a set finished_at = clock_timestamp(), outcome = 'lease_expired', result_code = 'lease_expired'
      where a.job_id = next_job.id and a.attempt = next_job.attempt_count;
    update han_jobs.jobs j set status = case when j.attempt_count = j.max_attempts then 'dead' else 'retry' end,
      fence = null, lease_until = null, due_at = clock_timestamp()
      where j.id = next_job.id;
    if next_job.attempt_count = next_job.max_attempts then
      insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
        values (next_job.organization_id,next_job.client_id,next_job.id,next_job.correlation_id,'job.dead');
    end if;
  end loop;
  select * into next_job from han_jobs.jobs j
    where j.status in ('queued','retry') and j.due_at <= clock_timestamp()
    order by j.due_at,j.id limit 1 for update skip locked;
  if not found then return; end if;
  update han_jobs.jobs j set status = 'running', fence = gen_random_uuid(),
    lease_until = clock_timestamp() + interval '60 seconds', attempt_count = j.attempt_count + 1
    where j.id = next_job.id returning * into next_job;
  insert into han_jobs.attempts(job_id,attempt,fence) values (next_job.id,next_job.attempt_count,next_job.fence);
  select c.provider into connection_provider from public.integration_connections c where c.id = next_job.connection_id;
  return query select next_job.id, next_job.kind, connection_provider, next_job.fence, next_job.attempt_count, next_job.correlation_id;
end;
$$;

create function han_jobs.check_context(job uuid, token uuid)
returns table(connection_id uuid, organization_id uuid, client_id uuid, status text, actor_allowed boolean)
language sql security definer set search_path = '' as $$
  select c.id, c.organization_id, c.client_id, c.status,
    exists(select 1 from public.admin_memberships m where m.organization_id = j.organization_id
      and m.user_id = j.requested_by and m.active and (m.role = 'owner' or exists (
        select 1 from public.admin_client_access a where a.organization_id = j.organization_id
          and a.client_id = j.client_id and a.user_id = j.requested_by)))
  from han_jobs.jobs j join public.integration_connections c on c.id = j.connection_id
  where j.id = job and j.kind = 'integration.check' and j.status = 'running'
    and j.fence = token and j.lease_until > clock_timestamp();
$$;

create function han_jobs.finish(job uuid, token uuid, result text, code text, retry_after integer default 0)
returns boolean language plpgsql security definer set search_path = '' as $$
declare current_job han_jobs.jobs;
declare final_status text;
begin
  if result not in ('succeeded','blocked','retry','dead') or code !~ '^[a-z][a-z0-9_]{0,63}$'
    or retry_after not between 0 and 86400 or result is null or code is null or retry_after is null then
    raise exception 'Invalid job outcome' using errcode = '22023';
  end if;
  select * into current_job from han_jobs.jobs j
    where j.id = job and j.status = 'running' and j.fence = token and j.lease_until > clock_timestamp()
    for update;
  if not found then return false; end if;
  final_status := case when result = 'retry' and current_job.attempt_count >= current_job.max_attempts
    then 'dead' else result end;
  update han_jobs.attempts a set finished_at = clock_timestamp(), outcome = final_status, result_code = code
    where a.job_id = job and a.attempt = current_job.attempt_count;
  update han_jobs.jobs j set status = final_status, fence = null, lease_until = null,
    due_at = case when final_status = 'retry' then clock_timestamp() + make_interval(secs => retry_after) else j.due_at end
    where j.id = job;
  if current_job.kind = 'integration.check' and code = 'provider_verified' and final_status = 'succeeded' then
    update public.integration_connections set health = 'healthy', checked_at = clock_timestamp()
      where id = current_job.connection_id and status = 'authorized';
  end if;
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values (current_job.organization_id,current_job.client_id,job,current_job.correlation_id,
      'job.' || final_status,jsonb_build_object('code',code));
  return true;
end;
$$;

revoke execute on all functions in schema han_jobs from public, anon, authenticated, service_role;
grant execute on function han_jobs.claim(), han_jobs.check_context(uuid,uuid),
  han_jobs.finish(uuid,uuid,text,text,integer) to han_worker;
