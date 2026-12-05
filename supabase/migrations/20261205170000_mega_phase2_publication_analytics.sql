alter table public.publications add constraint publications_scope_id_unique unique (organization_id,client_id,id);

alter table public.analytics_observations add column publication_id uuid;
alter table public.analytics_observations add constraint analytics_observations_publication_scope_fk
  foreign key (organization_id,client_id,publication_id)
  references public.publications(organization_id,client_id,id) on delete restrict;
alter table public.analytics_observations add constraint analytics_observations_one_entity
  check (num_nonnulls(campaign_id,content_id,account_id,publication_id) <= 1);
create index analytics_observations_publication
  on public.analytics_observations(organization_id,client_id,publication_id,metric_code)
  where publication_id is not null;

create function public.record_manual_publication_analytics(org uuid,client uuid,snapshot uuid,idempotency uuid,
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
revoke execute on function public.record_manual_publication_analytics(uuid,uuid,uuid,uuid,date,date,text,numeric,text,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.record_manual_publication_analytics(uuid,uuid,uuid,uuid,date,date,text,numeric,text,text,uuid)
  to authenticated;

create or replace function public.analytics_aggregate(org uuid,client uuid,period_from date,period_to date,
  dimension text default 'client',dimension_id uuid default null)
returns table(metric_code text,label text,unit text,currency_code text,paid_type text,total numeric,
  latest_at timestamptz,source_count bigint,source_labels text[])
language sql stable security invoker set search_path = '' as $$
  with selected as (
    select distinct on (o.metric_code,o.currency_code,o.paid_type,o.metric_period,o.campaign_id,o.content_id,o.account_id,o.publication_id)
      o.metric_code,o.currency_code,o.paid_type,o.metric_value,o.metric_period,o.observed_at,s.source_label,s.collected_at,
      o.campaign_id,o.content_id,o.account_id,o.publication_id
    from public.analytics_observations o join public.analytics_snapshots s
      on s.id=o.snapshot_id and s.organization_id=o.organization_id and s.client_id=o.client_id
    where o.organization_id=org and o.client_id=client and o.metric_period between period_from and period_to
      and period_from<=period_to
      and (dimension='client' and dimension_id is null and o.campaign_id is null and o.content_id is null and o.account_id is null and o.publication_id is null
        or dimension='campaign' and o.campaign_id=dimension_id
        or dimension='content' and o.content_id=dimension_id
        or dimension='account' and o.account_id=dimension_id
        or dimension='publication' and o.publication_id=dimension_id)
    order by o.metric_code,o.currency_code,o.paid_type,o.metric_period,o.campaign_id,o.content_id,o.account_id,o.publication_id,s.collected_at desc,o.id desc
  )
  select d.code,d.label,d.unit,x.currency_code,x.paid_type,sum(x.metric_value),max(x.collected_at),
    count(distinct x.source_label),array_agg(distinct x.source_label)
  from selected x join public.analytics_metric_dictionary d on d.code=x.metric_code and d.active
  group by d.code,d.label,d.unit,x.currency_code,x.paid_type
  order by d.code,x.currency_code,x.paid_type;
$$;
revoke execute on function public.analytics_aggregate(uuid,uuid,date,date,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.analytics_aggregate(uuid,uuid,date,date,text,uuid) to authenticated;
