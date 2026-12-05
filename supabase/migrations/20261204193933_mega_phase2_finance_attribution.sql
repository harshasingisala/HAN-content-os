create table public.sales_transactions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  client_id uuid not null,
  record_type text not null check (record_type in ('sale','refund','adjustment')),
  occurred_at timestamptz not null,
  currency_code text not null check (currency_code in ('INR','USD','EUR','GBP','AED','CAD','AUD')),
  amount numeric(20,6) not null,
  original_transaction_id uuid,
  lead_id uuid,
  campaign_id uuid,
  source text not null check (length(btrim(source)) between 1 and 80),
  external_reference text check (external_reference is null or length(external_reference) <= 240),
  memo text not null default '' check (length(memo) <= 1000),
  recorded_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id,client_id,id),
  unique (organization_id,client_id,external_reference),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  foreign key (organization_id,client_id,original_transaction_id) references public.sales_transactions(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,lead_id) references public.leads(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,campaign_id) references public.campaigns(organization_id,client_id,id) on delete restrict,
  check ((record_type = 'sale' and amount > 0 and original_transaction_id is null)
    or (record_type = 'refund' and amount > 0 and original_transaction_id is not null)
    or (record_type = 'adjustment' and amount <> 0 and original_transaction_id is not null))
);
create index sales_tx_by_period on public.sales_transactions(organization_id,client_id,occurred_at desc,currency_code,id);
create index sales_tx_by_lead on public.sales_transactions(organization_id,client_id,lead_id,occurred_at) where lead_id is not null;
create index sales_tx_by_original on public.sales_transactions(organization_id,client_id,original_transaction_id,record_type) where original_transaction_id is not null;
create index sales_tx_by_recorder on public.sales_transactions(recorded_by);

create table public.marketing_costs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  client_id uuid not null,
  incurred_on date not null,
  currency_code text not null check (currency_code in ('INR','USD','EUR','GBP','AED','CAD','AUD')),
  amount numeric(20,6) not null check (amount > 0),
  source text not null check (length(btrim(source)) between 1 and 80),
  campaign_id uuid,
  external_reference text check (external_reference is null or length(external_reference) <= 240),
  memo text not null default '' check (length(memo) <= 1000),
  recorded_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id,client_id,id),
  unique (organization_id,client_id,external_reference),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  foreign key (organization_id,client_id,campaign_id) references public.campaigns(organization_id,client_id,id) on delete restrict
);
create index marketing_costs_by_period on public.marketing_costs(organization_id,client_id,incurred_on,currency_code);
create index marketing_costs_by_campaign on public.marketing_costs(organization_id,client_id,campaign_id) where campaign_id is not null;
create index marketing_costs_by_recorder on public.marketing_costs(recorded_by);

create table public.lead_touchpoints (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  lead_id uuid not null,
  campaign_id uuid,
  occurred_at timestamptz not null,
  source text not null check (length(btrim(source)) between 1 and 80),
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_term text,
  utm_content text,
  recorded_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  foreign key (organization_id,client_id,lead_id) references public.leads(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,campaign_id) references public.campaigns(organization_id,client_id,id) on delete restrict,
  check (utm_source is null or length(utm_source) <= 200),
  check (utm_medium is null or length(utm_medium) <= 200),
  check (utm_campaign is null or length(utm_campaign) <= 200),
  check (utm_term is null or length(utm_term) <= 200),
  check (utm_content is null or length(utm_content) <= 200)
);
create index lead_touchpoints_by_lead on public.lead_touchpoints(organization_id,client_id,lead_id,occurred_at,id);
create index lead_touchpoints_by_campaign on public.lead_touchpoints(organization_id,client_id,campaign_id,occurred_at) where campaign_id is not null;
create index lead_touchpoints_by_recorder on public.lead_touchpoints(recorded_by);
create index lead_stage_history_by_from_stage on public.lead_stage_history(organization_id,client_id,from_stage_id) where from_stage_id is not null;
create index lead_stage_history_by_to_stage on public.lead_stage_history(organization_id,client_id,to_stage_id);
create index lead_activities_by_actor on public.lead_activities(actor_id);
create index leads_by_assignee on public.leads(organization_id,assigned_to) where assigned_to is not null;
create index leads_by_duplicate_of on public.leads(organization_id,client_id,duplicate_of) where duplicate_of is not null;

