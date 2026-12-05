alter table public.ai_generations drop constraint ai_generations_task_check;
alter table public.ai_generations add constraint ai_generations_task_check
  check (task in ('caption','adaptation','audit','analysis','strategy','experiment'));

create unique index analytics_observations_scoped_id on public.analytics_observations(organization_id,client_id,id);
create table public.ai_generation_evidence (
  organization_id uuid not null,
  client_id uuid not null,
  generation_id uuid not null,
  observation_id uuid not null,
  created_at timestamptz not null default now(),
  primary key(generation_id,observation_id),
  foreign key(organization_id,client_id,generation_id) references public.ai_generations(organization_id,client_id,id) on delete restrict,
  foreign key(organization_id,client_id,observation_id) references public.analytics_observations(organization_id,client_id,id) on delete restrict
);
create index ai_generation_evidence_scope on public.ai_generation_evidence(organization_id,client_id,generation_id,observation_id);
alter table public.ai_generation_evidence enable row level security;
revoke all on public.ai_generation_evidence from public,anon,authenticated,service_role;
grant select on public.ai_generation_evidence to authenticated;
create policy ai_generation_evidence_read on public.ai_generation_evidence for select to authenticated
  using (han_private.can_access(organization_id,client_id));

create function han_private.record_ai_analysis(org uuid,client uuid,generation uuid,task_name text,prompt_rev text,
  selected_provider text,selected_model text,input_count integer,output_count integer,input_cost numeric,output_cost numeric,
  result jsonb,evidence_ids uuid[])
returns uuid language plpgsql security definer set search_path = '' as $$
declare evidence_count integer;
declare cited_ids uuid[];
declare normalized_ids uuid[];
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if task_name not in ('analysis','strategy','experiment') or prompt_rev !~ '^[a-z][a-z0-9_.-]{0,79}$'
    or selected_provider not in ('openai','gemini','anthropic') or length(selected_model) not between 1 and 120
    or evidence_ids is null or cardinality(evidence_ids) not between 1 and 200 or result is null
    or (input_count is not null and input_count<0) or (output_count is not null and output_count<0)
    or (input_cost is not null and (input_cost<0 or input_cost<>pg_catalog.trunc(input_cost,12)))
    or (output_cost is not null and (output_cost<0 or output_cost<>pg_catalog.trunc(output_cost,12)))
    or pg_catalog.octet_length(result::text)>120000 then raise exception 'Invalid AI analysis record' using errcode='22023'; end if;
  select count(distinct o.id) into evidence_count from public.analytics_observations o
    where o.organization_id=org and o.client_id=client and o.id=any(evidence_ids);
  if evidence_count<>cardinality(evidence_ids) then raise exception 'AI evidence is unavailable in this workspace' using errcode='42501'; end if;
  select array_agg(distinct (refs.value)::uuid order by (refs.value)::uuid) into cited_ids from (
    select citation.value from pg_catalog.jsonb_array_elements(coalesce(result->'insights','[]'::jsonb)) as insights(value)
      cross join lateral pg_catalog.jsonb_array_elements_text(insights.value->'evidence_ids') as citation(value)
    union
    select citation.value from pg_catalog.jsonb_array_elements(coalesce(result->'recommendations','[]'::jsonb)) as recommendations(value)
      cross join lateral pg_catalog.jsonb_array_elements_text(recommendations.value->'evidence_ids') as citation(value)
  ) refs;
  select array_agg(item.value order by item.value) into normalized_ids from pg_catalog.unnest(evidence_ids) as item(value);
  if cited_ids is null or cited_ids is distinct from normalized_ids then
    raise exception 'AI output citations do not match persisted evidence' using errcode='22023'; end if;
  insert into public.ai_generations(id,organization_id,client_id,task,prompt_version,provider,model,input_tokens,output_tokens,input_cost_usd,
    output_cost_usd,output_data,requested_by)
    values(generation,org,client,task_name,prompt_rev,selected_provider,selected_model,input_count,output_count,input_cost,output_cost,result,auth.uid());
  insert into public.ai_generation_evidence(organization_id,client_id,generation_id,observation_id)
    select org,client,generation,evidence_id from pg_catalog.unnest(evidence_ids) as refs(evidence_id);
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),generation,'ai.generation_created');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type,payload)
    values(org,client,generation,generation,'ai.generation_created',pg_catalog.jsonb_build_object('task',task_name,'provider',selected_provider,
      'evidence_count',evidence_count));
  return generation;
end;
$$;
create function public.record_ai_analysis(org uuid,client uuid,generation uuid,task_name text,prompt_rev text,
  selected_provider text,selected_model text,input_count integer,output_count integer,input_cost numeric,output_cost numeric,
  result jsonb,evidence_ids uuid[])
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.record_ai_analysis(org,client,generation,task_name,prompt_rev,selected_provider,selected_model,input_count,output_count,
    input_cost,output_cost,result,evidence_ids);
$$;

revoke all on function han_private.record_ai_analysis(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb,uuid[]),
  public.record_ai_analysis(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb,uuid[])
  from public,anon,authenticated,service_role;
grant execute on function han_private.record_ai_analysis(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb,uuid[]),
  public.record_ai_analysis(uuid,uuid,uuid,text,text,text,text,integer,integer,numeric,numeric,jsonb,uuid[]) to authenticated;
