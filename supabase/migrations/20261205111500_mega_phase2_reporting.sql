create table public.report_snapshots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  report_kind text not null check (report_kind in ('internal','client_safe')),
  period_start date not null,
  period_end date not null,
  client_timezone text not null,
  data jsonb not null check (pg_catalog.jsonb_typeof(data)='object' and pg_catalog.octet_length(data::text)<=1048576),
  calculation_version integer not null check (calculation_version>0),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id,client_id,id),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  check (period_start<=period_end and period_end-period_start<=400)
);
create index report_snapshots_by_period on public.report_snapshots(organization_id,client_id,created_at desc,id);
create index report_snapshots_by_creator on public.report_snapshots(created_by);
alter table public.report_snapshots enable row level security;
revoke all on public.report_snapshots from public,anon,authenticated;
grant select on public.report_snapshots to authenticated;
create policy report_snapshots_read on public.report_snapshots for select to authenticated
  using (han_private.can_access(organization_id,client_id));

create table public.report_export_audit (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  report_id uuid not null,
  export_format text not null check (export_format in ('csv','pdf')),
  actor_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  foreign key (organization_id,client_id,report_id) references public.report_snapshots(organization_id,client_id,id) on delete restrict
);
create index report_exports_by_report on public.report_export_audit(organization_id,client_id,report_id,created_at desc);
alter table public.report_export_audit enable row level security;
revoke all on public.report_export_audit from public,anon,authenticated;
grant select on public.report_export_audit to authenticated;
create policy report_export_audit_read on public.report_export_audit for select to authenticated
  using (han_private.can_access(organization_id,client_id));

