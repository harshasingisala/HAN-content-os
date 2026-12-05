alter table public.analytics_snapshots add column collection_job_id uuid unique
  references han_jobs.jobs(id) on delete restrict;

create table han_jobs.analytics_deliveries (
  job_id uuid primary key references han_jobs.jobs(id) on delete restrict,
  account_id uuid not null references public.social_accounts(id) on delete restrict,
  period_start date not null,
  period_end date not null,
  dispatch_fence uuid,
  check (period_start <= period_end)
);
alter table han_jobs.analytics_deliveries enable row level security;
revoke all on han_jobs.analytics_deliveries from public,anon,authenticated,service_role,han_worker;

create function han_private.request_analytics_sync(org uuid,client uuid,account uuid,request_id uuid,
  period_from date,period_to date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare destination public.social_accounts;
declare connection public.integration_connections;
declare result uuid;
declare span integer;
declare client_timezone text;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  select c.timezone into client_timezone from public.clients c where c.id=client and c.organization_id=org;
  if period_from is null or period_to is null or period_from > period_to
    or period_to > (pg_catalog.clock_timestamp() at time zone client_timezone)::date then
    raise exception 'Choose a completed analytics date range' using errcode = '22023'; end if;
  select * into destination from public.social_accounts a where a.id = account and a.organization_id = org
    and a.client_id = client for update;
  if not found or destination.connection_id is null or destination.external_id is null then
    raise exception 'Choose an authorized social account' using errcode = '42501'; end if;
  select * into connection from public.integration_connections c where c.id = destination.connection_id
    and c.organization_id = org and c.client_id = client and c.provider = destination.platform and c.status = 'authorized';
  if not found then raise exception 'Social account connection is not authorized' using errcode = '42501'; end if;
  span := period_to - period_from + 1;
  if (destination.platform = 'facebook' and span > 90) or (destination.platform = 'linkedin' and span > 366)
    or (destination.platform not in ('facebook','linkedin','youtube')) then
    raise exception 'Requested analytics range exceeds this provider capability' using errcode = '22023'; end if;
  insert into han_jobs.jobs(organization_id,client_id,connection_id,kind,idempotency_key,correlation_id,requested_by)
    values(org,client,connection.id,'analytics.collect',request_id,request_id,auth.uid())
    on conflict (organization_id,client_id,kind,idempotency_key) do nothing returning id into result;
  if result is null then
    select j.id into result from han_jobs.jobs j join han_jobs.analytics_deliveries d on d.job_id = j.id
      where j.organization_id = org and j.client_id = client and j.kind = 'analytics.collect'
        and j.idempotency_key = request_id and j.requested_by = auth.uid() and j.connection_id = connection.id
        and d.account_id = account and d.period_start = period_from and d.period_end = period_to;
    if result is null then raise exception 'Analytics sync idempotency key conflict' using errcode = '23505'; end if;
    return result;
  end if;
  insert into han_jobs.analytics_deliveries(job_id,account_id,period_start,period_end)
    values(result,account,period_from,period_to);
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,result,request_id,'analytics.collection_requested');
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),result,'analytics.collection_requested');
  return result;
end;
$$;
create function public.request_analytics_sync(org uuid,client uuid,account uuid,request_id uuid,
  period_from date,period_to date)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.request_analytics_sync(org,client,account,request_id,period_from,period_to);
$$;
revoke execute on function han_private.request_analytics_sync(uuid,uuid,uuid,uuid,date,date),
  public.request_analytics_sync(uuid,uuid,uuid,uuid,date,date) from public,anon,authenticated,service_role;
grant execute on function han_private.request_analytics_sync(uuid,uuid,uuid,uuid,date,date),
  public.request_analytics_sync(uuid,uuid,uuid,uuid,date,date) to authenticated;

create function han_jobs.begin_analytics_collection(job uuid,token uuid)
returns table(decision text,organization_id uuid,client_id uuid,connection_id uuid,account_id uuid,
  account_reference text,platform text,period_start date,period_end date,key_version text,nonce bytea,ciphertext bytea,tag bytea)
language plpgsql security definer set search_path = '' as $$
declare j han_jobs.jobs;
begin
  select * into j from han_jobs.jobs q where q.id = job and q.kind = 'analytics.collect' and q.status = 'running'
    and q.fence = token and q.lease_until > clock_timestamp() for update;
  if not found then return; end if;
  return query select 'collect'::text,j.organization_id,j.client_id,j.connection_id,a.id,a.external_id,a.platform,
    d.period_start,d.period_end,k.key_version,k.nonce,k.ciphertext,k.tag
    from han_jobs.analytics_deliveries d join public.social_accounts a on a.id = d.account_id
    join public.integration_connections c on c.id = j.connection_id and c.provider = a.platform
    join han_jobs.credentials k on k.connection_id = c.id
    where d.job_id = job and c.status = 'authorized' and a.connection_id = c.id
      and exists (select 1 from public.admin_memberships m where m.organization_id = j.organization_id
        and m.user_id = j.requested_by and m.active and (m.role = 'owner' or exists (
          select 1 from public.admin_client_access x where x.organization_id = j.organization_id
            and x.client_id = j.client_id and x.user_id = j.requested_by)));
  if found then update han_jobs.analytics_deliveries d set dispatch_fence = token where d.job_id = job; end if;
