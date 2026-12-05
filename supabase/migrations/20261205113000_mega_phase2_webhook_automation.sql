create table public.webhook_subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  target_url text not null check (length(target_url) between 12 and 2048 and target_url like 'https://%'
    and target_url !~ '[?#]' and target_url !~ '^https://[^/]*@'),
  event_types text[] not null check (cardinality(event_types) between 1 and 30),
  status text not null default 'awaiting_authorization' check (status in ('awaiting_authorization','active','paused')),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id,client_id,id),
  unique (organization_id,client_id,connection_id),
  foreign key (organization_id,client_id,connection_id) references public.integration_connections(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  check (event_types <@ array['content.created','content.revised','asset.attached','crm.lead_created','crm.lead_stage_changed',
    'crm.activity_recorded','crm.follow_up_completed','finance.transaction_recorded','finance.cost_recorded','finance.imported',
    'finance.import_reconciled','finance.attribution_calculated','ai.generation_created','ai.generation_reviewed',
    'report.snapshot_created','publication.confirm','job.dead']::text[])
);
create index webhook_subscriptions_active on public.webhook_subscriptions(organization_id,client_id,status,connection_id);
alter table public.webhook_subscriptions enable row level security;
revoke all on public.webhook_subscriptions from public,anon,authenticated;
grant select on public.webhook_subscriptions to authenticated;
create policy webhook_subscriptions_read on public.webhook_subscriptions for select to authenticated
  using (han_private.can_access(organization_id,client_id));

create table han_jobs.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  subscription_id uuid not null,
  job_id uuid not null references han_jobs.jobs(id) on delete restrict,
  outbox_id uuid not null references han_jobs.outbox(id) on delete restrict,
  attempt integer not null check (attempt>0),
  outcome text not null check (outcome in ('succeeded','blocked','retry','dead','lease_lost')),
  result_code text not null check (result_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  http_status integer check (http_status between 100 and 599),
  delivered_at timestamptz not null default now(),
  foreign key (organization_id,client_id,subscription_id) references public.webhook_subscriptions(organization_id,client_id,id) on delete restrict,
  unique (job_id,attempt)
);
create index webhook_deliveries_by_event on han_jobs.webhook_deliveries(organization_id,client_id,outbox_id,delivered_at desc);
alter table han_jobs.webhook_deliveries enable row level security;
revoke all on han_jobs.webhook_deliveries from public,anon,authenticated,service_role;

