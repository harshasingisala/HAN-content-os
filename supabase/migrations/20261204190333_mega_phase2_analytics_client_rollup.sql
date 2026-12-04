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
      and (dimension = 'client' and dimension_id is null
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