end;
$$;

create function han_jobs.persist_analytics_snapshot(job uuid,token uuid,snapshot uuid,observations jsonb,gaps jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare j han_jobs.jobs;
declare delivery han_jobs.analytics_deliveries;
declare destination public.social_accounts;
declare source_name text;
declare label text;
declare sample jsonb;
declare gap jsonb;
declare metric text;
declare amount numeric;
declare metric_date date;
declare currency text;
declare paid text;
declare total_rows integer := 0;
declare total_gaps integer := 0;
declare existing_id uuid;
begin
  select * into j from han_jobs.jobs q where q.id = job and q.kind = 'analytics.collect' and q.status = 'running'
    and q.fence = token and q.lease_until > clock_timestamp() for update;
  if not found then raise exception 'Analytics lease expired' using errcode = '40001'; end if;
  select * into delivery from han_jobs.analytics_deliveries d where d.job_id = job for update;
  if not found or delivery.dispatch_fence is distinct from token then raise exception 'Analytics dispatch fence changed' using errcode = '40001'; end if;
  select * into destination from public.social_accounts a where a.id = delivery.account_id
    and a.organization_id = j.organization_id and a.client_id = j.client_id and a.connection_id = j.connection_id;
  if not found or jsonb_typeof(observations) <> 'array' or jsonb_typeof(gaps) <> 'array'
    or jsonb_array_length(observations) > 5000 or jsonb_array_length(gaps) > 500 then
    raise exception 'Invalid analytics snapshot payload' using errcode = '22023'; end if;
  select s.id into existing_id from public.analytics_snapshots s where s.collection_job_id = job;
  if existing_id is not null then return existing_id; end if;
  source_name := destination.platform;
  label := case destination.platform when 'facebook' then 'Meta Page Insights' when 'linkedin' then 'LinkedIn organization analytics'
    when 'youtube' then 'YouTube Analytics API' else 'Social platform analytics' end;
  insert into public.analytics_snapshots(id,organization_id,client_id,idempotency_key,collection_job_id,source,source_label,
    integration_connection_id,period_start,period_end,collected_by,status)
  values(snapshot,j.organization_id,j.client_id,job,job,source_name,label,j.connection_id,delivery.period_start,delivery.period_end,
    j.requested_by,case when jsonb_array_length(gaps) = 0 and jsonb_array_length(observations) > 0 then 'complete' else 'partial' end);
  for sample in select value from jsonb_array_elements(observations) loop
    metric := sample->>'metric';
    amount := (sample->>'value')::numeric;
    metric_date := (sample->>'metricPeriod')::date;
    currency := sample->>'currency';
    paid := coalesce(sample->>'paidType','unknown');
    if not exists(select 1 from public.analytics_metric_dictionary m where m.code = metric and m.active)
      or amount is null or amount < 0 or metric_date not between delivery.period_start and delivery.period_end
      or paid not in ('organic','paid','unknown','total') or length(coalesce(sample->>'providerMetric','')) > 160
      or ((metric in ('ad_spend','estimated_revenue')) and (currency is null or currency !~ '^[A-Z]{3}$'))
      or ((metric not in ('ad_spend','estimated_revenue')) and currency is not null) then
      raise exception 'Invalid normalized metric observation' using errcode = '22023'; end if;
    insert into public.analytics_observations(organization_id,client_id,snapshot_id,account_id,metric_code,metric_value,
      metric_period,currency_code,paid_type,provider_metric)
    values(j.organization_id,j.client_id,snapshot,destination.id,metric,amount,metric_date,currency,paid,sample->>'providerMetric');
    total_rows := total_rows + 1;
  end loop;
  for gap in select value from jsonb_array_elements(gaps) loop
    metric := gap->>'metricCode';
    if not exists(select 1 from public.analytics_metric_dictionary m where m.code = metric and m.active)
      or gap->>'reason' not in ('not_collected','unsupported','permission_denied','provider_omitted','rate_limited','unavailable')
      or length(coalesce(gap->>'detail','')) > 500 then
      raise exception 'Invalid analytics missing-data reason' using errcode = '22023'; end if;
    insert into public.analytics_metric_gaps(organization_id,client_id,snapshot_id,metric_code,reason,detail)
    values(j.organization_id,j.client_id,snapshot,metric,gap->>'reason',nullif(gap->>'detail',''));
    total_gaps := total_gaps + 1;
  end loop;
  if total_rows = 0 and total_gaps = 0 then
    raise exception 'Empty analytics collection must disclose missing metrics' using errcode = '22023';
  end if;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(j.organization_id,j.client_id,j.requested_by,snapshot,'analytics.provider_snapshot');
  return snapshot;
end;
$$;

revoke execute on function han_jobs.begin_analytics_collection(uuid,uuid),
  han_jobs.persist_analytics_snapshot(uuid,uuid,uuid,jsonb,jsonb) from public,anon,authenticated,service_role;
grant execute on function han_jobs.begin_analytics_collection(uuid,uuid),
  han_jobs.persist_analytics_snapshot(uuid,uuid,uuid,jsonb,jsonb) to han_worker;
