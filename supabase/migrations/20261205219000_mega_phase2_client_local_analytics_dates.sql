-- Analytics dates are calendar dates in the client workspace timezone, not the
-- database server's UTC date. Keep same-day measurements valid near midnight.

create or replace function han_private.record_manual_analytics_snapshot(org uuid,client uuid,snapshot uuid,idempotency uuid,
  period_from date,period_to date,metric text,amount numeric,currency text,paid text,dimension text,dimension_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare existing public.analytics_snapshots;
declare metric_info public.analytics_metric_dictionary;
declare campaign uuid;
declare content uuid;
declare account uuid;
declare fingerprint text;
declare client_timezone text;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  select c.timezone into client_timezone from public.clients c where c.id=client and c.organization_id=org;
  if period_from is null or period_to is null or metric is null or amount is null or paid is null or dimension is null
    then raise exception 'Analytics fields are required' using errcode = '22023'; end if;
  fingerprint := pg_catalog.md5(pg_catalog.concat_ws('|',org::text,client::text,period_from::text,period_to::text,
    metric,amount::text,currency,paid,dimension,dimension_id::text));
  select * into existing from public.analytics_snapshots s where s.organization_id = org and s.client_id = client
    and s.idempotency_key = idempotency for update;
  if existing.id is not null then
    if existing.id <> snapshot or existing.source <> 'manual' or existing.period_start <> period_from
      or existing.period_end <> period_to or existing.collected_by <> auth.uid()
      or existing.request_fingerprint is distinct from fingerprint then
      raise exception 'Analytics idempotency key conflict' using errcode = '23505';
    end if;
    return existing.id;
  end if;
  select * into metric_info from public.analytics_metric_dictionary m where m.code = metric and m.active;
  if metric_info.code is null or amount < 0 or amount > 999999999999999999.999999
    or period_from > period_to or period_to > (pg_catalog.clock_timestamp() at time zone client_timezone)::date
    or paid not in ('organic','paid','unknown','total')
    or (metric_info.unit = 'currency' and (currency is null or currency !~ '^[A-Z]{3}$'))
    or (metric_info.unit <> 'currency' and currency is not null) then
    raise exception 'Invalid analytics observation' using errcode = '22023';
  end if;
  if dimension = 'campaign' then campaign := dimension_id;
  elsif dimension = 'content' then content := dimension_id;
  elsif dimension = 'account' then account := dimension_id;
  elsif dimension = 'client' and dimension_id is null then null;
  else raise exception 'Invalid analytics dimension' using errcode = '22023'; end if;
  insert into public.analytics_snapshots(id,organization_id,client_id,idempotency_key,request_fingerprint,source,source_label,
    period_start,period_end,collected_by,status)
  values(snapshot,org,client,idempotency,fingerprint,'manual','Manually entered',period_from,period_to,auth.uid(),'partial');
  insert into public.analytics_observations(organization_id,client_id,snapshot_id,campaign_id,content_id,account_id,
    metric_code,metric_value,metric_period,currency_code,paid_type)
  values(org,client,snapshot,campaign,content,account,metric,amount,period_to,currency,paid);
  insert into public.analytics_metric_gaps(organization_id,client_id,snapshot_id,metric_code,reason,detail)
    select org,client,snapshot,m.code,'manual_not_supplied','This manual snapshot contains only explicitly entered measurements.'
    from public.analytics_metric_dictionary m where m.active and m.code <> metric;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
  values(org,client,auth.uid(),snapshot,'analytics.manual_snapshot');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
  values(org,client,snapshot,idempotency,'analytics.manual_snapshot');
  return snapshot;
end;
$$;


create or replace function han_private.request_analytics_sync(org uuid,client uuid,account uuid,request_id uuid,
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


create or replace function public.record_manual_publication_analytics(org uuid,client uuid,snapshot uuid,idempotency uuid,
  period_from date,period_to date,metric text,amount numeric,currency text,paid text,publication uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare existing public.analytics_snapshots;
declare metric_info public.analytics_metric_dictionary;
declare existing_observation public.analytics_observations;
declare client_timezone text;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  select c.timezone into client_timezone from public.clients c where c.id=client and c.organization_id=org;
  select * into existing from public.analytics_snapshots s where s.organization_id=org and s.client_id=client
    and s.idempotency_key=idempotency for update;
  if existing.id is not null then
    select * into existing_observation from public.analytics_observations o
      where o.organization_id=org and o.client_id=client and o.snapshot_id=existing.id;
    if existing.id<>snapshot or existing.source<>'manual' or existing.period_start<>period_from
      or existing.period_end<>period_to or existing.collected_by<>auth.uid()
      or existing_observation.publication_id is distinct from publication
      or existing_observation.metric_code is distinct from metric or existing_observation.metric_value is distinct from amount
      or existing_observation.currency_code is distinct from currency or existing_observation.paid_type is distinct from paid then
      raise exception 'Analytics idempotency key conflict' using errcode='23505';
    end if;
    return existing.id;
  end if;
  select * into metric_info from public.analytics_metric_dictionary m where m.code=metric and m.active;
  if metric_info.code is null or amount is null or amount<0 or amount>999999999999999999.999999
    or period_from is null or period_to is null or period_from>period_to
    or period_to>(pg_catalog.clock_timestamp() at time zone client_timezone)::date
    or paid not in ('organic','paid','unknown','total')
    or (metric_info.unit='currency' and currency !~ '^[A-Z]{3}$')
    or (metric_info.unit<>'currency' and currency is not null) then
    raise exception 'Invalid analytics observation' using errcode='22023';
  end if;
  if not exists(select 1 from public.publications p where p.id=publication and p.organization_id=org and p.client_id=client
    and p.status in ('manually_confirmed','provider_confirmed') and p.published_at is not null
    and period_to >= (p.published_at at time zone client_timezone)::date) then
    raise exception 'Choose a confirmed publication and a measurement period that reaches its publication date' using errcode='22023';
  end if;
  insert into public.analytics_snapshots(id,organization_id,client_id,idempotency_key,source,source_label,
    period_start,period_end,collected_by,status)
  values(snapshot,org,client,idempotency,'manual','Manual publication measurement',period_from,period_to,auth.uid(),'complete');
  insert into public.analytics_observations(organization_id,client_id,snapshot_id,publication_id,
    metric_code,metric_value,metric_period,currency_code,paid_type)
  values(org,client,snapshot,publication,metric,amount,period_to,currency,paid);
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
  values(org,client,auth.uid(),snapshot,'analytics.publication_measurement');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
  values(org,client,snapshot,idempotency,'analytics.publication_measurement');
  return snapshot;
end;
$$;