create or replace function han_private.crm_create_lead(org uuid,client uuid,lead_name text,lead_email text,lead_phone text,lead_company text,
  lead_source text,lead_notes text,campaign uuid,assigned uuid,utm_source text,utm_medium text,utm_campaign text,utm_term text,utm_content text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare stage uuid;
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  perform 1 from public.clients c where c.id = client and c.organization_id = org for update;
  if assigned is not null and not exists (select 1 from public.admin_memberships m where m.organization_id = org
    and m.user_id = assigned and m.active and (m.role = 'owner' or exists (select 1 from public.admin_client_access a
      where a.organization_id = org and a.client_id = client and a.user_id = assigned))) then
    raise exception 'Lead assignee lacks workspace access' using errcode = '42501'; end if;
  insert into public.crm_pipeline_stages(organization_id,client_id,stage_key,label,position) values
    (org,client,'new','New',0),(org,client,'qualified','Qualified',1),(org,client,'converted','Converted',2),(org,client,'lost','Lost',3)
    on conflict (organization_id,client_id,stage_key) do nothing;
  select id into stage from public.crm_pipeline_stages where organization_id=org and client_id=client and stage_key='new';
  insert into public.leads(organization_id,client_id,stage_id,assigned_to,campaign_id,full_name,email,phone,company,source,notes,
    utm_source,utm_medium,utm_campaign,utm_term,utm_content)
  values(org,client,stage,assigned,campaign,pg_catalog.btrim(lead_name),nullif(pg_catalog.lower(pg_catalog.btrim(lead_email)),''),
    nullif(pg_catalog.btrim(lead_phone),''),nullif(pg_catalog.btrim(lead_company),''),pg_catalog.btrim(lead_source),coalesce(lead_notes,''),
    nullif(utm_source,''),nullif(utm_medium,''),nullif(utm_campaign,''),nullif(utm_term,''),nullif(utm_content,'')) returning id into result;
  insert into public.lead_stage_history(organization_id,client_id,lead_id,to_stage_id,actor_id,note)
    values(org,client,result,stage,auth.uid(),'Lead created');
  insert into public.lead_touchpoints(organization_id,client_id,lead_id,campaign_id,occurred_at,source,utm_source,utm_medium,
    utm_campaign,utm_term,utm_content,recorded_by)
    values(org,client,result,campaign,pg_catalog.clock_timestamp(),pg_catalog.btrim(lead_source),nullif(utm_source,''),nullif(utm_medium,''),
      nullif(utm_campaign,''),nullif(utm_term,''),nullif(utm_content,''),auth.uid());
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),result,'crm.lead_created');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,result,result,'crm.lead_created');
  return result;
end;
$$;

create table public.finance_import_batches (
  id uuid primary key,
  organization_id uuid not null,
  client_id uuid not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  request_fingerprint text not null check (request_fingerprint ~ '^[a-f0-9]{32}$'),
  record_ids uuid[] not null,
  imported_at timestamptz not null default now(),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  unique (organization_id,client_id,id)
);
create index finance_imports_by_creator on public.finance_import_batches(created_by);
create table public.finance_reconciliations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  batch_id uuid not null,
  category text not null check (category in ('client_sales','marketing_cost')),
  version integer not null check (version > 0),
  currency_code text not null check (currency_code in ('INR','USD','EUR','GBP','AED','CAD','AUD')),
  source_total numeric(20,6) not null,
  imported_total numeric(20,6) not null,
  source_count integer not null check (source_count >= 0),
  imported_count integer not null check (imported_count >= 0),
  discrepancy numeric(20,6) generated always as (source_total-imported_total) stored,
  matched boolean generated always as (source_total=imported_total and source_count=imported_count) stored,
  note text not null default '' check (length(note) <= 1000),
  reconciled_by uuid not null references auth.users(id) on delete restrict,
  reconciled_at timestamptz not null default now(),
  foreign key (organization_id,client_id,batch_id) references public.finance_import_batches(organization_id,client_id,id) on delete restrict,
  unique (organization_id,client_id,id),
  unique (batch_id,category,currency_code,version)
);
create index finance_reconciliations_by_batch on public.finance_reconciliations(organization_id,client_id,batch_id,category,currency_code,version);

