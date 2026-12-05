alter table public.analytics_snapshots add column request_fingerprint text
  check (request_fingerprint is null or request_fingerprint ~ '^[a-f0-9]{32}$');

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

create or replace function public.analytics_aggregate(org uuid,client uuid,period_from date,period_to date,
  dimension text default 'client',dimension_id uuid default null)
returns table(metric_code text,label text,unit text,currency_code text,paid_type text,total numeric,
  latest_at timestamptz,source_count bigint,source_labels text[])
language sql stable security invoker set search_path = '' as $$
  with selected as (
    select distinct on (o.metric_code,o.currency_code,o.paid_type,o.metric_period,o.campaign_id,o.content_id,o.account_id)
      o.metric_code,o.currency_code,o.paid_type,o.metric_value,o.metric_period,o.observed_at,s.source_label,s.id snapshot_id,
      s.collected_at,o.campaign_id,o.content_id,o.account_id
    from public.analytics_observations o join public.analytics_snapshots s
      on s.id = o.snapshot_id and s.organization_id = o.organization_id and s.client_id = o.client_id
    where o.organization_id = org and o.client_id = client and o.metric_period between period_from and period_to
      and period_from <= period_to
      and (dimension = 'client' and dimension_id is null and o.campaign_id is null and o.content_id is null and o.account_id is null
        or dimension = 'campaign' and o.campaign_id = dimension_id
        or dimension = 'content' and o.content_id = dimension_id
        or dimension = 'account' and o.account_id = dimension_id)
    order by o.metric_code,o.currency_code,o.paid_type,o.metric_period,o.campaign_id,o.content_id,o.account_id,s.collected_at desc,o.id desc
  )
  select d.code,d.label,d.unit,x.currency_code,x.paid_type,sum(x.metric_value),max(x.collected_at),
    count(distinct x.snapshot_id),array_agg(distinct x.source_label)
  from selected x join public.analytics_metric_dictionary d on d.code = x.metric_code and d.active
  group by d.code,d.label,d.unit,x.currency_code,x.paid_type
  order by d.code,x.currency_code,x.paid_type;
$$;
