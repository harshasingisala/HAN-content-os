create function han_private.create_revenue_intelligence_report_snapshot(org uuid,client uuid,report uuid,report_kind text,
  period_from date,period_to date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare result uuid;
declare client_timezone text;
declare lead_funnel jsonb;
declare campaign_roi jsonb;
declare attribution_breakdown jsonb;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  select c.timezone into client_timezone from public.clients c where c.id=client and c.organization_id=org;
  if client_timezone is null or period_from is null or period_to is null or period_from>period_to or period_to-period_from>400 then
    raise exception 'Invalid report period' using errcode='22023';
  end if;
  result:=han_private.create_report_snapshot(org,client,report,report_kind,period_from,period_to);

  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('campaign_id',f.campaign_id,
    'campaign_name',coalesce(c.name,'Unattributed / no campaign'),'lead_count',f.lead_count,'converted_count',f.converted_count,
    'conversion_rate_percent',case when f.lead_count=0 then null else pg_catalog.round(f.converted_count::numeric*100/f.lead_count,2)::text end)
    order by coalesce(c.name,'Unattributed / no campaign'),f.campaign_id),'[]'::jsonb)
  into lead_funnel
  from (
    select l.campaign_id,count(*)::integer lead_count,
      count(*) filter(where l.converted_at is not null and (l.converted_at at time zone client_timezone)::date<=period_to)::integer converted_count
    from public.leads l where l.organization_id=org and l.client_id=client
      and (l.created_at at time zone client_timezone)::date between period_from and period_to
    group by l.campaign_id
  ) f left join public.campaigns c on c.id=f.campaign_id and c.organization_id=org and c.client_id=client;

  with selected_run as (
    select (select r.id from public.attribution_runs r where r.organization_id=org and r.client_id=client
      and r.period_start<=period_to and r.period_end>=period_from order by r.created_at desc,r.id desc limit 1) id
  ), rows_by_campaign as (
    select a.campaign_id,a.currency_code,a.unattributed,sum(a.allocated_revenue) amount,
      count(distinct a.transaction_id)::integer transaction_count
    from selected_run r join public.attribution_allocations a on a.attribution_run_id=r.id and a.organization_id=org and a.client_id=client
    join public.sales_transactions t on t.id=a.transaction_id and t.organization_id=org and t.client_id=client
      and (t.occurred_at at time zone client_timezone)::date between period_from and period_to
    group by a.campaign_id,a.currency_code,a.unattributed
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('campaign_id',x.campaign_id,'currency_code',x.currency_code,
    'unattributed',x.unattributed,'allocated_revenue',x.amount::text,'transaction_count',x.transaction_count)
    order by x.currency_code,x.unattributed,x.campaign_id),'[]'::jsonb)
  into attribution_breakdown from rows_by_campaign x;

  with selected_run as (
    select (select r.id from public.attribution_runs r where r.organization_id=org and r.client_id=client
      and r.period_start<=period_to and r.period_end>=period_from order by r.created_at desc,r.id desc limit 1) id
  ), allocated as (
    select a.campaign_id,a.currency_code,sum(a.allocated_revenue) amount,count(distinct a.transaction_id)::integer transaction_count
    from selected_run r join public.attribution_allocations a on a.attribution_run_id=r.id and a.organization_id=org and a.client_id=client
    join public.sales_transactions t on t.id=a.transaction_id and t.organization_id=org and t.client_id=client
      and (t.occurred_at at time zone client_timezone)::date between period_from and period_to
    where not a.unattributed and a.campaign_id is not null
    group by a.campaign_id,a.currency_code
  ), costs as (
    select m.campaign_id,m.currency_code,sum(m.amount) amount
    from public.marketing_costs m where m.organization_id=org and m.client_id=client and m.campaign_id is not null
      and m.incurred_on between period_from and period_to group by m.campaign_id,m.currency_code
  ), rows_by_campaign as (
    select coalesce(a.campaign_id,m.campaign_id) campaign_id,coalesce(a.currency_code,m.currency_code) currency_code,
      a.amount allocated_amount,a.transaction_count,coalesce(m.amount,0)::numeric(20,6) marketing_cost,r.id run_id
    from allocated a full join costs m on m.campaign_id=a.campaign_id and m.currency_code=a.currency_code
    cross join selected_run r
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('campaign_id',x.campaign_id,'campaign_name',c.name,
    'currency_code',x.currency_code,'attributed_revenue',case when x.run_id is null then null else coalesce(x.allocated_amount,0)::text end,
    'marketing_cost',x.marketing_cost::text,'attributed_transactions',coalesce(x.transaction_count,0),
    'roi_percent',case when x.run_id is null or x.marketing_cost=0 then null
      else pg_catalog.round((coalesce(x.allocated_amount,0)-x.marketing_cost)*100/x.marketing_cost,2)::text end)
    order by x.currency_code,c.name,x.campaign_id),'[]'::jsonb)
  into campaign_roi
  from rows_by_campaign x join public.campaigns c on c.id=x.campaign_id and c.organization_id=org and c.client_id=client;

  update public.report_snapshots r set data=r.data||pg_catalog.jsonb_build_object(
    'schema_version',2,'lead_funnel',lead_funnel,'campaign_roi',campaign_roi,
    'disclosures',(r.data->'disclosures')||pg_catalog.jsonb_build_array(
      'Lead conversion is a created-in-period cohort; conversion is counted when converted by the report end date in client-local time.',
      'Campaign ROI uses net attributed client sales from the selected saved attribution run and campaign-tagged marketing costs in this report period.',
      'Campaign ROI excludes unassigned marketing costs. A missing attribution run or zero campaign cost produces no ROI percentage.',
      'Pending duplicate lead candidates are counted as separate CRM records until a reviewer resolves them.',
      'Client revenue is separate from HAN Media Factory service revenue; service fees are not recorded in the client sales ledger.')),
    'attribution',attribution_breakdown,
    calculation_version=2
  where r.id=result and r.organization_id=org and r.client_id=client;
  return result;
end;
$$;

create or replace function public.create_report_snapshot(org uuid,client uuid,report uuid,report_kind text,period_from date,period_to date)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.create_revenue_intelligence_report_snapshot(org,client,report,report_kind,period_from,period_to);
$$;
revoke execute on function han_private.create_revenue_intelligence_report_snapshot(uuid,uuid,uuid,text,date,date) from public,anon,authenticated,service_role;
grant execute on function han_private.create_revenue_intelligence_report_snapshot(uuid,uuid,uuid,text,date,date) to authenticated;
revoke execute on function public.create_report_snapshot(uuid,uuid,uuid,text,date,date) from public,anon,authenticated,service_role;
grant execute on function public.create_report_snapshot(uuid,uuid,uuid,text,date,date) to authenticated;