create table public.attribution_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  run_number bigint not null,
  model text not null check (model in ('first_touch','last_touch','linear','position_based','campaign_specific')),
  focus_campaign_id uuid,
  period_start date not null,
  period_end date not null,
  calculation_version integer not null check (calculation_version > 0),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (organization_id,client_id,id),
  unique (organization_id,client_id,run_number),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  foreign key (organization_id,client_id,focus_campaign_id) references public.campaigns(organization_id,client_id,id) on delete restrict,
  check (period_start <= period_end),
  check ((model = 'campaign_specific' and focus_campaign_id is not null) or (model <> 'campaign_specific' and focus_campaign_id is null))
);
create table public.attribution_allocations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  attribution_run_id uuid not null,
  transaction_id uuid not null,
  campaign_id uuid,
  currency_code text not null check (currency_code in ('INR','USD','EUR','GBP','AED','CAD','AUD')),
  eligible_revenue numeric(20,6) not null check (eligible_revenue >= 0),
  allocated_revenue numeric(20,6) not null check (allocated_revenue >= 0 and allocated_revenue <= eligible_revenue),
  touchpoint_count integer not null check (touchpoint_count >= 0),
  unattributed boolean not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id,client_id,attribution_run_id) references public.attribution_runs(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,transaction_id) references public.sales_transactions(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,campaign_id) references public.campaigns(organization_id,client_id,id) on delete restrict,
  unique (attribution_run_id,transaction_id,campaign_id)
);
create index attribution_by_campaign on public.attribution_allocations(organization_id,client_id,attribution_run_id,campaign_id,currency_code);
create index attribution_by_transaction on public.attribution_allocations(organization_id,client_id,transaction_id);
create index attribution_runs_by_campaign on public.attribution_runs(organization_id,client_id,focus_campaign_id) where focus_campaign_id is not null;
create index attribution_runs_by_creator on public.attribution_runs(created_by);

alter table public.sales_transactions enable row level security;
alter table public.marketing_costs enable row level security;
alter table public.lead_touchpoints enable row level security;
alter table public.finance_import_batches enable row level security;
alter table public.finance_reconciliations enable row level security;
alter table public.attribution_runs enable row level security;
alter table public.attribution_allocations enable row level security;
revoke all on public.sales_transactions,public.marketing_costs,public.lead_touchpoints,public.finance_import_batches,
  public.finance_reconciliations,public.attribution_runs,public.attribution_allocations from public,anon,authenticated;
grant select on public.sales_transactions,public.marketing_costs,public.lead_touchpoints,public.finance_import_batches,
  public.finance_reconciliations,public.attribution_runs,public.attribution_allocations to authenticated;
create policy sales_tx_read on public.sales_transactions for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy marketing_costs_read on public.marketing_costs for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy lead_touchpoints_read on public.lead_touchpoints for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy finance_batches_read on public.finance_import_batches for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy finance_reconciliations_read on public.finance_reconciliations for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy attribution_runs_read on public.attribution_runs for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy attribution_allocations_read on public.attribution_allocations for select to authenticated using (han_private.can_access(organization_id,client_id));

create function han_private.record_financial_transaction(org uuid,client uuid,transaction_type text,occurred timestamptz,
  currency text,amount_value numeric,original uuid,lead uuid,campaign uuid,source text,external_ref text,memo text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare result uuid;
declare parent public.sales_transactions;
declare family_balance numeric(20,6);
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  if currency is null or currency not in ('INR','USD','EUR','GBP','AED','CAD','AUD') or transaction_type not in ('sale','refund','adjustment')
    or amount_value <> pg_catalog.trunc(amount_value,6) or pg_catalog.abs(amount_value) > 99999999999999.999999
    or amount_value is null or occurred is null or length(btrim(source)) not between 1 and 80 or length(coalesce(memo,'')) > 1000
    or (transaction_type = 'sale' and (amount_value <= 0 or original is not null))
    or (transaction_type = 'refund' and (amount_value <= 0 or original is null))
    or (transaction_type = 'adjustment' and (amount_value = 0 or original is null)) then
    raise exception 'Invalid transaction amount, type or currency' using errcode = '22023'; end if;
  if transaction_type <> 'sale' then
    select * into parent from public.sales_transactions t where t.id = original and t.organization_id = org and t.client_id = client
      and t.record_type = 'sale' for update;
    if not found or parent.currency_code <> currency or occurred < parent.occurred_at then
      raise exception 'Original sale is unavailable, has a different currency or occurred after this adjustment' using errcode = '22023'; end if;
    select parent.amount - coalesce(sum(case when t.record_type = 'refund' then t.amount when t.record_type = 'adjustment' then -t.amount else 0 end),0)
      into family_balance from public.sales_transactions t where t.original_transaction_id = original and t.organization_id = org and t.client_id = client;
    if family_balance - (case when transaction_type = 'refund' then amount_value else -amount_value end) < 0 then
      raise exception 'Refund or adjustment would exceed eligible sale revenue' using errcode = '22023'; end if;
  end if;
  if external_ref is not null and exists (select 1 from public.sales_transactions t where t.organization_id = org
    and t.client_id = client and t.external_reference = external_ref) then
    raise exception 'Transaction reference already exists' using errcode = '23505'; end if;
  insert into public.sales_transactions(organization_id,client_id,record_type,occurred_at,currency_code,amount,original_transaction_id,
    lead_id,campaign_id,source,external_reference,memo,recorded_by)
  values(org,client,transaction_type,occurred,currency,amount_value,original,
    case when transaction_type = 'sale' then lead else parent.lead_id end,
    case when transaction_type = 'sale' then campaign else parent.campaign_id end,
    pg_catalog.btrim(source),external_ref,coalesce(nullif(memo,''),''),auth.uid()) returning id into result;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),result,'finance.transaction_recorded');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,result,result,'finance.transaction_recorded');
  return result;
