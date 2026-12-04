insert into public.analytics_metric_dictionary(code,label,unit,aggregation,paid_breakdown,description)
values ('estimated_revenue','Estimated platform revenue','currency','sum',true,
  'Provider-estimated creator or platform revenue. Not client sales or agency service revenue.');

alter table public.analytics_observations drop constraint analytics_observations_check;
alter table public.analytics_observations add constraint analytics_observations_currency_code_check
  check ((metric_code in ('ad_spend','estimated_revenue') and currency_code ~ '^[A-Z]{3}$') or
    (metric_code not in ('ad_spend','estimated_revenue') and currency_code is null));

create or replace function han_private.record_manual_analytics_snapshot(org uuid,client uuid,snapshot uuid,idempotency uuid,
  period_from date,period_to date,metric text,amount numeric,currency text,paid text,dimension text,dimension_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare existing public.analytics_snapshots;
declare metric_info public.analytics_metric_dictionary;
declare campaign uuid;
declare content uuid;
declare account uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  select * into existing from public.analytics_snapshots s where s.organization_id = org and s.client_id = client
    and s.idempotency_key = idempotency for update;
  if existing.id is not null then
    if existing.id <> snapshot or existing.source <> 'manual' or existing.period_start <> period_from
      or existing.period_end <> period_to or existing.collected_by <> auth.uid() then
      raise exception 'Analytics idempotency key conflict' using errcode = '23505';
    end if;
    return existing.id;
  end if;
  select * into metric_info from public.analytics_metric_dictionary m where m.code = metric and m.active;
  if metric_info.code is null or amount is null or amount < 0 or amount > 999999999999999999.999999
    or period_from is null or period_to is null or period_from > period_to or period_to > current_date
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
  insert into public.analytics_snapshots(id,organization_id,client_id,idempotency_key,source,source_label,
    period_start,period_end,collected_by,status)
  values(snapshot,org,client,idempotency,'manual','Manually entered',period_from,period_to,auth.uid(),'complete');
  insert into public.analytics_observations(organization_id,client_id,snapshot_id,campaign_id,content_id,account_id,
    metric_code,metric_value,metric_period,currency_code,paid_type)
  values(org,client,snapshot,campaign,content,account,metric,amount,period_to,currency,paid);
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
  values(org,client,auth.uid(),snapshot,'analytics.manual_snapshot');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
  values(org,client,snapshot,idempotency,'analytics.manual_snapshot');
  return snapshot;
end;
$$;
