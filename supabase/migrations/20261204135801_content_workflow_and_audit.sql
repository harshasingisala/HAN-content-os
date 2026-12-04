create type public.content_status as enum (
  'draft','planned','in_production','internal_review','revision_required','approved',
  'scheduled','publishing','published','failed','cancelled','archived'
);

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 120),
  created_at timestamptz not null default now(),
  foreign key (organization_id, client_id) references public.clients(organization_id, id) on delete restrict,
  unique (organization_id, client_id, id)
);
create unique index campaigns_unique_name on public.campaigns(organization_id, client_id, lower(btrim(name)));

create table public.content_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  campaign_id uuid not null,
  title text not null check (length(btrim(title)) between 1 and 160),
  brief text not null default '' check (length(brief) <= 5000),
  scheduled_at timestamptz not null,
  status public.content_status not null default 'draft',
  revision integer not null default 1 check (revision > 0),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, client_id, campaign_id) references public.campaigns(organization_id, client_id, id) on delete restrict,
  unique (organization_id, client_id, id)
);
create index content_by_campaign on public.content_items(organization_id, client_id, campaign_id);
create index content_calendar on public.content_items(organization_id, client_id, scheduled_at, id) where status = 'approved';
create index content_recent on public.content_items(organization_id, client_id, updated_at desc, id);
create index content_review on public.content_items(organization_id, client_id, updated_at desc, id) where status = 'internal_review';

create table public.content_revisions (
  organization_id uuid not null,
  client_id uuid not null,
  content_id uuid not null,
  revision integer not null,
  title text not null,
  brief text not null,
  scheduled_at timestamptz not null,
  actor_id uuid references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (organization_id, client_id, content_id, revision),
  foreign key (organization_id, client_id, content_id) references public.content_items(organization_id, client_id, id) on delete restrict
);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  content_id uuid not null,
  assignee_id uuid not null,
  title text not null check (length(btrim(title)) between 1 and 160),
  created_at timestamptz not null default now(),
  foreign key (organization_id, client_id, content_id) references public.content_items(organization_id, client_id, id) on delete restrict,
  foreign key (organization_id, assignee_id) references public.team_members(organization_id, id) on delete restrict
);
create index tasks_content on public.tasks(organization_id, client_id, content_id, created_at);
create index tasks_assignee on public.tasks(organization_id, assignee_id);

create table public.approvals (
  organization_id uuid not null,
  client_id uuid not null,
  content_id uuid not null,
  revision integer not null,
  decision public.content_status not null check (decision in ('approved','revision_required')),
  note text not null check (length(note) <= 1000),
  reviewer_id uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key (organization_id, client_id, content_id, revision),
  foreign key (organization_id, client_id, content_id, revision)
    references public.content_revisions(organization_id, client_id, content_id, revision) on delete restrict
);

create table public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  client_id uuid,
  actor_id uuid not null references auth.users(id) on delete restrict,
  entity_id uuid not null,
  event text not null,
  revision integer,
  created_at timestamptz not null default now(),
  foreign key (organization_id, client_id) references public.clients(organization_id, id) on delete restrict
);
create index activity_scope_recent on public.activity_logs(organization_id, client_id, created_at desc, id);

create function han_private.revise_content() returns trigger language plpgsql
set search_path = '' as $$
begin
  if (new.title, new.brief, new.scheduled_at) is distinct from (old.title, old.brief, old.scheduled_at) then
    new.revision := old.revision + 1;
    new.status := 'draft';
    new.updated_at := statement_timestamp();
  end if;
  return new;
end;
$$;
create trigger content_before_edit before update of title, brief, scheduled_at on public.content_items
for each row execute function han_private.revise_content();

create function han_private.record_content() returns trigger language plpgsql security definer
set search_path = '' as $$
declare
  action text;
begin
  if tg_op = 'INSERT' then
    action := 'content.created';
  elsif new.revision <> old.revision then
    action := 'content.revised';
  elsif new.status <> old.status then
    action := 'content.' || new.status::text;
  else
    return new;
  end if;
  if action in ('content.created','content.revised') then
    insert into public.content_revisions (organization_id,client_id,content_id,revision,title,brief,scheduled_at,actor_id)
    values (new.organization_id,new.client_id,new.id,new.revision,new.title,new.brief,new.scheduled_at,auth.uid());
  end if;
  if auth.uid() is not null then
    insert into public.activity_logs (organization_id,client_id,actor_id,entity_id,event,revision)
    values (new.organization_id,new.client_id,auth.uid(),new.id,action,new.revision);
  end if;
  return new;
end;
$$;
create trigger content_history after insert or update on public.content_items
for each row execute function han_private.record_content();

create function han_private.record_operation() returns trigger language plpgsql security definer
set search_path = '' as $$
declare
  scope_client uuid;
  action text;