end;
$$;
create function public.record_financial_transaction(org uuid,client uuid,transaction_type text,occurred timestamptz,
  currency text,amount_value numeric,original uuid default null,lead uuid default null,campaign uuid default null,
  source text default 'manual',external_ref text default null,memo text default '')
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.record_financial_transaction(org,client,transaction_type,occurred,currency,amount_value,original,lead,campaign,source,external_ref,memo);
$$;

create function han_private.record_marketing_cost(org uuid,client uuid,incurred date,currency text,amount_value numeric,
  source text,campaign uuid,external_ref text,memo text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  if currency is null or currency not in ('INR','USD','EUR','GBP','AED','CAD','AUD') or amount_value <> pg_catalog.trunc(amount_value,6)
    or amount_value is null or amount_value > 99999999999999.999999 or amount_value <= 0 or incurred is null
    or length(btrim(source)) not between 1 and 80 or length(coalesce(memo,'')) > 1000 then
    raise exception 'Invalid marketing cost' using errcode = '22023'; end if;
  insert into public.marketing_costs(organization_id,client_id,incurred_on,currency_code,amount,source,campaign_id,external_reference,memo,recorded_by)
    values(org,client,incurred,currency,amount_value,btrim(source),campaign,external_ref,coalesce(nullif(memo,''),''),auth.uid()) returning id into result;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),result,'finance.cost_recorded');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,result,result,'finance.cost_recorded');
  return result;
end;
$$;
create function public.record_marketing_cost(org uuid,client uuid,incurred date,currency text,amount_value numeric,
  source text default 'manual',campaign uuid default null,external_ref text default null,memo text default '')
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.record_marketing_cost(org,client,incurred,currency,amount_value,source,campaign,external_ref,memo);
$$;

create function han_private.record_lead_touchpoint(org uuid,client uuid,lead uuid,campaign uuid,occurred timestamptz,source text,
  utm_source text,utm_medium text,utm_campaign text,utm_term text,utm_content text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  if length(btrim(source)) not between 1 and 80 then raise exception 'Touchpoint source is required' using errcode = '22023'; end if;
  insert into public.lead_touchpoints(organization_id,client_id,lead_id,campaign_id,occurred_at,source,utm_source,utm_medium,
    utm_campaign,utm_term,utm_content,recorded_by)
  values(org,client,lead,campaign,occurred,btrim(source),utm_source,utm_medium,utm_campaign,utm_term,utm_content,auth.uid()) returning id into result;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),result,'finance.touchpoint_recorded');
  return result;
end;
$$;
create function public.record_lead_touchpoint(org uuid,client uuid,lead uuid,campaign uuid default null,occurred timestamptz default now(),
  source text default 'manual',utm_source text default null,utm_medium text default null,utm_campaign text default null,
  utm_term text default null,utm_content text default null)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.record_lead_touchpoint(org,client,lead,campaign,occurred,source,utm_source,utm_medium,utm_campaign,utm_term,utm_content);
$$;