create function han_private.configure_n8n_webhook(org uuid,client uuid,connection uuid,target text,events text[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if target is null or length(target) not between 12 and 2048 or target !~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[^?#]*)?$'
    or events is null or cardinality(events) not between 1 and 30 or exists(select 1 from pg_catalog.unnest(events) as event(event_type)
      where event_type not in ('content.created','content.revised','asset.attached','crm.lead_created','crm.lead_stage_changed','crm.activity_recorded',
        'crm.follow_up_completed','finance.transaction_recorded','finance.cost_recorded','finance.imported','finance.import_reconciled',
        'finance.attribution_calculated','ai.generation_created','ai.generation_reviewed','report.snapshot_created','publication.confirm','job.dead'))
    then raise exception 'Invalid automation endpoint or event selection' using errcode='22023'; end if;
  if not exists(select 1 from public.integration_connections c where c.id=connection and c.organization_id=org and c.client_id=client
    and c.provider='n8n' and c.status<>'disconnected') then raise exception 'n8n connection is unavailable' using errcode='42501'; end if;
  insert into public.webhook_subscriptions(organization_id,client_id,connection_id,target_url,event_types,status,created_by)
    values(org,client,connection,target,events,'awaiting_authorization',auth.uid())
    on conflict(organization_id,client_id,connection_id) do update set target_url=excluded.target_url,event_types=excluded.event_types,
      status='awaiting_authorization',updated_at=pg_catalog.clock_timestamp() returning id into result;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),connection,'automation.subscription_configured');
  return result;
end;
$$;
create function public.configure_n8n_webhook(org uuid,client uuid,connection uuid,target text,events text[])
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.configure_n8n_webhook(org,client,connection,target,events);
$$;

do $$
begin
  if not exists(select 1 from pg_catalog.pg_roles where rolname='han_n8n_service') then create role han_n8n_service nologin noinherit;
  elsif exists(select 1 from pg_catalog.pg_roles where rolname='han_n8n_service'
    and (rolcanlogin or rolinherit or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication)) then
    raise exception 'Existing han_n8n_service role has unexpected privileges'; end if;
end $$;
grant usage on schema han_jobs to han_n8n_service;

create function han_jobs.activate_n8n_webhook(org uuid,client uuid,connection uuid,actor uuid,aal text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare sub public.webhook_subscriptions;
begin
  if not han_jobs.drive_access(org,client,actor,aal) then raise exception 'Client access required' using errcode='42501'; end if;
  select * into sub from public.webhook_subscriptions s where s.organization_id=org and s.client_id=client and s.connection_id=connection for update;
  if not found then raise exception 'n8n subscription is unavailable' using errcode='42501'; end if;
  update public.webhook_subscriptions set status='active',updated_at=pg_catalog.clock_timestamp() where id=sub.id;
  update public.integration_connections set status='authorized',health='healthy',checked_at=pg_catalog.clock_timestamp()
    where id=connection and organization_id=org and client_id=client and provider='n8n'
      and status in ('awaiting_authorization','reconnect_required','authorized');
  if not found then raise exception 'n8n connection cannot be activated' using errcode='40001'; end if;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,actor,connection,'automation.connection_verified');
  return sub.id;
end;
$$;

create function han_jobs.enqueue_webhook_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into han_jobs.jobs(organization_id,client_id,connection_id,kind,idempotency_key,correlation_id,requested_by)
    select new.organization_id,new.client_id,s.connection_id,'webhook.deliver',
      (pg_catalog.substr(pg_catalog.md5(new.id::text||s.connection_id::text),1,8)||'-'||pg_catalog.substr(pg_catalog.md5(new.id::text||s.connection_id::text),9,4)||'-5'||
      pg_catalog.substr(pg_catalog.md5(new.id::text||s.connection_id::text),14,3)||'-a'||pg_catalog.substr(pg_catalog.md5(new.id::text||s.connection_id::text),18,3)||'-'||
      pg_catalog.substr(pg_catalog.md5(new.id::text||s.connection_id::text),21,12))::uuid,
      new.id,c.created_by from public.webhook_subscriptions s join public.integration_connections c on c.id=s.connection_id
    where s.organization_id=new.organization_id and s.client_id=new.client_id and s.status='active' and c.status='authorized'
      and new.event_type=any(s.event_types) on conflict(organization_id,client_id,kind,idempotency_key) do nothing;
  return new;
end;
$$;
create trigger outbox_enqueue_webhook after insert on han_jobs.outbox for each row execute function han_jobs.enqueue_webhook_event();

create function han_jobs.begin_webhook(job uuid,token uuid)
returns table(decision text,organization_id uuid,client_id uuid,connection_id uuid,subscription_id uuid,outbox_id uuid,
  target_url text,event_type text,payload jsonb,occurred_at timestamptz)
language sql security definer set search_path = '' as $$
  select case when c.status='authorized' and s.status='active' then 'deliver' else 'blocked' end,
    j.organization_id,j.client_id,j.connection_id,s.id,o.id,s.target_url,o.event_type,o.payload,o.occurred_at
  from han_jobs.jobs j join public.integration_connections c on c.id=j.connection_id
  join public.webhook_subscriptions s on s.organization_id=j.organization_id and s.client_id=j.client_id and s.connection_id=j.connection_id
  join han_jobs.outbox o on o.id=j.correlation_id and o.organization_id=j.organization_id and o.client_id=j.client_id
  where j.id=job and j.kind='webhook.deliver' and j.status='running' and j.fence=token and j.lease_until>pg_catalog.clock_timestamp()
    and o.event_type=any(s.event_types);
$$;

create function han_jobs.finish_webhook(job uuid,token uuid,result text,code text,retry_after integer,http_code integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare current_job han_jobs.jobs;
declare sub uuid;
begin
  select * into current_job from han_jobs.jobs j where j.id=job and j.kind='webhook.deliver' and j.status='running'
    and j.fence=token and j.lease_until>pg_catalog.clock_timestamp() for update;
  if not found then return false; end if;
  select s.id into sub from public.webhook_subscriptions s where s.organization_id=current_job.organization_id
    and s.client_id=current_job.client_id and s.connection_id=current_job.connection_id;
  insert into han_jobs.webhook_deliveries(organization_id,client_id,subscription_id,job_id,outbox_id,attempt,outcome,result_code,http_status)
    values(current_job.organization_id,current_job.client_id,sub,job,current_job.correlation_id,current_job.attempt_count,
      case when result in ('succeeded','blocked','retry','dead') then result else 'dead' end,code,http_code);
  return han_jobs.finish(job,token,result,code,retry_after);
end;
$$;

revoke all on function han_private.configure_n8n_webhook(uuid,uuid,uuid,text,text[]),public.configure_n8n_webhook(uuid,uuid,uuid,text,text[]),
  han_jobs.activate_n8n_webhook(uuid,uuid,uuid,uuid,text),han_jobs.enqueue_webhook_event(),han_jobs.begin_webhook(uuid,uuid),
  han_jobs.finish_webhook(uuid,uuid,text,text,integer,integer)
  from public,anon,authenticated,service_role;
grant execute on function han_private.configure_n8n_webhook(uuid,uuid,uuid,text,text[]),public.configure_n8n_webhook(uuid,uuid,uuid,text,text[])
  to authenticated;
grant execute on function han_jobs.activate_n8n_webhook(uuid,uuid,uuid,uuid,text) to han_n8n_service;
grant execute on function han_jobs.begin_webhook(uuid,uuid),han_jobs.finish_webhook(uuid,uuid,text,text,integer,integer) to han_worker;
