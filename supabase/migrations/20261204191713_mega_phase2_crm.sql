create table public.crm_pipeline_stages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  client_id uuid not null,
  stage_key text not null check (stage_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text not null check (length(btrim(label)) between 1 and 60),
  position smallint not null check (position between 0 and 99),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (organization_id,client_id,id),
  unique (organization_id,client_id,stage_key),
  unique (organization_id,client_id,position),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict
);
create table public.leads (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  client_id uuid not null,
  stage_id uuid not null,
  assigned_to uuid,
  campaign_id uuid,
  full_name text not null check (length(btrim(full_name)) between 1 and 160),
  email text check (email is null or (length(email) <= 320 and email = lower(btrim(email)) and email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')),
  phone text check (phone is null or length(phone) between 3 and 40),
  company text check (company is null or length(company) <= 160),
  source text not null check (length(btrim(source)) between 1 and 80),
  notes text not null default '' check (length(notes) <= 4000),
  utm_source text check (utm_source is null or length(utm_source) <= 200),
  utm_medium text check (utm_medium is null or length(utm_medium) <= 200),
  utm_campaign text check (utm_campaign is null or length(utm_campaign) <= 200),
  utm_term text check (utm_term is null or length(utm_term) <= 200),
  utm_content text check (utm_content is null or length(utm_content) <= 200),
  external_reference text check (external_reference is null or length(external_reference) <= 240),
  duplicate_of uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  converted_at timestamptz,
  unique (organization_id,client_id,id),
  unique (organization_id,client_id,external_reference),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  foreign key (organization_id,client_id,stage_id) references public.crm_pipeline_stages(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,assigned_to) references public.admin_memberships(organization_id,user_id) on delete restrict,
  foreign key (organization_id,client_id,campaign_id) references public.campaigns(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,duplicate_of) references public.leads(organization_id,client_id,id) on delete restrict,
  check (email is not null or phone is not null)
);
create index leads_by_pipeline on public.leads(organization_id,client_id,stage_id,updated_at desc,id);
create index leads_by_email on public.leads(organization_id,client_id,email) where email is not null;
create index leads_by_phone on public.leads(organization_id,client_id,phone) where phone is not null;
create index leads_by_campaign on public.leads(organization_id,client_id,campaign_id) where campaign_id is not null;
create unique index crm_stage_labels on public.crm_pipeline_stages(organization_id,client_id,lower(btrim(label)));

create table public.lead_stage_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  lead_id uuid not null,
  from_stage_id uuid,
  to_stage_id uuid not null,
  actor_id uuid not null references auth.users(id) on delete restrict,
  note text not null default '' check (length(note) <= 1000),
  created_at timestamptz not null default now(),
  foreign key (organization_id,client_id,lead_id) references public.leads(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,from_stage_id) references public.crm_pipeline_stages(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,client_id,to_stage_id) references public.crm_pipeline_stages(organization_id,client_id,id) on delete restrict
);
create index lead_history_by_lead on public.lead_stage_history(organization_id,client_id,lead_id,created_at desc,id);
create table public.lead_activities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  lead_id uuid not null,
  actor_id uuid not null references auth.users(id) on delete restrict,
  kind text not null check (kind in ('note','call','email','meeting','follow_up')),
  body text not null check (length(btrim(body)) between 1 and 4000),
  due_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (organization_id,client_id,lead_id) references public.leads(organization_id,client_id,id) on delete restrict
);
create index lead_activities_due on public.lead_activities(organization_id,client_id,due_at,lead_id)
  where due_at is not null and completed_at is null;
create index lead_activities_by_lead on public.lead_activities(organization_id,client_id,lead_id,created_at desc,id);
create table public.lead_import_batches (
  id uuid primary key,
  organization_id uuid not null,
  client_id uuid not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  request_fingerprint text not null check (request_fingerprint ~ '^[a-f0-9]{32}$'),
  lead_ids uuid[] not null,
  imported_at timestamptz not null default now(),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  unique (organization_id,client_id,id)
);
alter table public.lead_import_batches enable row level security;

alter table public.crm_pipeline_stages enable row level security;
alter table public.leads enable row level security;
alter table public.lead_stage_history enable row level security;
alter table public.lead_activities enable row level security;
revoke all on public.crm_pipeline_stages,public.leads,public.lead_stage_history,public.lead_activities,public.lead_import_batches from public,anon,authenticated;
grant select on public.crm_pipeline_stages,public.leads,public.lead_stage_history,public.lead_activities,public.lead_import_batches to authenticated;
create policy crm_stages_read on public.crm_pipeline_stages for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy leads_read on public.leads for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy lead_history_read on public.lead_stage_history for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy lead_activities_read on public.lead_activities for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy lead_import_batches_read on public.lead_import_batches for select to authenticated using (han_private.can_access(organization_id,client_id));