create function han_private.import_finance_records(org uuid,client uuid,batch uuid,records jsonb)
returns uuid[] language plpgsql security definer set search_path = '' as $$
declare existing public.finance_import_batches;
declare fingerprint text;
declare entry record;
declare item jsonb;
declare item_type text;
declare result_id uuid;
declare ids uuid[] := array[]::uuid[];
declare row_number integer := 0;
declare external_ref text;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  if pg_catalog.jsonb_typeof(records) <> 'array' or pg_catalog.jsonb_array_length(records) < 1
    or pg_catalog.jsonb_array_length(records) > 500 or pg_catalog.octet_length(records::text) > 2097152 then
    raise exception 'Import must contain between one and 500 records under 2 MiB' using errcode = '22023'; end if;
  fingerprint := pg_catalog.md5(records::text);
  select * into existing from public.finance_import_batches b where b.organization_id=org and b.client_id=client and b.id=batch for update;
  if existing.id is not null then
    if existing.created_by <> auth.uid() or existing.request_fingerprint <> fingerprint then
      raise exception 'Financial import idempotency key conflict' using errcode = '23505'; end if;
    return existing.record_ids;
  end if;
  for entry in select value,ordinality from pg_catalog.jsonb_array_elements(records) with ordinality as items(value,ordinality) loop
    item := entry.value; row_number := entry.ordinality::integer; item_type := item->>'type';
    external_ref := coalesce(nullif(item->>'external_reference',''),batch::text || ':' || row_number::text);
    if item_type = 'cost' then
      result_id := han_private.record_marketing_cost(org,client,(item->>'incurred_on')::date,item->>'currency',
        (item->>'amount')::numeric,coalesce(nullif(item->>'source',''),'csv_import'),nullif(item->>'campaign_id','')::uuid,
        external_ref,coalesce(item->>'memo',''));
    elsif item_type in ('sale','refund','adjustment') then
      result_id := han_private.record_financial_transaction(org,client,item_type,(item->>'occurred_at')::timestamptz,
        item->>'currency',(item->>'amount')::numeric,nullif(item->>'original_transaction_id','')::uuid,
        nullif(item->>'lead_id','')::uuid,nullif(item->>'campaign_id','')::uuid,
        coalesce(nullif(item->>'source',''),'csv_import'),external_ref,coalesce(item->>'memo',''));
    else raise exception 'Unknown financial record type on row %',row_number using errcode = '22023'; end if;
    ids := pg_catalog.array_append(ids,result_id);
  end loop;
  insert into public.finance_import_batches(id,organization_id,client_id,created_by,request_fingerprint,record_ids)
    values(batch,org,client,auth.uid(),fingerprint,ids);
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),batch,'finance.imported');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values(org,client,batch,batch,'finance.imported',pg_catalog.jsonb_build_object('count',pg_catalog.cardinality(ids)));
  return ids;
end;
$$;
create function public.import_finance_records(org uuid,client uuid,batch uuid,records jsonb)
returns uuid[] language sql security invoker set search_path = '' as $$
  select han_private.import_finance_records(org,client,batch,records);
$$;

create function han_private.finance_import_preview(org uuid,client uuid,records jsonb)
returns table(row_number integer,existing_record uuid,existing_kind text)
language plpgsql security definer set search_path = '' as $$
declare row_record record;
declare external_ref text;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  if pg_catalog.jsonb_typeof(records) <> 'array' or pg_catalog.jsonb_array_length(records)>500
    or pg_catalog.octet_length(records::text)>2097152 then raise exception 'Import preview exceeds its limits' using errcode = '22023'; end if;
  for row_record in select item,ordinality from pg_catalog.jsonb_array_elements(records) with ordinality as items(item,ordinality) loop
    external_ref := nullif(row_record.value->>'external_reference','');
    if external_ref is not null then
      return query select row_record.ordinality::integer,t.id,'transaction'::text from public.sales_transactions t
        where t.organization_id=org and t.client_id=client and t.external_reference=external_ref;
      return query select row_record.ordinality::integer,c.id,'marketing_cost'::text from public.marketing_costs c
        where c.organization_id=org and c.client_id=client and c.external_reference=external_ref;
    end if;
  end loop;
end;
$$;
create function public.finance_import_preview(org uuid,client uuid,records jsonb)
returns table(row_number integer,existing_record uuid,existing_kind text)
language sql security invoker set search_path = '' as $$
  select * from han_private.finance_import_preview(org,client,records);
$$;

