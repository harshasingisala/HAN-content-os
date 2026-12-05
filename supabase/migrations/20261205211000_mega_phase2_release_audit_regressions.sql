-- Verified by applying the complete chain to the isolated release-audit stack.
-- Fix function bodies that PostgreSQL accepts at creation time but cannot execute.

create or replace function han_private.crm_add_stage(org uuid,client uuid,stage_label text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare stage_key text;
declare stage_position integer;
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  perform 1 from public.clients c where c.id = client and c.organization_id = org for update;
  if length(pg_catalog.btrim(stage_label)) not between 1 and 60 then raise exception 'Pipeline stage label is invalid' using errcode = '22023'; end if;
  insert into public.crm_pipeline_stages(organization_id,client_id,stage_key,label,position) values
    (org,client,'new','New',0),(org,client,'qualified','Qualified',1),(org,client,'converted','Converted',2),(org,client,'lost','Lost',3)
    on conflict do nothing;
  if (select count(*) from public.crm_pipeline_stages s where s.organization_id = org and s.client_id = client) >= 20 then
    raise exception 'A workspace can have at most twenty pipeline stages' using errcode = '22023'; end if;
  stage_key := pg_catalog.left(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(stage_label)),'[^a-z0-9]+','_','g'),39);
  if stage_key !~ '^[a-z]' then stage_key := 'stage_' || pg_catalog.left(stage_key,33); end if;
  select coalesce(max(s.position),-1) + 1 into stage_position from public.crm_pipeline_stages s
    where s.organization_id = org and s.client_id = client;
  if stage_position > 99 then raise exception 'No pipeline position is available' using errcode = '22023'; end if;
  insert into public.crm_pipeline_stages(organization_id,client_id,stage_key,label,position)
    values(org,client,stage_key,pg_catalog.btrim(stage_label),stage_position) returning id into result;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),result,'crm.pipeline_stage_created');
  return result;
end;
$$;

create or replace function han_private.finance_import_preview(org uuid,client uuid,records jsonb)
returns table(row_number integer,existing_record uuid,existing_kind text)
language plpgsql security definer set search_path = '' as $$
declare row_record record;
declare external_ref text;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  if pg_catalog.jsonb_typeof(records) <> 'array' or pg_catalog.jsonb_array_length(records)>500
    or pg_catalog.octet_length(records::text)>2097152 then raise exception 'Import preview exceeds its limits' using errcode = '22023'; end if;
  for row_record in select item,ordinality from pg_catalog.jsonb_array_elements(records) with ordinality as items(item,ordinality) loop
    external_ref := nullif(row_record.item->>'external_reference','');
    if external_ref is not null then
      return query select row_record.ordinality::integer,t.id,'transaction'::text from public.sales_transactions t
        where t.organization_id=org and t.client_id=client and t.external_reference=external_ref;
      return query select row_record.ordinality::integer,c.id,'marketing_cost'::text from public.marketing_costs c
        where c.organization_id=org and c.client_id=client and c.external_reference=external_ref;
    end if;
  end loop;
end;
$$;