create function han_private.crm_add_stage(org uuid,client uuid,stage_label text)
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
    on conflict (organization_id,client_id,stage_key) do nothing;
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
create function public.crm_add_stage(org uuid,client uuid,stage_label text)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.crm_add_stage(org,client,stage_label);
$$;

create function han_private.crm_create_lead(org uuid,client uuid,lead_name text,lead_email text,lead_phone text,lead_company text,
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
  select id into stage from public.crm_pipeline_stages where organization_id = org and client_id = client and stage_key = 'new';
  insert into public.leads(organization_id,client_id,stage_id,assigned_to,campaign_id,full_name,email,phone,company,source,notes,
    utm_source,utm_medium,utm_campaign,utm_term,utm_content)
  values(org,client,stage,assigned,campaign,pg_catalog.btrim(lead_name),nullif(pg_catalog.lower(pg_catalog.btrim(lead_email)),''),
    nullif(pg_catalog.btrim(lead_phone),''),nullif(pg_catalog.btrim(lead_company),''),pg_catalog.btrim(lead_source),coalesce(lead_notes,''),
    nullif(utm_source,''),nullif(utm_medium,''),nullif(utm_campaign,''),nullif(utm_term,''),nullif(utm_content,'')) returning id into result;
  insert into public.lead_stage_history(organization_id,client_id,lead_id,to_stage_id,actor_id,note)
    values(org,client,result,stage,auth.uid(),'Lead created');
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),result,'crm.lead_created');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,result,result,'crm.lead_created');
  return result;
end;
$$;

create function public.crm_create_lead(org uuid,client uuid,lead_name text,lead_email text default null,lead_phone text default null,
  lead_company text default null,lead_source text default 'manual',lead_notes text default '',campaign uuid default null,assigned uuid default null,
  utm_source text default null,utm_medium text default null,utm_campaign text default null,utm_term text default null,utm_content text default null)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.crm_create_lead(org,client,lead_name,lead_email,lead_phone,lead_company,lead_source,lead_notes,campaign,assigned,
    utm_source,utm_medium,utm_campaign,utm_term,utm_content);
$$;

create function han_private.crm_move_lead(org uuid,client uuid,lead uuid,next_stage uuid,note text default '')
returns void language plpgsql security definer set search_path = '' as $$
declare current_stage uuid;
declare stage_label text;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  select l.stage_id into current_stage from public.leads l where l.id = lead and l.organization_id = org and l.client_id = client for update;
  if current_stage is null then raise exception 'Lead not found' using errcode = 'P0002'; end if;
  if current_stage = next_stage then return; end if;
  select s.label into stage_label from public.crm_pipeline_stages s where s.id = next_stage and s.organization_id = org
    and s.client_id = client and s.active;
  if stage_label is null then raise exception 'Pipeline stage is unavailable' using errcode = '22023'; end if;
  update public.leads set stage_id = next_stage,updated_at = pg_catalog.clock_timestamp(),
    converted_at = case when stage_label = 'Converted' then coalesce(converted_at,pg_catalog.clock_timestamp()) else converted_at end
    where id = lead and organization_id = org and client_id = client;
  insert into public.lead_stage_history(organization_id,client_id,lead_id,from_stage_id,to_stage_id,actor_id,note)
    values(org,client,lead,current_stage,next_stage,auth.uid(),coalesce(note,''));
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),lead,'crm.lead_stage_changed');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,lead,gen_random_uuid(),'crm.lead_stage_changed');
end;
$$;
create function public.crm_move_lead(org uuid,client uuid,lead uuid,next_stage uuid,note text default '')
returns void language sql security invoker set search_path = '' as $$
  select han_private.crm_move_lead(org,client,lead,next_stage,note);
$$;

create function han_private.crm_record_activity(org uuid,client uuid,lead uuid,activity_kind text,body text,due timestamptz)
returns uuid language plpgsql security definer set search_path = '' as $$
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.leads l where l.id = lead and l.organization_id = org and l.client_id = client) then
    raise exception 'Lead access required' using errcode = '42501'; end if;
  insert into public.lead_activities(organization_id,client_id,lead_id,actor_id,kind,body,due_at)
    values(org,client,lead,auth.uid(),activity_kind,pg_catalog.btrim(body),due) returning id into result;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),lead,'crm.activity_recorded');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,lead,result,'crm.activity_recorded');
  return result;