create function han_private.create_report_snapshot(org uuid,client uuid,report uuid,report_kind text,period_from date,period_to date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare timezone_name text;
declare report_data jsonb;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  select c.timezone into timezone_name from public.clients c where c.id=client and c.organization_id=org;
  if timezone_name is null or report_kind not in ('internal','client_safe') or period_from is null or period_to is null
    or period_from>period_to or period_to-period_from>400 then raise exception 'Invalid report period or type' using errcode='22023'; end if;
  with observations as (
    select distinct on (o.metric_code,o.currency_code,o.paid_type,o.metric_period,o.campaign_id,o.content_id,o.account_id)
      o.metric_code,o.currency_code,o.paid_type,o.metric_value,o.metric_period,o.observed_at,s.source_label,s.collected_at,
      o.campaign_id,o.content_id,o.account_id
    from public.analytics_observations o join public.analytics_snapshots s on s.id=o.snapshot_id
      and s.organization_id=o.organization_id and s.client_id=o.client_id
    where o.organization_id=org and o.client_id=client and o.metric_period between period_from and period_to
    order by o.metric_code,o.currency_code,o.paid_type,o.metric_period,o.campaign_id,o.content_id,o.account_id,s.collected_at desc,o.id desc
  ), analytics as (
    select coalesce(pg_catalog.jsonb_agg(row_data order by metric_code,currency_code,paid_type),'[]'::jsonb) data from (
      select d.code metric_code,x.currency_code,x.paid_type,
        pg_catalog.jsonb_build_object('metric_code',d.code,'label',d.label,'definition',d.description,'unit',d.unit,'currency_code',x.currency_code,
          'paid_type',x.paid_type,'value',sum(x.metric_value)::text,'latest_at',max(x.collected_at),
          'source_count',count(distinct x.source_label),'sources',array_agg(distinct x.source_label)) row_data
      from observations x join public.analytics_metric_dictionary d on d.code=x.metric_code and d.active
      group by d.code,d.label,d.unit,x.currency_code,x.paid_type
    ) grouped_metrics
  ), publication as (
    select pg_catalog.jsonb_build_object('status',p.status,'publication_count',count(*)::integer) data
    from public.publications p where p.organization_id=org and p.client_id=client
      and (coalesce(p.published_at,p.scheduled_at) at time zone timezone_name)::date between period_from and period_to group by p.status
  ), gaps as (
    select coalesce(pg_catalog.jsonb_agg(row_data order by metric_code,reason),'[]'::jsonb) data from (
      select g.metric_code,g.reason,pg_catalog.jsonb_build_object('metric_code',g.metric_code,'reason',g.reason,'count',count(*)::integer) row_data
      from public.analytics_metric_gaps g join public.analytics_snapshots s on s.id=g.snapshot_id
        and s.organization_id=g.organization_id and s.client_id=g.client_id
      where g.organization_id=org and g.client_id=client and s.period_start<=period_to and s.period_end>=period_from
      group by g.metric_code,g.reason
    ) grouped_gaps
  ), freshness as (
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('source',source_label,'last_collected_at',latest_collected,
      'freshness_days',greatest(0,((pg_catalog.now() at time zone timezone_name)::date-latest_collected::date))::integer)
      order by source_label),'[]'::jsonb) data
    from (select s.source_label,max(s.collected_at) latest_collected from public.analytics_snapshots s
      where s.organization_id=org and s.client_id=client and s.period_end>=period_from and s.period_start<=period_to
      group by s.source_label) sources
  ), finance as (
    select coalesce(pg_catalog.jsonb_agg(data order by data->>'currency_code'),'[]'::jsonb) data from (
      select pg_catalog.jsonb_build_object('currency_code',t.currency_code,
        'gross_sales',coalesce(sum(t.amount) filter(where t.record_type='sale'),0)::text,
        'refunds',coalesce(sum(t.amount) filter(where t.record_type='refund'),0)::text,
        'adjustments',coalesce(sum(t.amount) filter(where t.record_type='adjustment'),0)::text,
        'net_sales',coalesce(sum(case when t.record_type='sale' then t.amount when t.record_type='refund' then -t.amount else t.amount end),0)::text,
        'marketing_cost',coalesce((select sum(m.amount) from public.marketing_costs m where m.organization_id=org and m.client_id=client
          and m.currency_code=t.currency_code and m.incurred_on between period_from and period_to),0)::text) data
      from public.sales_transactions t where t.organization_id=org and t.client_id=client
        and (t.occurred_at at time zone timezone_name)::date between period_from and period_to group by t.currency_code
      union all
      select pg_catalog.jsonb_build_object('currency_code',m.currency_code,'gross_sales','0','refunds','0','adjustments','0','net_sales','0',
        'marketing_cost',sum(m.amount)::text) from public.marketing_costs m where m.organization_id=org and m.client_id=client
        and m.incurred_on between period_from and period_to and not exists(select 1 from public.sales_transactions t
          where t.organization_id=org and t.client_id=client and t.currency_code=m.currency_code
            and (t.occurred_at at time zone timezone_name)::date between period_from and period_to) group by m.currency_code
    ) finance_rows
  ), selected_attribution as (
    select r.id,r.model from public.attribution_runs r where r.organization_id=org and r.client_id=client
      and r.period_start<=period_to and r.period_end>=period_from order by r.created_at desc,r.id desc limit 1
  ), attribution as (
    select coalesce(pg_catalog.jsonb_agg(row_data order by currency_code,unattributed,campaign_id),'[]'::jsonb) data from (
      select a.campaign_id,a.currency_code,a.unattributed,
        pg_catalog.jsonb_build_object('campaign_id',a.campaign_id,'currency_code',a.currency_code,'unattributed',a.unattributed,
          'allocated_revenue',sum(a.allocated_revenue)::text,'transaction_count',count(distinct a.transaction_id)) row_data
      from public.attribution_allocations a join selected_attribution r on r.id=a.attribution_run_id
      where a.organization_id=org and a.client_id=client group by a.campaign_id,a.currency_code,a.unattributed
    ) attributed_rows
  )
  select pg_catalog.jsonb_build_object('schema_version',1,'period',pg_catalog.jsonb_build_object('start',period_from,'end',period_to,
      'timezone',timezone_name),'analytics',coalesce((select data from analytics),'[]'::jsonb),
    'missing_metrics',coalesce((select data from gaps),'[]'::jsonb),'freshness',coalesce((select data from freshness),'[]'::jsonb),
    'publishing',coalesce((select pg_catalog.jsonb_agg(data order by data->>'status') from publication),'[]'::jsonb),
    'finance',coalesce((select data from finance),'[]'::jsonb),'disclosures',pg_catalog.jsonb_build_array(
      'Missing provider metrics are shown as gaps and are not zero.',
      'Financial values are client-reported/imported and remain separate from HAN service revenue.',
      'Analytics values preserve their source labels and collection freshness.',
      'Attribution allocations are modeled from the latest saved run that overlaps this report period; no run means not calculated.')) ||
      pg_catalog.jsonb_build_object('attribution',coalesce((select data from attribution),'[]'::jsonb),
        'attribution_run_id',(select id from selected_attribution),'attribution_model',(select model from selected_attribution)) into report_data;
  insert into public.report_snapshots(id,organization_id,client_id,report_kind,period_start,period_end,client_timezone,data,calculation_version,created_by)
    values(report,org,client,report_kind,period_from,period_to,timezone_name,report_data,1,auth.uid());
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),report,'report.snapshot_created');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values(org,client,report,report,'report.snapshot_created',pg_catalog.jsonb_build_object('kind',report_kind,'from',period_from,'to',period_to));
  return report;
end;
$$;
create function public.create_report_snapshot(org uuid,client uuid,report uuid,report_kind text,period_from date,period_to date)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.create_report_snapshot(org,client,report,report_kind,period_from,period_to);
$$;

create function han_private.record_report_export(org uuid,client uuid,report uuid,format text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if format not in ('csv','pdf') or not exists(select 1 from public.report_snapshots r where r.id=report and r.organization_id=org and r.client_id=client)
    then raise exception 'Report is unavailable' using errcode='42501'; end if;
  insert into public.report_export_audit(organization_id,client_id,report_id,export_format,actor_id)
    values(org,client,report,format,auth.uid()) returning id into result;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),report,'report.export_'||format);
  return result;
end;
$$;
create function public.record_report_export(org uuid,client uuid,report uuid,format text)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.record_report_export(org,client,report,format);
$$;
revoke all on function han_private.create_report_snapshot(uuid,uuid,uuid,text,date,date),public.create_report_snapshot(uuid,uuid,uuid,text,date,date),
  han_private.record_report_export(uuid,uuid,uuid,text),public.record_report_export(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function han_private.create_report_snapshot(uuid,uuid,uuid,text,date,date),public.create_report_snapshot(uuid,uuid,uuid,text,date,date),
  han_private.record_report_export(uuid,uuid,uuid,text),public.record_report_export(uuid,uuid,uuid,text) to authenticated;
