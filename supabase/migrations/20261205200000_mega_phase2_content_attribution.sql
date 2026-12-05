alter table public.attribution_allocations add column utm_content text;
alter table public.attribution_allocations add constraint attribution_allocations_utm_content_length
  check (utm_content is null or length(utm_content)<=200);
alter table public.attribution_allocations drop constraint attribution_allocations_attribution_run_id_transaction_id_campaign_id_key;
create unique index attribution_allocations_touch_identity
  on public.attribution_allocations(attribution_run_id,transaction_id,campaign_id,utm_content) nulls not distinct;
create index attribution_by_content
  on public.attribution_allocations(organization_id,client_id,attribution_run_id,utm_content,currency_code)
  where utm_content is not null;

create or replace function han_private.run_revenue_attribution(org uuid,client uuid,run uuid,model text,period_from date,period_to date,focus_campaign uuid)
returns bigint language plpgsql security definer set search_path = '' as $$
declare run_number bigint;
declare client_timezone text;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  if model not in ('first_touch','last_touch','linear','position_based','campaign_specific') or period_from is null or period_to is null
    or period_from > period_to or period_to-period_from > 3660 or (model = 'campaign_specific' and focus_campaign is null)
    or (model <> 'campaign_specific' and focus_campaign is not null) then
    raise exception 'Invalid attribution request' using errcode = '22023'; end if;
  select c.timezone into client_timezone from public.clients c where c.id = client and c.organization_id = org for update;
  select coalesce(max(r.run_number),0) + 1 into run_number from public.attribution_runs r where r.organization_id = org and r.client_id = client;
  if (select count(*) from public.sales_transactions s where s.organization_id=org and s.client_id=client and s.record_type='sale'
    and (s.occurred_at at time zone client_timezone)::date between period_from and period_to) > 50000 then
    raise exception 'Attribution window exceeds the 50000-sale processing bound' using errcode = '22023'; end if;
  insert into public.attribution_runs(id,organization_id,client_id,run_number,model,focus_campaign_id,period_start,period_end,calculation_version,created_by)
    values(run,org,client,run_number,model,focus_campaign,period_from,period_to,2,auth.uid());
  with eligible as (
    select s.id,s.currency_code,s.lead_id,s.occurred_at,s.amount - coalesce((select sum(case when x.record_type='refund' then x.amount
      when x.record_type='adjustment' then -x.amount else 0 end) from public.sales_transactions x
      where x.original_transaction_id=s.id and x.organization_id=org and x.client_id=client),0) as revenue
    from public.sales_transactions s where s.organization_id=org and s.client_id=client and s.record_type='sale'
      and (s.occurred_at at time zone client_timezone)::date between period_from and period_to
  ), touch_rows as (
    select e.id transaction_id,t.id touch_id,t.campaign_id,nullif(btrim(t.utm_content),'') utm_content,
      row_number() over (partition by e.id order by t.occurred_at,t.id) as first_order,
      row_number() over (partition by e.id order by t.occurred_at desc,t.id desc) as last_order,
      count(*) over (partition by e.id) as touch_count
    from eligible e join public.lead_touchpoints t on t.organization_id=org and t.client_id=client and t.lead_id=e.lead_id
      and t.occurred_at <= e.occurred_at and (model <> 'campaign_specific' or t.campaign_id=focus_campaign)
    where e.revenue > 0
  ), weighted as (
    select transaction_id,campaign_id,utm_content,touch_count,
      case model when 'first_touch' then case when first_order=1 then 1::numeric else 0::numeric end
        when 'last_touch' then case when last_order=1 then 1::numeric else 0::numeric end
        when 'campaign_specific' then 1::numeric/touch_count when 'linear' then 1::numeric/touch_count
        else case when touch_count=1 then 1::numeric when touch_count=2 then case when first_order=1 then .4 else .6 end
          when first_order=1 or last_order=1 then .4 else .2/(touch_count-2) end end as weight
    from touch_rows
  ), campaign_weights as (
    select transaction_id,campaign_id,utm_content,max(touch_count)::integer touch_count,sum(weight) weight
    from weighted where weight>0 group by transaction_id,campaign_id,utm_content
  ), allocations as (
    select e.id transaction_id,e.currency_code,e.revenue eligible_revenue,cw.campaign_id,cw.utm_content,cw.touch_count,false unattributed,cw.weight
    from eligible e join campaign_weights cw on cw.transaction_id=e.id where e.revenue>0
    union all
    select e.id,e.currency_code,e.revenue,null::uuid,null::text,0,true,1::numeric from eligible e where e.revenue>0
      and not exists(select 1 from campaign_weights cw where cw.transaction_id=e.id)
  ), floored as (
    select a.*,floor(a.eligible_revenue*a.weight*1000000) floor_units,
      row_number() over(partition by a.transaction_id
        order by (a.eligible_revenue*a.weight*1000000-floor(a.eligible_revenue*a.weight*1000000)) desc,
          a.campaign_id nulls first,a.utm_content nulls first) remainder_order
    from allocations a
  ), balanced as (
    select f.*,f.eligible_revenue*1000000-sum(f.floor_units) over(partition by f.transaction_id) remainder_units from floored f
  )
  insert into public.attribution_allocations(organization_id,client_id,attribution_run_id,transaction_id,campaign_id,utm_content,currency_code,
    eligible_revenue,allocated_revenue,touchpoint_count,unattributed)
  select org,client,run,b.transaction_id,b.campaign_id,b.utm_content,b.currency_code,b.eligible_revenue,
    ((b.floor_units+case when b.remainder_order<=b.remainder_units then 1 else 0 end)/1000000)::numeric(20,6),b.touch_count,b.unattributed
  from balanced b;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event) values(org,client,auth.uid(),run,'finance.attribution_calculated');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values(org,client,run,run,'finance.attribution_calculated',pg_catalog.jsonb_build_object('model',model,'version',run_number,'calculation_version',2));
  return run_number;
