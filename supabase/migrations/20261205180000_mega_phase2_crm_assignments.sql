create table public.lead_assignment_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  lead_id uuid not null,
  from_user_id uuid,
  to_user_id uuid,
  actor_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (organization_id,client_id,lead_id) references public.leads(organization_id,client_id,id) on delete restrict,
  foreign key (organization_id,from_user_id) references public.admin_memberships(organization_id,user_id) on delete restrict,
  foreign key (organization_id,to_user_id) references public.admin_memberships(organization_id,user_id) on delete restrict,
  unique (organization_id,client_id,id),
  check (from_user_id is distinct from to_user_id)
);
create index lead_assignment_history_recent on public.lead_assignment_history(organization_id,client_id,lead_id,created_at desc);
alter table public.lead_assignment_history enable row level security;
revoke all on public.lead_assignment_history from public,anon,authenticated;
grant select on public.lead_assignment_history to authenticated;
create policy lead_assignment_history_read on public.lead_assignment_history for select to authenticated
  using (han_private.can_access(organization_id,client_id));

create function public.crm_assignment_directory(org uuid,client uuid)
returns table(user_id uuid,display_label text,role text)
language sql stable security definer set search_path = '' as $$
  select m.user_id,coalesce(nullif(pg_catalog.btrim(u.raw_user_meta_data->>'full_name'),''),u.email,m.user_id::text) as display_label,m.role
  from public.admin_memberships m join auth.users u on u.id=m.user_id
  where m.organization_id=org and m.active and han_private.can_access(org,client)
    and (m.role='owner' or exists(select 1 from public.admin_client_access a where a.organization_id=org
      and a.client_id=client and a.user_id=m.user_id))
  order by 2,m.user_id;
$$;
revoke execute on function public.crm_assignment_directory(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.crm_assignment_directory(uuid,uuid) to authenticated;

create function public.crm_assign_lead(org uuid,client uuid,lead uuid,assigned uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare current_assignee uuid;
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  select l.assigned_to into current_assignee from public.leads l
    where l.id=lead and l.organization_id=org and l.client_id=client for update;
  if not found then raise exception 'Lead not found' using errcode='P0002'; end if;
  if current_assignee is not distinct from assigned then return; end if;
  if assigned is not null and not exists(select 1 from public.admin_memberships m where m.organization_id=org
    and m.user_id=assigned and m.active and (m.role='owner' or exists(select 1 from public.admin_client_access a
      where a.organization_id=org and a.client_id=client and a.user_id=assigned))) then
    raise exception 'Lead assignee lacks workspace access' using errcode='42501';
  end if;
  update public.leads set assigned_to=assigned where id=lead and organization_id=org and client_id=client;
  insert into public.lead_assignment_history(organization_id,client_id,lead_id,from_user_id,to_user_id,actor_id)
    values(org,client,lead,current_assignee,assigned,auth.uid());
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),lead,'crm.lead_assigned');
  insert into han_jobs.outbox(organization_id,client_id,entity_id,correlation_id,event_type)
    values(org,client,lead,gen_random_uuid(),'crm.lead_assigned');
end;
$$;
revoke execute on function public.crm_assign_lead(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.crm_assign_lead(uuid,uuid,uuid,uuid) to authenticated;
