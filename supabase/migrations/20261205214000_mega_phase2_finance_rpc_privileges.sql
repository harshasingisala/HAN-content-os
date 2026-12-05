-- Invoke the guarded private finance functions with their owner privileges.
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