create function han_private.reconcile_finance_import(org uuid,client uuid,batch uuid,category text,currency text,
  source_total numeric,source_count integer,note text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
declare import public.finance_import_batches;
declare imported_total numeric(20,6);
declare imported_count integer;
declare version_no integer;
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  select * into import from public.finance_import_batches b where b.id=batch and b.organization_id=org and b.client_id=client for update;
  if not found then raise exception 'Import batch is unavailable' using errcode = '42501'; end if;
  if category not in ('client_sales','marketing_cost') or currency not in ('INR','USD','EUR','GBP','AED','CAD','AUD')
    or source_total is null or source_total<>pg_catalog.trunc(source_total,6) or pg_catalog.abs(source_total)>99999999999999.999999
    or source_count is null or source_count<0 or length(coalesce(note,''))>1000 then
    raise exception 'Invalid source reconciliation totals' using errcode = '22023'; end if;
  if category='client_sales' then
    select coalesce(sum(case when t.record_type='sale' then t.amount when t.record_type='refund' then -t.amount else t.amount end),0),count(*)
      into imported_total,imported_count from public.sales_transactions t where t.organization_id=org and t.client_id=client
        and t.id=any(import.record_ids) and t.currency_code=currency;
  else
    select coalesce(sum(c.amount),0),count(*) into imported_total,imported_count from public.marketing_costs c
      where c.organization_id=org and c.client_id=client and c.id=any(import.record_ids) and c.currency_code=currency;
  end if;
  select coalesce(max(r.version),0)+1 into version_no from public.finance_reconciliations r
    where r.organization_id=org and r.client_id=client and r.batch_id=batch and r.category=category and r.currency_code=currency;
  insert into public.finance_reconciliations(organization_id,client_id,batch_id,category,version,currency_code,source_total,
    imported_total,source_count,imported_count,note,reconciled_by)
  values(org,client,batch,category,version_no,currency,source_total,imported_total,source_count,imported_count,coalesce(note,''),auth.uid())
    returning id into result;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),result,'finance.import_reconciled');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values(org,client,result,batch,'finance.import_reconciled',pg_catalog.jsonb_build_object('matched',source_total=imported_total and source_count=imported_count));
  return result;
end;
$$;
create function public.reconcile_finance_import(org uuid,client uuid,batch uuid,category text,currency text,
  source_total numeric,source_count integer,note text default '')
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.reconcile_finance_import(org,client,batch,category,currency,source_total,source_count,note);
$$;
create function public.finance_reconciliation_history(org uuid,client uuid,batch uuid)
returns table(id uuid,category text,version integer,currency_code text,source_total text,imported_total text,discrepancy text,
  source_count integer,imported_count integer,matched boolean,note text,reconciled_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select r.id,r.category,r.version,r.currency_code,r.source_total::text,r.imported_total::text,r.discrepancy::text,
    r.source_count,r.imported_count,r.matched,r.note,r.reconciled_at from public.finance_reconciliations r
  where r.organization_id=org and r.client_id=client and r.batch_id=batch
  order by r.currency_code,r.category,r.version desc;
$$;

create function han_private.run_revenue_attribution(org uuid,client uuid,run uuid,model text,period_from date,period_to date,focus_campaign uuid)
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
    values(run,org,client,run_number,model,focus_campaign,period_from,period_to,1,auth.uid());
  with eligible as (
    select s.id,s.currency_code,s.lead_id,s.occurred_at,s.amount - coalesce((select sum(case when x.record_type='refund' then x.amount
      when x.record_type='adjustment' then -x.amount else 0 end) from public.sales_transactions x
      where x.original_transaction_id=s.id and x.organization_id=org and x.client_id=client),0) as revenue
    from public.sales_transactions s where s.organization_id=org and s.client_id=client and s.record_type='sale'
      and (s.occurred_at at time zone client_timezone)::date between period_from and period_to
  ), touch_rows as (
    select e.id transaction_id,t.id touch_id,t.campaign_id,
      row_number() over (partition by e.id order by t.occurred_at,t.id) as first_order,
      row_number() over (partition by e.id order by t.occurred_at desc,t.id desc) as last_order,
      count(*) over (partition by e.id) as touch_count
    from eligible e join public.lead_touchpoints t on t.organization_id=org and t.client_id=client and t.lead_id=e.lead_id
      and t.occurred_at <= e.occurred_at
      and (model <> 'campaign_specific' or t.campaign_id=focus_campaign)
    where e.revenue > 0
  ), weighted as (
    select transaction_id,campaign_id,touch_count,
      case model when 'first_touch' then case when first_order=1 then 1::numeric else 0::numeric end
        when 'last_touch' then case when last_order=1 then 1::numeric else 0::numeric end
        when 'campaign_specific' then 1::numeric/touch_count
        when 'linear' then 1::numeric/touch_count
        else case when touch_count=1 then 1::numeric when touch_count=2 then case when first_order=1 then .4 else .6 end
          when first_order=1 or last_order=1 then .4 else .2/(touch_count-2) end end as weight
    from touch_rows
  ), campaign_weights as (
    select transaction_id,campaign_id,max(touch_count)::integer as touch_count,sum(weight) as weight
    from weighted where weight>0 group by transaction_id,campaign_id
  ), allocations as (
    select e.id transaction_id,e.currency_code,e.revenue eligible_revenue,cw.campaign_id,cw.touch_count,false as unattributed,cw.weight
      from eligible e join campaign_weights cw on cw.transaction_id=e.id where e.revenue>0
    union all
    select e.id,e.currency_code,e.revenue,null::uuid,0,true,1::numeric from eligible e where e.revenue>0
      and not exists (select 1 from campaign_weights cw where cw.transaction_id=e.id)
  ), floored as (
    select a.*,floor(a.eligible_revenue*a.weight*1000000) as floor_units,
      row_number() over(partition by a.transaction_id
        order by (a.eligible_revenue*a.weight*1000000-floor(a.eligible_revenue*a.weight*1000000)) desc,
          a.campaign_id nulls first) as remainder_order
    from allocations a
  ), balanced as (
    select f.*,f.eligible_revenue*1000000-sum(f.floor_units) over(partition by f.transaction_id) as remainder_units
    from floored f
  )
  insert into public.attribution_allocations(organization_id,client_id,attribution_run_id,transaction_id,campaign_id,currency_code,
    eligible_revenue,allocated_revenue,touchpoint_count,unattributed)
  select org,client,run,b.transaction_id,b.campaign_id,b.currency_code,b.eligible_revenue,
    ((b.floor_units+case when b.remainder_order<=b.remainder_units then 1 else 0 end)/1000000)::numeric(20,6),
    b.touch_count,b.unattributed from balanced b;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),run,'finance.attribution_calculated');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values(org,client,run,run,'finance.attribution_calculated',pg_catalog.jsonb_build_object('model',model,'version',run_number));
  return run_number;
