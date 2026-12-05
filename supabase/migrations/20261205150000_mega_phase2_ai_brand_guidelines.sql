create table public.client_brand_guideline_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  version integer not null check(version>0),
  guidelines text not null check(length(guidelines)<=8000 and pg_catalog.octet_length(guidelines)<=32000),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique(organization_id,client_id,version),
  unique(organization_id,client_id,id),
  foreign key(organization_id,client_id) references public.clients(organization_id,id) on delete restrict
);
create index client_brand_guidelines_latest on public.client_brand_guideline_versions(organization_id,client_id,version desc);
alter table public.client_brand_guideline_versions enable row level security;
revoke all on public.client_brand_guideline_versions from public,anon,authenticated,service_role;
grant select on public.client_brand_guideline_versions to authenticated;
create policy client_brand_guidelines_read on public.client_brand_guideline_versions for select to authenticated
  using(han_private.can_access(organization_id,client_id));

alter table public.ai_generations add column brand_guidelines_version_id uuid;
alter table public.ai_generations add constraint ai_generations_brand_guidelines_fk
  foreign key(organization_id,client_id,brand_guidelines_version_id)
  references public.client_brand_guideline_versions(organization_id,client_id,id) on delete restrict;

create function han_private.save_client_brand_guidelines(org uuid,client uuid,guidelines text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare next_version integer;
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if guidelines is null or length(guidelines)>8000 or pg_catalog.octet_length(guidelines)>32000 then
    raise exception 'Brand guidelines must be provided and limited to 8,000 characters' using errcode='22023'; end if;
  perform 1 from public.clients c where c.id=client and c.organization_id=org for update;
  select coalesce(max(v.version),0)+1 into next_version from public.client_brand_guideline_versions v
    where v.organization_id=org and v.client_id=client;
  insert into public.client_brand_guideline_versions(organization_id,client_id,version,guidelines,created_by)
    values(org,client,next_version,guidelines,auth.uid()) returning id into result;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),result,'ai.brand_guidelines_saved');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values(org,client,result,result,'ai.brand_guidelines_saved',pg_catalog.jsonb_build_object('version',next_version));
  return result;
end;
$$;
create function public.save_client_brand_guidelines(org uuid,client uuid,guidelines text)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.save_client_brand_guidelines(org,client,guidelines);
$$;

create function han_private.record_ai_generation_with_context(org uuid,client uuid,generation uuid,task_name text,prompt_rev text,
  selected_provider text,selected_model text,input_count integer,output_count integer,input_cost numeric,output_cost numeric,
  result jsonb,guidelines_version uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare saved uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if guidelines_version is not null and not exists(select 1 from public.client_brand_guideline_versions v
    where v.id=guidelines_version and v.organization_id=org and v.client_id=client) then
    raise exception 'Brand guideline version is unavailable for this client' using errcode='22023'; end if;
  saved:=han_private.record_ai_generation(org,client,generation,task_name,prompt_rev,selected_provider,selected_model,
    input_count,output_count,input_cost,output_cost,result);
  update public.ai_generations set brand_guidelines_version_id=guidelines_version
    where id=saved and organization_id=org and client_id=client;
  return saved;
end;
$$;
create function public.record_ai_generation_with_context(org uuid,client uuid,generation uuid,task_name text,prompt_rev text,
  selected_provider text,selected_model text,input_count integer,output_count integer,input_cost numeric,output_cost numeric,
  result jsonb,guidelines_version uuid default null)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.record_ai_generation_with_context(org,client,generation,task_name,prompt_rev,selected_provider,selected_model,
    input_count,output_count,input_cost,output_cost,result,guidelines_version);
$$;

revoke all on function han_private.save_client_brand_guidelines(uuid,uuid,text),public.save_client_brand_guidelines(uuid,uuid,text),
  han_private.record_ai_generation_with_context(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb,uuid),
  public.record_ai_generation_with_context(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb,uuid)
  from public,anon,authenticated,service_role;
grant execute on function han_private.save_client_brand_guidelines(uuid,uuid,text),public.save_client_brand_guidelines(uuid,uuid,text),
  han_private.record_ai_generation_with_context(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb,uuid),
  public.record_ai_generation_with_context(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb,uuid)
  to authenticated;
