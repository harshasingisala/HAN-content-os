create or replace function han_private.create_campaign_tracking_link(org uuid,client uuid,link_id uuid,slug_value text,campaign uuid,
  link_label text,selected_channel text,target_url text)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if slug_value !~ '^[A-Za-z0-9_-]{18,32}$' or length(btrim(link_label)) not between 1 and 100
    or selected_channel not in ('qr','whatsapp','social','email','other') or length(target_url) not between 12 and 2048
    or target_url !~ '^https://' or target_url ~ '^https://[^/]*@' or target_url ~ '#' or not exists(
      select 1 from public.campaigns c where c.id=campaign and c.organization_id=org and c.client_id=client)
    then raise exception 'Tracking link configuration is invalid' using errcode='22023'; end if;
  insert into public.campaign_tracking_links(id,organization_id,client_id,campaign_id,slug,label,channel,destination_url,created_by)
    values(link_id,org,client,campaign,slug_value,btrim(link_label),selected_channel,target_url,auth.uid());
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),link_id,'crm.campaign_link_created');
  return link_id;
end;
$$;

create or replace function han_private.record_financial_transaction(org uuid,client uuid,transaction_type text,occurred timestamptz,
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

create or replace function han_private.record_marketing_cost(org uuid,client uuid,incurred date,currency text,amount_value numeric,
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

create or replace function public.run_revenue_attribution(org uuid,client uuid,run uuid,model text,period_from date,period_to date,focus_campaign uuid default null)
returns bigint language sql security definer set search_path = '' as $$
  select han_private.run_revenue_attribution(org,client,run,model,period_from,period_to,focus_campaign);
$$;
