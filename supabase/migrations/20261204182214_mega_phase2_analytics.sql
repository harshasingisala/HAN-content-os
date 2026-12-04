-- A global dictionary gives normalized observations stable units and aggregation rules.
create table public.analytics_metric_dictionary (
  code text primary key check (code ~ '^[a-z][a-z0-9_]{1,63}$'),
  label text not null,
  unit text not null check (unit in ('count','seconds','minutes','ratio','currency')),
  aggregation text not null check (aggregation in ('sum','latest','weighted_mean')),
  paid_breakdown boolean not null default false,
  description text not null,
  active boolean not null default true
);
insert into public.analytics_metric_dictionary(code,label,unit,aggregation,paid_breakdown,description) values
 ('impressions','Impressions','count','sum',true,'Times content appeared on screen.'),
 ('reach','Reach','count','sum',true,'Unique people or accounts reached. Provider definitions may differ.'),
 ('engagements','Engagements','count','sum',true,'Provider-defined aggregate interactions.'),
 ('likes','Likes','count','sum',true,'Reactions or likes reported by the source.'),
 ('comments','Comments','count','sum',true,'Comments reported by the source.'),
 ('shares','Shares','count','sum',true,'Shares or reposts reported by the source.'),
 ('clicks','Clicks','count','sum',true,'Clicks reported by the source.'),
 ('video_views','Video views','count','sum',true,'Video views using the provider definition.'),
 ('watch_time_seconds','Watch time','seconds','sum',true,'Total watch time in seconds.'),
 ('followers_gained','Followers gained','count','sum',false,'Gross new followers in the period.'),
 ('followers_lost','Followers lost','count','sum',false,'Followers lost in the period.'),
 ('profile_visits','Profile visits','count','sum',true,'Profile visits reported by the source.'),
 ('ad_spend','Ad spend','currency','sum',true,'Paid-media spend. Requires an ISO currency code.'),
 ('conversions','Conversions','count','sum',true,'Conversions reported by the source.');
alter table public.analytics_metric_dictionary enable row level security;
revoke all on public.analytics_metric_dictionary from public, anon, authenticated;
grant select on public.analytics_metric_dictionary to authenticated;
create policy analytics_metric_dictionary_read on public.analytics_metric_dictionary for select to authenticated using (active);

create table public.analytics_snapshots (
  id uuid primary key,
  organization_id uuid not null,
  client_id uuid not null,
  idempotency_key uuid not null,
  source text not null check (source in ('manual','instagram','facebook','linkedin','youtube')),
  source_label text not null check (length(btrim(source_label)) between 3 and 160),
  integration_connection_id uuid,
  period_start date not null,
  period_end date not null,
  collected_at timestamptz not null default clock_timestamp(),
  collected_by uuid not null references auth.users(id) on delete restrict,
  status text not null check (status in ('complete','partial','failed')),
  unique (organization_id,client_id,id),
  unique (organization_id,client_id,idempotency_key),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  foreign key (organization_id,client_id,integration_connection_id)
    references public.integration_connections(organization_id,client_id,id) on delete restrict,
  check (period_start <= period_end),
  check ((source = 'manual' and integration_connection_id is null)
      or (source <> 'manual' and integration_connection_id is not null))
);
create index analytics_snapshots_period on public.analytics_snapshots(organization_id,client_id,period_start,period_end,collected_at desc);

create table public.analytics_observations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  snapshot_id uuid not null,
  campaign_id uuid,
  content_id uuid,
  account_id uuid,
  metric_code text not null references public.analytics_metric_dictionary(code) on delete restrict,
  metric_value numeric(24,6) not null check (metric_value >= 0),
  metric_period date not null,
  currency_code text,
  paid_type text not null default 'unknown' check (paid_type in ('organic','paid','unknown','total')),
  provider_metric text check (provider_metric is null or length(provider_metric) <= 160),
  observed_at timestamptz not null default clock_timestamp(),
  foreign key (organization_id,client_id,snapshot_id)
    references public.analytics_snapshots(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,campaign_id) references public.campaigns(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,content_id) references public.content_items(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,account_id) references public.social_accounts(organization_id,client_id,id) on delete restrict,
  check (num_nonnulls(campaign_id,content_id,account_id) <= 1),
  check ((metric_code = 'ad_spend' and currency_code ~ '^[A-Z]{3}$') or
    (metric_code <> 'ad_spend' and currency_code is null))
);
create index analytics_observations_snapshot on public.analytics_observations(organization_id,client_id,snapshot_id,metric_code);
create index analytics_observations_content on public.analytics_observations(organization_id,client_id,content_id,metric_code);