end;
$$;

create or replace function han_private.create_content_attribution_report_snapshot(org uuid,client uuid,report uuid,report_kind text,
  period_from date,period_to date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare result uuid;
declare content_breakdown jsonb;
declare client_timezone text;
begin
  result:=han_private.create_revenue_intelligence_report_snapshot(org,client,report,report_kind,period_from,period_to);
  select c.timezone into client_timezone from public.clients c where c.id=client and c.organization_id=org;
  with selected_run as (
    select (select r.id from public.attribution_runs r where r.organization_id=org and r.client_id=client
      and r.period_start<=period_to and r.period_end>=period_from order by r.created_at desc,r.id desc limit 1) id
  ), rows_by_content as (
    select a.campaign_id,a.utm_content,a.currency_code,a.unattributed,sum(a.allocated_revenue) amount,
      count(distinct a.transaction_id)::integer transaction_count
    from selected_run r join public.attribution_allocations a on a.attribution_run_id=r.id and a.organization_id=org and a.client_id=client
    join public.sales_transactions t on t.id=a.transaction_id and t.organization_id=org and t.client_id=client
      and (t.occurred_at at time zone client_timezone)::date between period_from and period_to
    group by a.campaign_id,a.utm_content,a.currency_code,a.unattributed
  )
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('campaign_id',x.campaign_id,'campaign_name',coalesce(c.name,'Unattributed / no campaign'),
    'utm_content',x.utm_content,'content_label',coalesce(x.utm_content,'Content not identified'),'currency_code',x.currency_code,
    'unattributed',x.unattributed,'allocated_revenue',x.amount::text,'transaction_count',x.transaction_count)
    order by x.currency_code,x.unattributed,c.name,x.utm_content),'[]'::jsonb)
  into content_breakdown from rows_by_content x left join public.campaigns c on c.id=x.campaign_id and c.organization_id=org and c.client_id=client;
  update public.report_snapshots r set data=r.data||pg_catalog.jsonb_build_object('schema_version',3,'content_attribution',content_breakdown,
    'disclosures',r.data->'disclosures'||pg_catalog.jsonb_build_array(
      'Content attribution groups saved revenue allocations by the UTM content label on each lead touchpoint. Missing labels are reported as content not identified.',
      'Marketing costs are only recorded at campaign level, so content-level return on cost is not calculated.')),
    calculation_version=3
  where r.id=result and r.organization_id=org and r.client_id=client;
  return result;
end;
$$;
revoke execute on function han_private.create_content_attribution_report_snapshot(uuid,uuid,uuid,text,date,date) from public,anon,authenticated,service_role;
grant execute on function han_private.create_content_attribution_report_snapshot(uuid,uuid,uuid,text,date,date) to authenticated;
create or replace function public.create_report_snapshot(org uuid,client uuid,report uuid,report_kind text,period_from date,period_to date)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.create_content_attribution_report_snapshot(org,client,report,report_kind,period_from,period_to);
$$;
revoke execute on function public.create_report_snapshot(uuid,uuid,uuid,text,date,date) from public,anon,authenticated,service_role;
grant execute on function public.create_report_snapshot(uuid,uuid,uuid,text,date,date) to authenticated;