end;
$$;
create function public.run_revenue_attribution(org uuid,client uuid,run uuid,model text,period_from date,period_to date,focus_campaign uuid default null)
returns bigint language sql security invoker set search_path = '' as $$
  select han_private.run_revenue_attribution(org,client,run,model,period_from,period_to,focus_campaign);
$$;

create function public.finance_period_summary(org uuid,client uuid,period_from date,period_to date)
returns table(currency_code text,gross_sales text,refunds text,adjustments text,net_sales text,marketing_cost text,
  attributed_revenue text,unattributed_revenue text,attribution_run_id uuid,attribution_model text)
language sql stable security invoker set search_path = '' as $$
  with scoped as (select c.timezone from public.clients c where c.id=client and c.organization_id=org),
  transactions as (select t.* from public.sales_transactions t,scoped s where t.organization_id=org and t.client_id=client
    and (t.occurred_at at time zone s.timezone)::date between period_from and period_to),
  latest_run as (select (select r.id from public.attribution_runs r where r.organization_id=org and r.client_id=client
    and r.period_start=period_from and r.period_end=period_to order by r.run_number desc limit 1) id,
    (select r.model from public.attribution_runs r where r.organization_id=org and r.client_id=client
    and r.period_start=period_from and r.period_end=period_to order by r.run_number desc limit 1) model),
  allocation as (select a.currency_code,sum(a.allocated_revenue) filter(where not a.unattributed) attributed,
    sum(a.allocated_revenue) filter(where a.unattributed) unattributed from public.attribution_allocations a,latest_run r
    where a.organization_id=org and a.client_id=client and r.id is not null and a.attribution_run_id=r.id group by a.currency_code),
  money as (select x.currency_code,sum(x.amount) filter(where x.record_type='sale') gross_sales,
    sum(x.amount) filter(where x.record_type='refund') refunds,
    sum(x.amount) filter(where x.record_type='adjustment') adjustments,
    sum(case when x.record_type='sale' then x.amount when x.record_type='refund' then -x.amount else x.amount end) net_sales
    from transactions x group by x.currency_code),
  costs as (select c.currency_code,sum(c.amount) marketing_cost from public.marketing_costs c
    where c.organization_id=org and c.client_id=client and c.incurred_on between period_from and period_to group by c.currency_code),
  currency_set as (select currency_code from money union select currency_code from costs union select currency_code from allocation)
  select x.currency_code,coalesce(m.gross_sales,0)::text,coalesce(m.refunds,0)::text,
    coalesce(m.adjustments,0)::text,coalesce(m.net_sales,0)::text,coalesce(c.marketing_cost,0)::text,
    case when r.id is null then null else coalesce(a.attributed,0)::text end,
    case when r.id is null then null else coalesce(a.unattributed,0)::text end,r.id,r.model
  from latest_run r cross join currency_set x left join money m on m.currency_code=x.currency_code
    left join costs c on c.currency_code=x.currency_code left join allocation a on a.currency_code=x.currency_code
  order by x.currency_code;
$$;

create function public.finance_ledger_entries(org uuid,client uuid,period_from date,period_to date)
returns table(entry_id uuid,entry_type text,occurred_at timestamptz,currency_code text,amount text,source text,
  external_reference text,original_transaction_id uuid,lead_id uuid,campaign_id uuid,memo text)
