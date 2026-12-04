create or replace function han_jobs.persist_analytics_snapshot(job uuid,token uuid,snapshot uuid,observations jsonb,gaps jsonb)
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
  if not found then raise exception 'analytics_account_unavailable' using errcode = '22023'; end if;
  if jsonb_typeof(observations) is distinct from 'array' then raise exception 'analytics_observations_not_array' using errcode = '22023'; end if;
  if jsonb_typeof(gaps) is distinct from 'array' then raise exception 'analytics_gaps_not_array' using errcode = '22023'; end if;
  if jsonb_array_length(observations) > 5000 or jsonb_array_length(gaps) > 500 then
    raise exception 'analytics_batch_too_large' using errcode = '22023'; end if;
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
    if jsonb_typeof(sample) is distinct from 'object' then raise exception 'analytics_observation_not_object' using errcode = '22023'; end if;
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
    if jsonb_typeof(gap) is distinct from 'object' then raise exception 'analytics_gap_not_object' using errcode = '22023'; end if;
    metric := gap->>'metricCode';
    if not exists(select 1 from public.analytics_metric_dictionary m where m.code = metric and m.active)
      or gap->>'reason' not in ('not_collected','unsupported','permission_denied','provider_omitted','rate_limited','unavailable')
      or length(coalesce(gap->>'detail','')) > 500 then
      raise exception 'Invalid analytics missing-data reason' using errcode = '22023'; end if;
    insert into public.analytics_metric_gaps(organization_id,client_id,snapshot_id,metric_code,reason,detail)
    values(j.organization_id,j.client_id,snapshot,metric,gap->>'reason',nullif(gap->>'detail',''));
    total_gaps := total_gaps + 1;
  end loop;
  if total_rows = 0 and total_gaps = 0 then raise exception 'Empty analytics collection must disclose missing metrics' using errcode = '22023'; end if;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(j.organization_id,j.client_id,j.requested_by,snapshot,'analytics.provider_snapshot');
  return snapshot;
end;
$$;