end;
$$;
create function public.crm_record_activity(org uuid,client uuid,lead uuid,activity_kind text,body text,due timestamptz default null)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.crm_record_activity(org,client,lead,activity_kind,body,due);
$$;

create function han_private.crm_complete_activity(org uuid,client uuid,lead uuid,activity uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode = '42501'; end if;
  update public.lead_activities set completed_at = coalesce(completed_at,pg_catalog.clock_timestamp())
    where id = activity and lead_id = lead and organization_id = org and client_id = client;
  if not found then raise exception 'Follow-up not found' using errcode = 'P0002'; end if;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),lead,'crm.follow_up_completed');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,lead,activity,'crm.follow_up_completed');
end;
$$;
create function public.crm_complete_activity(org uuid,client uuid,lead uuid,activity uuid)
returns void language sql security invoker set search_path = '' as $$
  select han_private.crm_complete_activity(org,client,lead,activity);
$$;

create function han_private.crm_import_leads(org uuid,client uuid,batch uuid,records jsonb)
returns uuid[] language plpgsql security definer set search_path = '' as $$
declare existing public.lead_import_batches;
declare request_fingerprint text;
declare row_record record;
declare lead_record jsonb;
declare campaign_id uuid;
declare created_ids uuid[] := array[]::uuid[];
declare next_id uuid;
declare row_number integer := 0;
declare created uuid;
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
    if exists (select 1 from public.leads l where l.organization_id = org and l.client_id = client and (
      (nullif(pg_catalog.lower(pg_catalog.btrim(lead_record->>'email')),'') is not null
        and l.email = pg_catalog.lower(pg_catalog.btrim(lead_record->>'email')))
      or (nullif(regexp_replace(coalesce(lead_record->>'phone',''),'[^+0-9]','','g'),'') is not null
        and regexp_replace(coalesce(l.phone,''),'[^+0-9]','','g') = regexp_replace(lead_record->>'phone','[^+0-9]','','g'))))
      and coalesce((lead_record->>'duplicate_reviewed')::boolean,false) is not true then
      raise exception 'Potential duplicate requires review in import row %',row_number using errcode = '23505'; end if;
    next_id := han_private.crm_create_lead(org,client,lead_record->>'name',lead_record->>'email',lead_record->>'phone',
      lead_record->>'company',coalesce(lead_record->>'source','csv_import'),'CSV import',campaign_id,null,
      lead_record->>'utm_source',lead_record->>'utm_medium',lead_record->>'utm_campaign',lead_record->>'utm_term',lead_record->>'utm_content');
    update public.leads set external_reference = batch::text || ':' || row_number::text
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
create function public.crm_import_leads(org uuid,client uuid,batch uuid,records jsonb)
returns uuid[] language sql security invoker set search_path = '' as $$
  select han_private.crm_import_leads(org,client,batch,records);
$$;

revoke all on function han_private.crm_create_lead(uuid,uuid,text,text,text,text,text,text,uuid,uuid,text,text,text,text,text),
  public.crm_create_lead(uuid,uuid,text,text,text,text,text,text,uuid,uuid,text,text,text,text,text),
  han_private.crm_move_lead(uuid,uuid,uuid,uuid,text),public.crm_move_lead(uuid,uuid,uuid,uuid,text),
  han_private.crm_record_activity(uuid,uuid,uuid,text,text,timestamptz),public.crm_record_activity(uuid,uuid,uuid,text,text,timestamptz)
  ,han_private.crm_add_stage(uuid,uuid,text),public.crm_add_stage(uuid,uuid,text),
  han_private.crm_complete_activity(uuid,uuid,uuid,uuid),public.crm_complete_activity(uuid,uuid,uuid,uuid),
  han_private.crm_import_leads(uuid,uuid,uuid,jsonb),public.crm_import_leads(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.crm_create_lead(uuid,uuid,text,text,text,text,text,text,uuid,uuid,text,text,text,text,text),
  public.crm_move_lead(uuid,uuid,uuid,uuid,text),public.crm_record_activity(uuid,uuid,uuid,text,text,timestamptz),
  public.crm_add_stage(uuid,uuid,text),public.crm_complete_activity(uuid,uuid,uuid,uuid),
  public.crm_import_leads(uuid,uuid,uuid,jsonb) to authenticated;
