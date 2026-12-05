create table public.lead_duplicate_reviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  candidate_lead_id uuid not null,
  matched_lead_id uuid not null,
  decision text not null check(decision in ('same_person','distinct_people')),
  note text not null default '' check(length(note)<=1000),
  reviewed_by uuid not null references auth.users(id) on delete restrict,
  reviewed_at timestamptz not null default now(),
  foreign key(organization_id,client_id,candidate_lead_id) references public.leads(organization_id,client_id,id) on delete restrict,
  foreign key(organization_id,client_id,matched_lead_id) references public.leads(organization_id,client_id,id) on delete restrict,
  check(candidate_lead_id<>matched_lead_id)
);
create index lead_duplicate_reviews_history on public.lead_duplicate_reviews(organization_id,client_id,candidate_lead_id,reviewed_at desc,id);
alter table public.lead_duplicate_reviews enable row level security;
revoke all on public.lead_duplicate_reviews from public,anon,authenticated,service_role;
grant select on public.lead_duplicate_reviews to authenticated;
create policy lead_duplicate_reviews_read on public.lead_duplicate_reviews for select to authenticated
  using(han_private.can_access(organization_id,client_id));

create function han_private.crm_review_duplicate(org uuid,client uuid,candidate uuid,decision text,note text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
declare matched uuid;
declare result uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if decision not in ('same_person','distinct_people') or length(coalesce(note,''))>1000 then
    raise exception 'Duplicate review is invalid' using errcode='22023'; end if;
  select l.duplicate_of into matched from public.leads l
    where l.id=candidate and l.organization_id=org and l.client_id=client for update;
  if matched is null then raise exception 'Lead has no pending duplicate candidate' using errcode='P0002'; end if;
  insert into public.lead_duplicate_reviews(organization_id,client_id,candidate_lead_id,matched_lead_id,decision,note,reviewed_by)
    values(org,client,candidate,matched,decision,coalesce(note,''),auth.uid()) returning id into result;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),candidate,'crm.duplicate_reviewed');
  return result;
end;
$$;
create function public.crm_review_duplicate(org uuid,client uuid,candidate uuid,decision text,note text default '')
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.crm_review_duplicate(org,client,candidate,decision,note);
$$;
revoke all on function han_private.crm_review_duplicate(uuid,uuid,uuid,text,text),public.crm_review_duplicate(uuid,uuid,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.crm_review_duplicate(uuid,uuid,uuid,text,text) to authenticated;
grant execute on function han_private.crm_review_duplicate(uuid,uuid,uuid,text,text) to authenticated;