create or replace function han_private.reconcile_finance_import(org uuid,client uuid,batch uuid,category text,currency text,
  source_total numeric,source_count integer,note text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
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

drop policy social_accounts_insert on public.social_accounts;
create policy social_accounts_insert on public.social_accounts for insert to authenticated
  with check (connection_id is null and external_id is null and created_by = (select auth.uid())
    and han_private.can_access(organization_id,client_id));

revoke all on function han_private.crm_add_stage(uuid,uuid,text),han_private.finance_import_preview(uuid,uuid,jsonb),
  han_private.reconcile_finance_import(uuid,uuid,uuid,text,text,numeric,integer,text) from public,anon,authenticated,service_role;

create or replace function public.ingest_signed_crm_lead(p_key_id uuid,p_sent_at bigint,p_request_id uuid,p_signature text,p_raw_body text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare intake public.crm_intake_keys;
declare signing_key bytea;
declare expected bytea;
declare supplied bytea;
declare mismatch integer := 0;
declare body jsonb;
declare lead_id uuid;
declare initial_stage uuid;
declare duplicate_id uuid;
declare occurred timestamptz := pg_catalog.clock_timestamp();
declare bucket timestamptz;
declare limited integer;
declare campaign uuid;
declare request_time timestamptz;
begin
  if p_key_id is null or p_request_id is null or p_sent_at is null or abs(extract(epoch from occurred)*1000-p_sent_at)>300000
    or p_raw_body is null or length(p_raw_body)>12000
    or p_signature !~ '^[a-f0-9]{64}$' then raise exception 'Signed intake request is invalid or expired' using errcode='22023'; end if;
  select k.* into intake from public.crm_intake_keys k join han_jobs.crm_intake_secrets s
    on s.key_id=k.id where k.id=p_key_id and k.revoked_at is null for update of k;
  if not found then raise exception 'Signed intake credentials are invalid' using errcode='42501'; end if;
  select s.secret_hash into signing_key from han_jobs.crm_intake_secrets s where s.key_id=intake.id;
  if not found then raise exception 'Signed intake credentials are invalid' using errcode='42501'; end if;
  expected:=extensions.hmac(pg_catalog.convert_to(p_sent_at::text||'.'||p_request_id::text||'.'||p_raw_body,'UTF8'),signing_key,'sha256');
  supplied:=pg_catalog.decode(p_signature,'hex');
  if octet_length(expected)<>octet_length(supplied) then raise exception 'Signed intake signature is invalid' using errcode='42501'; end if;
  for i in 0..31 loop mismatch:=mismatch | (pg_catalog.get_byte(expected,i) # pg_catalog.get_byte(supplied,i)); end loop;
  if mismatch<>0 then raise exception 'Signed intake signature is invalid' using errcode='42501'; end if;
  delete from han_jobs.crm_intake_requests r where r.key_id=p_key_id and r.accepted_at<occurred-interval '10 minutes';
  select r.lead_id into lead_id from han_jobs.crm_intake_requests r where r.key_id=p_key_id and r.request_id=p_request_id;
  if found then return lead_id; end if;
  begin body:=p_raw_body::jsonb; exception when others then raise exception 'Signed intake body is invalid JSON' using errcode='22023'; end;
  if pg_catalog.jsonb_typeof(body)<>'object' or body ?| array['organization_id','client_id','stage_id','assigned_to','notes','id','duplicate_of']
    then raise exception 'Signed intake body fields are invalid' using errcode='22023'; end if;
  bucket:=pg_catalog.date_trunc('minute',occurred);
  insert into han_jobs.crm_intake_rate_limits(key_id,minute_bucket,request_count) values(p_key_id,bucket,1)
    on conflict(key_id) do update set minute_bucket=excluded.minute_bucket,
      request_count=case when han_jobs.crm_intake_rate_limits.minute_bucket=excluded.minute_bucket
        then han_jobs.crm_intake_rate_limits.request_count+1 else 1 end
      where han_jobs.crm_intake_rate_limits.minute_bucket<>excluded.minute_bucket
        or han_jobs.crm_intake_rate_limits.request_count<30 returning request_count into limited;
  if limited is null then raise exception 'Signed intake rate limit exceeded' using errcode='P0001'; end if;
  campaign:=intake.campaign_id;
  if campaign is null and nullif(body->>'campaign_id','') is not null then
    begin campaign:=(body->>'campaign_id')::uuid; exception when others then raise exception 'Campaign is invalid' using errcode='22023'; end;
  end if;
  if campaign is not null and not exists(select 1 from public.campaigns c where c.id=campaign
      and c.organization_id=intake.organization_id and c.client_id=intake.client_id) then
    raise exception 'Campaign is unavailable' using errcode='22023'; end if;
  insert into public.crm_pipeline_stages(organization_id,client_id,stage_key,label,position) values
    (intake.organization_id,intake.client_id,'new','New',0),(intake.organization_id,intake.client_id,'qualified','Qualified',1),
    (intake.organization_id,intake.client_id,'converted','Converted',2),(intake.organization_id,intake.client_id,'lost','Lost',3)
    on conflict(organization_id,client_id,stage_key) do nothing;
  select id into initial_stage from public.crm_pipeline_stages where organization_id=intake.organization_id and client_id=intake.client_id and stage_key='new';
  select l.id into duplicate_id from public.leads l where l.organization_id=intake.organization_id and l.client_id=intake.client_id
    and ((nullif(pg_catalog.lower(pg_catalog.btrim(body->>'email')),'') is not null and l.email=pg_catalog.lower(pg_catalog.btrim(body->>'email')))
      or (nullif(pg_catalog.btrim(body->>'phone'),'') is not null and l.phone=pg_catalog.btrim(body->>'phone')))
    order by l.created_at limit 1;
  insert into public.leads(organization_id,client_id,stage_id,campaign_id,full_name,email,phone,company,source,notes,
      utm_source,utm_medium,utm_campaign,utm_term,utm_content,duplicate_of)
    values(intake.organization_id,intake.client_id,initial_stage,campaign,pg_catalog.btrim(body->>'name'),
      nullif(pg_catalog.lower(pg_catalog.btrim(body->>'email')),''),nullif(pg_catalog.btrim(body->>'phone'),''),
      nullif(pg_catalog.btrim(body->>'company'),''),'website', '',nullif(body->>'utm_source',''),nullif(body->>'utm_medium',''),
      nullif(body->>'utm_campaign',''),nullif(body->>'utm_term',''),nullif(body->>'utm_content',''),duplicate_id)
    returning id into lead_id;
  insert into public.lead_touchpoints(organization_id,client_id,lead_id,campaign_id,occurred_at,source,utm_source,utm_medium,
      utm_campaign,utm_term,utm_content,recorded_by)
    values(intake.organization_id,intake.client_id,lead_id,campaign,occurred,'website',nullif(body->>'utm_source',''),
      nullif(body->>'utm_medium',''),nullif(body->>'utm_campaign',''),nullif(body->>'utm_term',''),nullif(body->>'utm_content',''),intake.created_by);
  insert into public.lead_stage_history(organization_id,client_id,lead_id,to_stage_id,actor_id,note)
    values(intake.organization_id,intake.client_id,lead_id,initial_stage,intake.created_by,'Signed website intake');
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(intake.organization_id,intake.client_id,intake.created_by,lead_id,'crm.lead_created');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(intake.organization_id,intake.client_id,lead_id,p_request_id,'crm.lead_created');
  insert into han_jobs.crm_intake_requests(key_id,request_id,lead_id) values(p_key_id,p_request_id,lead_id);
  update public.crm_intake_keys set last_used_at=occurred where id=p_key_id;
  return lead_id;
end;
$$;