begin
  if auth.uid() is null then return new; end if;
  case tg_table_name
    when 'clients' then scope_client := new.id; action := 'client.' || lower(tg_op);
    when 'team_members' then scope_client := null; action := 'team.added';
    when 'campaigns' then scope_client := new.client_id; action := 'campaign.' || lower(tg_op);
    when 'tasks' then scope_client := new.client_id; action := 'task.assigned';
    else raise exception 'Unrecognized audit source';
  end case;
  insert into public.activity_logs (organization_id,client_id,actor_id,entity_id,event)
  values (new.organization_id,scope_client,auth.uid(),new.id,action);
  return new;
end;
$$;
create trigger audit_clients after insert or update on public.clients for each row execute function han_private.record_operation();
create trigger audit_team after insert on public.team_members for each row execute function han_private.record_operation();
create trigger audit_campaigns after insert or update on public.campaigns for each row execute function han_private.record_operation();
create trigger audit_tasks after insert on public.tasks for each row execute function han_private.record_operation();

create function han_private.transition_content(item uuid, expected_revision integer,
  expected_status public.content_status, next_status public.content_status, review_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  current_item public.content_items%rowtype;
  allowed boolean;
begin
  select * into current_item from public.content_items c
  where c.id = item and han_private.can_access(c.organization_id, c.client_id)
  for update;
  if not found then raise exception 'Content unavailable' using errcode = '42501'; end if;
  if current_item.revision is distinct from expected_revision or current_item.status is distinct from expected_status then
    raise exception 'Content changed. Refresh and try again.' using errcode = '40001';
  end if;
  allowed := case current_item.status
    when 'draft' then next_status = 'planned'
    when 'planned' then next_status = 'in_production'
    when 'in_production' then next_status = 'internal_review'
    when 'internal_review' then next_status in ('approved','revision_required')
    else false
  end;
  if allowed is distinct from true then raise exception 'Invalid content transition' using errcode = '22023'; end if;
  if next_status in ('approved','revision_required') then
    if review_note is null or length(review_note) > 1000 or (next_status = 'revision_required' and btrim(review_note) = '') then
      raise exception 'Enter a revision note (up to 1000 characters)' using errcode = '22023';
    end if;
    insert into public.approvals (organization_id,client_id,content_id,revision,decision,note,reviewer_id)
    values (current_item.organization_id,current_item.client_id,item,current_item.revision,next_status,review_note,auth.uid());
  end if;
  update public.content_items set status = next_status, updated_at = statement_timestamp() where id = item;
end;
$$;
create function public.transition_content(item uuid, expected_revision integer,
  expected_status public.content_status, next_status public.content_status, review_note text)
returns void language sql security invoker set search_path = '' as $$
  select han_private.transition_content(item,expected_revision,expected_status,next_status,review_note);
$$;

revoke execute on function han_private.revise_content(), han_private.record_content(), han_private.record_operation(),
  han_private.transition_content(uuid,integer,public.content_status,public.content_status,text),
  public.transition_content(uuid,integer,public.content_status,public.content_status,text)
from public, anon, authenticated;
grant execute on function han_private.transition_content(uuid,integer,public.content_status,public.content_status,text),
  public.transition_content(uuid,integer,public.content_status,public.content_status,text) to authenticated;

alter table public.campaigns enable row level security;
alter table public.content_items enable row level security;
alter table public.content_revisions enable row level security;
alter table public.tasks enable row level security;
alter table public.approvals enable row level security;
alter table public.activity_logs enable row level security;
revoke all on public.campaigns, public.content_items, public.content_revisions, public.tasks, public.approvals, public.activity_logs from public, anon, authenticated;
grant select on public.campaigns, public.content_items, public.content_revisions, public.tasks, public.approvals, public.activity_logs to authenticated;
grant insert (organization_id,client_id,name), update (name) on public.campaigns to authenticated;
grant insert (organization_id,client_id,campaign_id,title,brief,scheduled_at), update (title,brief,scheduled_at) on public.content_items to authenticated;
grant insert (organization_id,client_id,content_id,assignee_id,title) on public.tasks to authenticated;

create policy campaigns_read on public.campaigns for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy campaigns_insert on public.campaigns for insert to authenticated with check (han_private.can_access(organization_id,client_id));
create policy campaigns_update on public.campaigns for update to authenticated using (han_private.can_access(organization_id,client_id)) with check (han_private.can_access(organization_id,client_id));
create policy content_read on public.content_items for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy content_insert on public.content_items for insert to authenticated with check (han_private.can_access(organization_id,client_id));
create policy content_update on public.content_items for update to authenticated using (han_private.can_access(organization_id,client_id)) with check (han_private.can_access(organization_id,client_id));
create policy revisions_read on public.content_revisions for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy tasks_read on public.tasks for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy tasks_insert on public.tasks for insert to authenticated with check (han_private.can_access(organization_id,client_id));
create policy approvals_read on public.approvals for select to authenticated using (han_private.can_access(organization_id,client_id));
create policy audit_read on public.activity_logs for select to authenticated
using (case when client_id is null then han_private.is_owner(organization_id) else han_private.can_access(organization_id,client_id) end);
