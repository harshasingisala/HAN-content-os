-- Correct wrapper privilege boundaries found by database contract execution.
-- The private SECURITY DEFINER routines perform their own membership/client checks.
create or replace function public.crm_add_stage(org uuid,client uuid,stage_label text)
returns uuid language sql security definer set search_path = '' as $$
  select han_private.crm_add_stage(org,client,stage_label);
$$;
create or replace function public.crm_create_lead(org uuid,client uuid,lead_name text,lead_email text default null,lead_phone text default null,
  lead_company text default null,lead_source text default 'manual',lead_notes text default '',campaign uuid default null,assigned uuid default null,
  utm_source text default null,utm_medium text default null,utm_campaign text default null,utm_term text default null,utm_content text default null)
returns uuid language sql security definer set search_path = '' as $$
  select han_private.crm_create_lead(org,client,lead_name,lead_email,lead_phone,lead_company,lead_source,lead_notes,campaign,assigned,
    utm_source,utm_medium,utm_campaign,utm_term,utm_content);
$$;
create or replace function public.crm_move_lead(org uuid,client uuid,lead uuid,next_stage uuid,note text default '')
returns void language sql security definer set search_path = '' as $$
  select han_private.crm_move_lead(org,client,lead,next_stage,note);
$$;
create or replace function public.crm_record_activity(org uuid,client uuid,lead uuid,activity_kind text,body text,due timestamptz default null)
returns uuid language sql security definer set search_path = '' as $$
  select han_private.crm_record_activity(org,client,lead,activity_kind,body,due);
$$;
create or replace function public.crm_complete_activity(org uuid,client uuid,lead uuid,activity uuid)
returns void language sql security definer set search_path = '' as $$
  select han_private.crm_complete_activity(org,client,lead,activity);
$$;
create or replace function public.crm_import_leads(org uuid,client uuid,batch uuid,records jsonb)
returns uuid[] language sql security definer set search_path = '' as $$
  select han_private.crm_import_leads(org,client,batch,records);
$$;

create or replace function public.import_finance_records(org uuid,client uuid,batch uuid,records jsonb)
returns uuid[] language sql security definer set search_path = '' as $$
  select han_private.import_finance_records(org,client,batch,records);
$$;
create or replace function public.record_financial_transaction(org uuid,client uuid,transaction_type text,occurred timestamptz,
  currency text,amount_value numeric,original uuid default null,lead uuid default null,campaign uuid default null,
  source text default 'manual',external_ref text default null,memo text default '')
returns uuid language sql security definer set search_path = '' as $$
  select han_private.record_financial_transaction(org,client,transaction_type,occurred,currency,amount_value,original,lead,campaign,source,external_ref,memo);
$$;
create or replace function public.record_marketing_cost(org uuid,client uuid,incurred date,currency text,amount_value numeric,
  source text default 'manual',campaign uuid default null,external_ref text default null,memo text default '')
returns uuid language sql security definer set search_path = '' as $$
  select han_private.record_marketing_cost(org,client,incurred,currency,amount_value,source,campaign,external_ref,memo);
$$;
create or replace function public.record_lead_touchpoint(org uuid,client uuid,lead uuid,campaign uuid default null,occurred timestamptz default now(),
  source text default 'manual',utm_source text default null,utm_medium text default null,utm_campaign text default null,
  utm_term text default null,utm_content text default null)
returns uuid language sql security definer set search_path = '' as $$
  select han_private.record_lead_touchpoint(org,client,lead,campaign,occurred,source,utm_source,utm_medium,utm_campaign,utm_term,utm_content);
$$;
create or replace function public.finance_import_preview(org uuid,client uuid,records jsonb)
returns table(row_number integer,existing_record uuid,existing_kind text)
language sql security definer set search_path = '' as $$
  select * from han_private.finance_import_preview(org,client,records);
$$;
create or replace function public.reconcile_finance_import(org uuid,client uuid,batch uuid,category text,currency text,
  source_total numeric,source_count integer,note text default '')
returns uuid language sql security definer set search_path = '' as $$
  select han_private.reconcile_finance_import(org,client,batch,category,currency,source_total,source_count,note);
$$;

create or replace function public.analytics_aggregate(org uuid,client uuid,period_from date,period_to date,
  dimension text default 'client',dimension_id uuid default null)
returns table(metric_code text,label text,unit text,currency_code text,paid_type text,total numeric,
  latest_at timestamptz,source_count bigint,source_labels text[])
language sql stable security invoker set search_path = '' as $$
  with selected as (
    select distinct on (o.metric_code,o.currency_code,o.paid_type,o.metric_period,o.campaign_id,o.content_id,o.account_id,o.publication_id)
      o.metric_code,o.currency_code,o.paid_type,o.metric_value,o.metric_period,o.observed_at,s.source_label,s.id snapshot_id,
      s.collected_at,o.campaign_id,o.content_id,o.account_id,o.publication_id
    from public.analytics_observations o join public.analytics_snapshots s
      on s.id=o.snapshot_id and s.organization_id=o.organization_id and s.client_id=o.client_id
    where o.organization_id=org and o.client_id=client and o.metric_period between period_from and period_to
      and period_from<=period_to
      and (dimension='client' and dimension_id is null
        or dimension='campaign' and o.campaign_id=dimension_id
        or dimension='content' and o.content_id=dimension_id
        or dimension='account' and o.account_id=dimension_id
        or dimension='publication' and o.publication_id=dimension_id)
    order by o.metric_code,o.currency_code,o.paid_type,o.metric_period,o.campaign_id,o.content_id,o.account_id,o.publication_id,s.collected_at desc,o.id desc
  )
  select d.code,d.label,d.unit,x.currency_code,x.paid_type,sum(x.metric_value),max(x.collected_at),
    count(distinct x.snapshot_id),array_agg(distinct x.source_label)
  from selected x join public.analytics_metric_dictionary d on d.code=x.metric_code and d.active
  group by d.code,d.label,d.unit,x.currency_code,x.paid_type
  order by d.code,x.currency_code,x.paid_type;
$$;
