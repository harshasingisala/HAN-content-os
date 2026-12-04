create table public.ai_generations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  task text not null check (task in ('caption','adaptation','audit')),
  prompt_version text not null check (length(prompt_version) between 1 and 80),
  provider text not null check (provider in ('openai','gemini','anthropic')),
  model text not null check (length(model) between 1 and 120),
  input_tokens integer check (input_tokens is null or input_tokens >= 0),
  output_tokens integer check (output_tokens is null or output_tokens >= 0),
  input_cost_usd numeric(20,12) check (input_cost_usd is null or input_cost_usd >= 0),
  output_cost_usd numeric(20,12) check (output_cost_usd is null or output_cost_usd >= 0),
  total_cost_usd numeric(20,12) generated always as (input_cost_usd+output_cost_usd) stored,
  output_data jsonb not null check (pg_catalog.jsonb_typeof(output_data)='object' and pg_catalog.octet_length(output_data::text)<=120000),
  review_status text not null default 'pending' check (review_status in ('pending','accepted','rejected')),
  requested_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id) on delete restrict,
  reviewed_at timestamptz,
  unique (organization_id,client_id,id),
  foreign key (organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  check ((review_status='pending' and reviewed_by is null and reviewed_at is null) or
    (review_status<>'pending' and reviewed_by is not null and reviewed_at is not null))
);
create index ai_generations_by_review on public.ai_generations(organization_id,client_id,review_status,created_at desc,id);
create index ai_generations_by_requester on public.ai_generations(requested_by);
alter table public.ai_generations enable row level security;
revoke all on public.ai_generations from public,anon,authenticated;
grant select on public.ai_generations to authenticated;
create policy ai_generations_read on public.ai_generations for select to authenticated
  using (han_private.can_access(organization_id,client_id));

create function han_private.record_ai_generation(org uuid,client uuid,generation uuid,task_name text,prompt_rev text,
  selected_provider text,selected_model text,input_count integer,output_count integer,input_cost numeric,output_cost numeric,result jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if task_name not in ('caption','adaptation','audit') or prompt_rev !~ '^[a-z][a-z0-9_.-]{0,79}$'
    or selected_provider not in ('openai','gemini','anthropic') or length(selected_model) not between 1 and 120
    or (input_count is not null and input_count<0) or (output_count is not null and output_count<0)
    or (input_cost is not null and (input_cost<0 or input_cost<>pg_catalog.trunc(input_cost,12)))
    or (output_cost is not null and (output_cost<0 or output_cost<>pg_catalog.trunc(output_cost,12)))
    or pg_catalog.octet_length(result::text)>120000 then raise exception 'Invalid AI generation record' using errcode='22023'; end if;
  insert into public.ai_generations(id,organization_id,client_id,task,prompt_version,provider,model,input_tokens,output_tokens,input_cost_usd,
    output_cost_usd,output_data,requested_by)
    values(generation,org,client,task_name,prompt_rev,selected_provider,selected_model,input_count,output_count,input_cost,output_cost,result,auth.uid());
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),generation,'ai.generation_created');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values(org,client,generation,generation,'ai.generation_created',pg_catalog.jsonb_build_object('task',task_name,'provider',selected_provider));
  return generation;
end;
$$;
create function public.record_ai_generation(org uuid,client uuid,generation uuid,task_name text,prompt_rev text,
  selected_provider text,selected_model text,input_count integer,output_count integer,input_cost numeric,output_cost numeric,result jsonb)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.record_ai_generation(org,client,generation,task_name,prompt_rev,selected_provider,selected_model,input_count,output_count,input_cost,output_cost,result);
$$;

create function han_private.review_ai_generation(org uuid,client uuid,generation uuid,decision text)
returns void language plpgsql security definer set search_path = '' as $$
declare changed integer;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if decision not in ('accepted','rejected') then raise exception 'Invalid review decision' using errcode='22023'; end if;
  update public.ai_generations set review_status=decision,reviewed_by=auth.uid(),reviewed_at=pg_catalog.clock_timestamp()
    where id=generation and organization_id=org and client_id=client and review_status='pending';
  get diagnostics changed=row_count;
  if changed<>1 then raise exception 'AI draft is no longer pending review' using errcode='40001'; end if;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),generation,'ai.generation_'||decision);
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values(org,client,generation,generation,'ai.generation_reviewed',pg_catalog.jsonb_build_object('decision',decision));
end;
$$;
create function public.review_ai_generation(org uuid,client uuid,generation uuid,decision text)
returns void language sql security invoker set search_path = '' as $$
  select han_private.review_ai_generation(org,client,generation,decision);
$$;
revoke all on function han_private.record_ai_generation(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb),
  public.record_ai_generation(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb),
  han_private.review_ai_generation(uuid,uuid,uuid,text),public.review_ai_generation(uuid,uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function han_private.record_ai_generation(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb),
  public.record_ai_generation(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb),
  han_private.review_ai_generation(uuid,uuid,uuid,text),public.review_ai_generation(uuid,uuid,uuid,text) to authenticated;
