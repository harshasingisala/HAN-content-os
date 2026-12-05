create extension if not exists pgcrypto with schema extensions;

create table public.crm_intake_keys (
  id uuid primary key,
  organization_id uuid not null,
  client_id uuid not null,
  campaign_id uuid,
  label text not null check (length(btrim(label)) between 1 and 80),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  unique (organization_id,client_id,id),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  foreign key (organization_id,client_id,campaign_id) references public.campaigns(organization_id,client_id,id) on delete restrict
);
create index crm_intake_keys_scope on public.crm_intake_keys(organization_id,client_id,created_at desc,id);
alter table public.crm_intake_keys enable row level security;
revoke all on public.crm_intake_keys from public,anon,authenticated,service_role;
grant select on public.crm_intake_keys to authenticated;
create policy crm_intake_keys_read on public.crm_intake_keys for select to authenticated
  using (han_private.can_access(organization_id,client_id));

create table han_jobs.crm_intake_secrets (
  key_id uuid primary key,
  organization_id uuid not null,
  client_id uuid not null,
  secret_hash bytea not null check (octet_length(secret_hash)=32),
  created_at timestamptz not null default now(),
  foreign key (organization_id,client_id,key_id) references public.crm_intake_keys(organization_id,client_id,id) on delete restrict
);
create table han_jobs.crm_intake_requests (
  key_id uuid not null references han_jobs.crm_intake_secrets(key_id) on delete restrict,
  request_id uuid not null,
  lead_id uuid not null,
  accepted_at timestamptz not null default now(),
  primary key (key_id,request_id)
);
create table han_jobs.crm_intake_rate_limits (
  key_id uuid not null references han_jobs.crm_intake_secrets(key_id) on delete restrict,
  minute_bucket timestamptz not null,
  request_count smallint not null check(request_count between 1 and 30),
  primary key(key_id)
);
alter table han_jobs.crm_intake_secrets enable row level security;
alter table han_jobs.crm_intake_requests enable row level security;
alter table han_jobs.crm_intake_rate_limits enable row level security;
revoke all on han_jobs.crm_intake_secrets,han_jobs.crm_intake_requests,han_jobs.crm_intake_rate_limits
  from public,anon,authenticated,service_role;

create function han_private.create_crm_intake_key(org uuid,client uuid,key_id uuid,secret_hash text,key_label text,campaign uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare active_count integer;
declare assurance text := coalesce(auth.jwt()->>'aal','aal1');
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if assurance<>'aal2' and exists(select 1 from auth.mfa_factors f where f.user_id=auth.uid() and f.status='verified') then
    raise exception 'MFA verification required' using errcode='42501'; end if;
  if key_id is null or secret_hash !~ '^[a-f0-9]{64}$' or length(btrim(key_label)) not between 1 and 80 then
    raise exception 'Invalid CRM intake key data' using errcode='22023'; end if;
  if campaign is not null and not exists(select 1 from public.campaigns c where c.id=campaign and c.organization_id=org and c.client_id=client) then
    raise exception 'Campaign is not available in this workspace' using errcode='42501'; end if;
  perform 1 from public.clients c where c.id=client and c.organization_id=org for update;
  select count(*) into active_count from public.crm_intake_keys k where k.organization_id=org and k.client_id=client and k.revoked_at is null;
  if active_count>=10 then raise exception 'A workspace can have at most ten active intake keys' using errcode='22023'; end if;
  insert into public.crm_intake_keys(id,organization_id,client_id,campaign_id,label,created_by)
    values(key_id,org,client,campaign,btrim(key_label),auth.uid());
  insert into han_jobs.crm_intake_secrets(key_id,organization_id,client_id,secret_hash)
    values(key_id,org,client,pg_catalog.decode(secret_hash,'hex'));
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),key_id,'crm.intake_key_created');
  return key_id;
end;
$$;
create function public.create_crm_intake_key(org uuid,client uuid,key_id uuid,secret_hash text,key_label text,campaign uuid default null)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.create_crm_intake_key(org,client,key_id,secret_hash,key_label,campaign);
$$;

create function han_private.revoke_crm_intake_key(org uuid,client uuid,key_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  update public.crm_intake_keys set revoked_at=coalesce(revoked_at,pg_catalog.clock_timestamp())
    where id=key_id and organization_id=org and client_id=client;
  if not found then raise exception 'CRM intake key is unavailable' using errcode='42501'; end if;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),key_id,'crm.intake_key_revoked');
end;
$$;
create function public.revoke_crm_intake_key(org uuid,client uuid,key_id uuid)
returns void language sql security invoker set search_path = '' as $$
  select han_private.revoke_crm_intake_key(org,client,key_id);
$$;

create function public.ingest_signed_crm_lead(p_key_id uuid,p_sent_at bigint,p_request_id uuid,p_signature text,p_raw_body text)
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

revoke all on function han_private.create_crm_intake_key(uuid,uuid,uuid,text,text,uuid),public.create_crm_intake_key(uuid,uuid,uuid,text,text,uuid),
  han_private.revoke_crm_intake_key(uuid,uuid,uuid),public.revoke_crm_intake_key(uuid,uuid,uuid),
  public.ingest_signed_crm_lead(uuid,bigint,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function han_private.create_crm_intake_key(uuid,uuid,uuid,text,text,uuid),public.create_crm_intake_key(uuid,uuid,uuid,text,text,uuid),
  han_private.revoke_crm_intake_key(uuid,uuid,uuid),public.revoke_crm_intake_key(uuid,uuid,uuid) to authenticated;
grant execute on function public.ingest_signed_crm_lead(uuid,bigint,uuid,text,text) to anon,authenticated;
