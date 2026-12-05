-- Preserve an explicit, server-verified duplicate relationship for reviewed CSV rows.
create or replace function han_private.crm_import_leads(org uuid,client uuid,batch uuid,records jsonb)
returns uuid[] language plpgsql security definer set search_path = '' as $$
declare existing public.lead_import_batches;
declare request_fingerprint text;
declare row_record record;
declare lead_record jsonb;
declare campaign_id uuid;
declare created_ids uuid[] := array[]::uuid[];
declare next_id uuid;
declare row_number integer := 0;
declare matched_id uuid;
declare match_count integer := 0;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  if pg_catalog.jsonb_typeof(records) <> 'array' or pg_catalog.jsonb_array_length(records) < 1
    or pg_catalog.jsonb_array_length(records) > 500 or pg_catalog.octet_length(records::text) > 2097152 then
    raise exception 'Import must contain between one and 500 validated rows under 2 MiB' using errcode = '22023'; end if;
  request_fingerprint := pg_catalog.md5(records::text);
  select * into existing from public.lead_import_batches b where b.organization_id = org and b.client_id = client
    and b.id = batch for update;
  if existing.id is not null then
    if existing.created_by <> auth.uid() or existing.request_fingerprint <> request_fingerprint then
      raise exception 'Lead import idempotency key conflict' using errcode = '23505'; end if;
    return existing.lead_ids;
  end if;
  perform 1 from public.clients c where c.id = client and c.organization_id = org for update;
  for row_record in select item,ordinality from pg_catalog.jsonb_array_elements(records) with ordinality as items(item,ordinality) loop
    lead_record := row_record.item;
    row_number := row_record.ordinality::integer;
    if pg_catalog.jsonb_typeof(lead_record) <> 'object'
      or pg_catalog.length(pg_catalog.btrim(coalesce(lead_record->>'name',''))) not between 1 and 160
      or (nullif(pg_catalog.btrim(coalesce(lead_record->>'email','')),'') is null
        and nullif(pg_catalog.btrim(coalesce(lead_record->>'phone','')),'') is null)
      or (nullif(pg_catalog.btrim(coalesce(lead_record->>'email','')),'') is not null
        and (length(lead_record->>'email') > 320 or lower(lead_record->>'email') !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'))
      or length(coalesce(lead_record->>'phone','')) > 40 or length(coalesce(lead_record->>'company','')) > 160
      or length(coalesce(lead_record->>'source','csv_import')) not between 1 and 80
      or length(coalesce(lead_record->>'utm_source','')) > 200 or length(coalesce(lead_record->>'utm_medium','')) > 200
      or length(coalesce(lead_record->>'utm_campaign','')) > 200 or length(coalesce(lead_record->>'utm_term','')) > 200
      or length(coalesce(lead_record->>'utm_content','')) > 200 then
      raise exception 'Invalid lead data in import row %',row_number using errcode = '22023'; end if;
    if (lead_record->>'campaign') is not null and lead_record->>'campaign' <> '' then
      campaign_id := (lead_record->>'campaign')::uuid;
      if not exists (select 1 from public.campaigns c where c.id = campaign_id and c.organization_id = org and c.client_id = client) then
        raise exception 'Campaign is unavailable in import row %',row_number using errcode = '22023'; end if;
    else campaign_id := null; end if;

    matched_id := null;
    match_count := 0;
    select pg_catalog.count(*)::integer into match_count from public.leads l
      where l.organization_id = org and l.client_id = client and (
        (nullif(pg_catalog.lower(pg_catalog.btrim(lead_record->>'email')),'') is not null
          and l.email = pg_catalog.lower(pg_catalog.btrim(lead_record->>'email')))
        or (nullif(regexp_replace(coalesce(lead_record->>'phone',''),'[^+0-9]','','g'),'') is not null
          and regexp_replace(coalesce(l.phone,''),'[^+0-9]','','g') = regexp_replace(lead_record->>'phone','[^+0-9]','','g')));
    if match_count > 0 and coalesce((lead_record->>'duplicate_reviewed')::boolean,false) is not true then
      raise exception 'Potential duplicate requires review in import row %',row_number using errcode = '23505'; end if;
    if coalesce((lead_record->>'duplicate_reviewed')::boolean,false) is true then
      if match_count <> 1 then
        raise exception 'Reviewed duplicate must match exactly one lead; found % in import row %',match_count,row_number using errcode = '22023';
      end if;
      select l.id into matched_id from public.leads l where l.organization_id = org and l.client_id = client and (
        (nullif(pg_catalog.lower(pg_catalog.btrim(lead_record->>'email')),'') is not null
          and l.email = pg_catalog.lower(pg_catalog.btrim(lead_record->>'email')))
        or (nullif(regexp_replace(coalesce(lead_record->>'phone',''),'[^+0-9]','','g'),'') is not null
          and regexp_replace(coalesce(l.phone,''),'[^+0-9]','','g') = regexp_replace(lead_record->>'phone','[^+0-9]','','g')))
        order by l.created_at,l.id limit 1 for update;
    end if;

    next_id := han_private.crm_create_lead(org,client,lead_record->>'name',lead_record->>'email',lead_record->>'phone',
      lead_record->>'company',coalesce(lead_record->>'source','csv_import'),'CSV import',campaign_id,null,
      lead_record->>'utm_source',lead_record->>'utm_medium',lead_record->>'utm_campaign',lead_record->>'utm_term',lead_record->>'utm_content');
    update public.leads set external_reference = batch::text || ':' || row_number::text, duplicate_of = matched_id
      where id = next_id and organization_id = org and client_id = client;
    created_ids := pg_catalog.array_append(created_ids,next_id);
  end loop;
  insert into public.lead_import_batches(id,organization_id,client_id,created_by,request_fingerprint,lead_ids)
    values(batch,org,client,auth.uid(),request_fingerprint,created_ids);
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),batch,'crm.csv_imported');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values(org,client,batch,batch,'crm.csv_imported',pg_catalog.jsonb_build_object('count',pg_catalog.cardinality(created_ids)));
  return created_ids;
end;
$$;
