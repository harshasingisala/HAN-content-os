create schema han_private;
revoke all on schema han_private from public;
grant usage on schema han_private to authenticated;

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120)
);

create table public.admin_memberships (
  organization_id uuid not null references public.organizations(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  role text not null check (role in ('owner', 'admin')),
  active boolean not null default true,
  primary key (organization_id, user_id)
);
create index admin_memberships_by_user on public.admin_memberships(user_id, organization_id) where active;

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  name text not null check (length(btrim(name)) between 1 and 120),
  timezone text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index clients_unique_name on public.clients(organization_id, lower(btrim(name)));

create table public.admin_client_access (
  organization_id uuid not null,
  client_id uuid not null,
  user_id uuid not null,
  primary key (organization_id, user_id, client_id),
  foreign key (organization_id, user_id) references public.admin_memberships(organization_id, user_id) on delete restrict,
  foreign key (organization_id, client_id) references public.clients(organization_id, id) on delete restrict
);
create index admin_client_access_by_client on public.admin_client_access(organization_id, client_id);

create table public.team_members (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  name text not null check (length(btrim(name)) between 1 and 120),
  unique (organization_id, id)
);

create function han_private.is_member(org uuid) returns boolean language sql stable
security invoker set search_path = '' as $$
  select exists (select 1 from public.admin_memberships m
    where m.organization_id = org and m.user_id = (select auth.uid()) and m.active);
$$;

create function han_private.is_owner(org uuid) returns boolean language sql stable
security invoker set search_path = '' as $$
  select exists (select 1 from public.admin_memberships m
    where m.organization_id = org and m.user_id = (select auth.uid()) and m.active and m.role = 'owner');
$$;

create function han_private.can_access(org uuid, client uuid) returns boolean language sql stable
security invoker set search_path = '' as $$
  select han_private.is_owner(org) or (
    han_private.is_member(org) and exists (select 1 from public.admin_client_access a
      where a.organization_id = org and a.client_id = client and a.user_id = (select auth.uid()))
  );
$$;

revoke execute on function han_private.is_member(uuid), han_private.is_owner(uuid), han_private.can_access(uuid,uuid) from public, anon;
grant execute on function han_private.is_member(uuid), han_private.is_owner(uuid), han_private.can_access(uuid,uuid) to authenticated;

create function han_private.validate_timezone() returns trigger language plpgsql
set search_path = '' as $$
begin
  if new.timezone <> 'UTC' and (
    new.timezone not like '%/%' or new.timezone ~ '^(posix|right)/' or
    not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone)
  ) then
    raise exception 'Use a valid IANA timezone' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger clients_validate_timezone before insert or update of timezone on public.clients
for each row execute function han_private.validate_timezone();

alter table public.organizations enable row level security;
alter table public.admin_memberships enable row level security;
alter table public.clients enable row level security;
alter table public.admin_client_access enable row level security;
alter table public.team_members enable row level security;
revoke all on public.organizations, public.admin_memberships, public.clients, public.admin_client_access, public.team_members from public, anon, authenticated;
grant select on public.organizations, public.admin_memberships, public.clients, public.admin_client_access, public.team_members to authenticated;
grant insert (organization_id, name, timezone), update (name, timezone) on public.clients to authenticated;
grant insert (organization_id, name) on public.team_members to authenticated;

create policy memberships_read_self on public.admin_memberships for select to authenticated
using (user_id = (select auth.uid()) and active);
create policy client_access_read_self on public.admin_client_access for select to authenticated
using (user_id = (select auth.uid()) and han_private.is_member(organization_id));
create policy organizations_read on public.organizations for select to authenticated
using (han_private.is_member(id));
create policy clients_read on public.clients for select to authenticated
using (han_private.can_access(organization_id, id));
create policy clients_create on public.clients for insert to authenticated
with check (han_private.is_owner(organization_id));
create policy clients_update on public.clients for update to authenticated
using (han_private.is_owner(organization_id)) with check (han_private.is_owner(organization_id));
create policy team_read on public.team_members for select to authenticated
using (han_private.is_member(organization_id));
create policy team_create on public.team_members for insert to authenticated
with check (han_private.is_owner(organization_id));