language sql stable security invoker set search_path = '' as $$
  with scoped as (select c.timezone from public.clients c where c.id=client and c.organization_id=org),
  tx as (select t.id,t.record_type as kind,t.occurred_at,t.currency_code,t.amount,t.source,t.external_reference,
    t.original_transaction_id,t.lead_id,t.campaign_id,t.memo
    from public.sales_transactions t,scoped s where t.organization_id=org and t.client_id=client
      and (t.occurred_at at time zone s.timezone)::date between period_from and period_to),
  costs as (select c.id,'marketing_cost'::text as kind,c.incurred_on::timestamp at time zone s.timezone as occurred_at,c.currency_code,c.amount,
    c.source,c.external_reference,null::uuid as original_transaction_id,null::uuid as lead_id,c.campaign_id,c.memo from public.marketing_costs c,scoped s
    where c.organization_id=org and c.client_id=client and c.incurred_on between period_from and period_to)
  select * from (select id,kind,occurred_at,currency_code,amount::text,source,external_reference,original_transaction_id,lead_id,campaign_id,memo from tx
    union all select id,kind,occurred_at,currency_code,amount::text,source,external_reference,null, null,campaign_id,memo from costs) as ledger_rows
  order by 3 desc,1;
$$;

create function public.finance_attribution_totals(org uuid,client uuid,requested_run uuid)
returns table(campaign_id uuid,currency_code text,unattributed boolean,allocated_revenue text,transaction_count bigint)
language sql stable security invoker set search_path = '' as $$
  select a.campaign_id,a.currency_code,a.unattributed,sum(a.allocated_revenue)::text,count(distinct a.transaction_id)
  from public.attribution_allocations a join public.attribution_runs r on r.id=a.attribution_run_id
    and r.organization_id=a.organization_id and r.client_id=a.client_id
  where a.organization_id=org and a.client_id=client and r.id=requested_run
  group by a.campaign_id,a.currency_code,a.unattributed order by a.currency_code,a.unattributed,a.campaign_id;
$$;

revoke all on function han_private.record_financial_transaction(uuid,uuid,text,timestamptz,text,numeric,uuid,uuid,uuid,text,text,text),
  public.record_financial_transaction(uuid,uuid,text,timestamptz,text,numeric,uuid,uuid,uuid,text,text,text),
  han_private.record_marketing_cost(uuid,uuid,date,text,numeric,text,uuid,text,text),
  public.record_marketing_cost(uuid,uuid,date,text,numeric,text,uuid,text,text),
  han_private.record_lead_touchpoint(uuid,uuid,uuid,uuid,timestamptz,text,text,text,text,text,text),
  public.record_lead_touchpoint(uuid,uuid,uuid,uuid,timestamptz,text,text,text,text,text,text),
  han_private.run_revenue_attribution(uuid,uuid,uuid,text,date,date,uuid),public.run_revenue_attribution(uuid,uuid,uuid,text,date,date,uuid),
  han_private.import_finance_records(uuid,uuid,uuid,jsonb),public.import_finance_records(uuid,uuid,uuid,jsonb),
  han_private.finance_import_preview(uuid,uuid,jsonb),public.finance_import_preview(uuid,uuid,jsonb),
  han_private.reconcile_finance_import(uuid,uuid,uuid,text,text,numeric,integer,text),
  public.reconcile_finance_import(uuid,uuid,uuid,text,text,numeric,integer,text),
  public.finance_reconciliation_history(uuid,uuid,uuid),
  public.finance_period_summary(uuid,uuid,date,date),public.finance_ledger_entries(uuid,uuid,date,date),
  public.finance_attribution_totals(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.record_financial_transaction(uuid,uuid,text,timestamptz,text,numeric,uuid,uuid,uuid,text,text,text),
  public.record_marketing_cost(uuid,uuid,date,text,numeric,text,uuid,text,text),
  public.record_lead_touchpoint(uuid,uuid,uuid,uuid,timestamptz,text,text,text,text,text,text),
  public.import_finance_records(uuid,uuid,uuid,jsonb),public.run_revenue_attribution(uuid,uuid,uuid,text,date,date,uuid),
  public.finance_import_preview(uuid,uuid,jsonb),public.reconcile_finance_import(uuid,uuid,uuid,text,text,numeric,integer,text),
  public.finance_reconciliation_history(uuid,uuid,uuid),
  public.finance_period_summary(uuid,uuid,date,date),public.finance_ledger_entries(uuid,uuid,date,date),
  public.finance_attribution_totals(uuid,uuid,uuid) to authenticated;