create table public.analytics_metric_gaps (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  snapshot_id uuid not null,
  metric_code text not null references public.analytics_metric_dictionary(code) on delete restrict,
  reason text not null check (reason in ('not_collected','unsupported','permission_denied','provider_omitted','rate_limited','unavailable','manual_not_supplied')),
  detail text check (detail is null or length(detail) <= 500),
  foreign key (organization_id,client_id,snapshot_id)
    references public.analytics_snapshots(organization_id,client_id,id) on delete restrict
);

do $$
declare relation text;
begin
  foreach relation in array array['analytics_snapshots','analytics_observations','analytics_metric_gaps'] loop
    execute format('alter table public.%I enable row level security',relation);
    execute format('revoke all on public.%I from public, anon, authenticated',relation);
    execute format('grant select on public.%I to authenticated',relation);
    execute format('create policy %I on public.%I for select to authenticated using (han_private.can_access(organization_id,client_id))',
      relation || '_read',relation);
  end loop;
end;
$$;

create function han_private.immutable_analytics_row()
returns trigger language plpgsql security definer set search_path = '' as $$
begin raise exception 'Analytics snapshots are append-only' using errcode = '55000'; end;
$$;
revoke execute on function han_private.immutable_analytics_row() from public,anon,authenticated,service_role;
create trigger analytics_snapshots_immutable before update or delete on public.analytics_snapshots
  for each row execute function han_private.immutable_analytics_row();
create trigger analytics_observations_immutable before update or delete on public.analytics_observations
  for each row execute function han_private.immutable_analytics_row();
create trigger analytics_gaps_immutable before update or delete on public.analytics_metric_gaps
  for each row execute function han_private.immutable_analytics_row();

create function han_private.record_manual_analytics_snapshot(org uuid,client uuid,snapshot uuid,idempotency uuid,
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
    or (metric_info.unit = 'currency' and currency !~ '^[A-Z]{3}$')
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
create function public.record_manual_analytics_snapshot(org uuid,client uuid,snapshot uuid,idempotency uuid,
  period_from date,period_to date,metric text,amount numeric,currency text default null,paid text default 'unknown',
  dimension text default 'client',dimension_id uuid default null)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.record_manual_analytics_snapshot(org,client,snapshot,idempotency,period_from,period_to,
    metric,amount,currency,paid,dimension,dimension_id);
$$;
revoke execute on function han_private.record_manual_analytics_snapshot(uuid,uuid,uuid,uuid,date,date,text,numeric,text,text,text,uuid),
  public.record_manual_analytics_snapshot(uuid,uuid,uuid,uuid,date,date,text,numeric,text,text,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.record_manual_analytics_snapshot(uuid,uuid,uuid,uuid,date,date,text,numeric,text,text,text,uuid) to authenticated;

create function public.analytics_aggregate(org uuid,client uuid,period_from date,period_to date,
  dimension text default 'client',dimension_id uuid default null)
returns table(metric_code text,label text,unit text,currency_code text,paid_type text,total numeric,
  latest_at timestamptz,source_count bigint,source_labels text[])
language sql stable security invoker set search_path = '' as $$
  with selected as (
    select distinct on (o.metric_code,o.currency_code,o.paid_type,o.metric_period,o.campaign_id,o.content_id,o.account_id)
      o.metric_code,o.currency_code,o.paid_type,o.metric_value,o.metric_period,o.observed_at,s.source_label,s.collected_at,
      o.campaign_id,o.content_id,o.account_id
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
    count(distinct x.source_label),array_agg(distinct x.source_label)
  from selected x join public.analytics_metric_dictionary d on d.code = x.metric_code and d.active
  group by d.code,d.label,d.unit,x.currency_code,x.paid_type
  order by d.code,x.currency_code,x.paid_type;
$$;
revoke execute on function public.analytics_aggregate(uuid,uuid,date,date,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.analytics_aggregate(uuid,uuid,date,date,text,uuid) to authenticated;
