create table public.campaign_tracking_links (
  id uuid primary key,
  organization_id uuid not null,
  client_id uuid not null,
  campaign_id uuid not null,
  slug text not null unique check (slug ~ '^[A-Za-z0-9_-]{18,32}$'),
  label text not null check(length(btrim(label)) between 1 and 100),
  channel text not null check(channel in ('qr','whatsapp','social','email','other')),
  destination_url text not null check(length(destination_url)<=2048 and destination_url like 'https://%'
    and destination_url !~ '^https://[^/]*@' and destination_url !~ '#'),
  status text not null default 'active' check(status in ('active','paused')),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_clicked_at timestamptz,
  unique(organization_id,client_id,id),
  foreign key(organization_id,client_id) references public.clients(organization_id,id) on delete restrict,
  foreign key(organization_id,client_id,campaign_id) references public.campaigns(organization_id,client_id,id) on delete restrict
);
create index campaign_tracking_links_scope on public.campaign_tracking_links(organization_id,client_id,campaign_id,created_at desc);
alter table public.campaign_tracking_links enable row level security;
revoke all on public.campaign_tracking_links from public,anon,authenticated,service_role;
grant select on public.campaign_tracking_links to authenticated;
create policy campaign_tracking_links_read on public.campaign_tracking_links for select to authenticated
  using(han_private.can_access(organization_id,client_id));

create table public.campaign_link_daily_visits (
  organization_id uuid not null,
  client_id uuid not null,
  link_id uuid not null,
  visit_day date not null,
  visit_count bigint not null default 0 check(visit_count>=0),
  updated_at timestamptz not null default now(),
  primary key(link_id,visit_day),
  foreign key(organization_id,client_id,link_id) references public.campaign_tracking_links(organization_id,client_id,id) on delete restrict
);
alter table public.campaign_link_daily_visits enable row level security;
revoke all on public.campaign_link_daily_visits from public,anon,authenticated,service_role;
grant select on public.campaign_link_daily_visits to authenticated;
create policy campaign_link_daily_visits_read on public.campaign_link_daily_visits for select to authenticated
  using(han_private.can_access(organization_id,client_id));

create function han_private.create_campaign_tracking_link(org uuid,client uuid,link_id uuid,slug_value text,campaign uuid,
  link_label text,selected_channel text,target_url text)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if slug_value !~ '^[A-Za-z0-9_-]{18,32}$' or length(btrim(link_label)) not between 1 and 100
    or selected_channel not in ('qr','whatsapp','social','email','other') or length(target_url) not between 12 and 2048
    or target_url !~ '^https://' or target_url !~ '^https://[^/]*@' or target_url ~ '#' or not exists(
      select 1 from public.campaigns c where c.id=campaign and c.organization_id=org and c.client_id=client)
    then raise exception 'Tracking link configuration is invalid' using errcode='22023'; end if;
  insert into public.campaign_tracking_links(id,organization_id,client_id,campaign_id,slug,label,channel,destination_url,created_by)
    values(link_id,org,client,campaign,slug_value,btrim(link_label),selected_channel,target_url,auth.uid());
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),link_id,'crm.campaign_link_created');
  return link_id;
end;
$$;
create function public.create_campaign_tracking_link(org uuid,client uuid,link_id uuid,slug_value text,campaign uuid,
  link_label text,selected_channel text,target_url text)
returns uuid language sql security invoker set search_path = '' as $$
  select han_private.create_campaign_tracking_link(org,client,link_id,slug_value,campaign,link_label,selected_channel,target_url);
$$;
create function han_private.set_campaign_tracking_link(org uuid,client uuid,link_id uuid,selected_status text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not han_private.can_access(org,client) then raise exception 'Client access required' using errcode='42501'; end if;
  if selected_status not in ('active','paused') then raise exception 'Invalid tracking link status' using errcode='22023'; end if;
  update public.campaign_tracking_links set status=selected_status,updated_at=pg_catalog.clock_timestamp()
    where id=link_id and organization_id=org and client_id=client;
  if not found then raise exception 'Tracking link unavailable' using errcode='42501'; end if;
  insert into public.activity_logs(organization_id,client_id,actor_id,entity_id,event)
    values(org,client,auth.uid(),link_id,'crm.campaign_link_'||selected_status);
end;
$$;
create function public.set_campaign_tracking_link(org uuid,client uuid,link_id uuid,selected_status text)
returns void language sql security invoker set search_path = '' as $$
  select han_private.set_campaign_tracking_link(org,client,link_id,selected_status);
$$;

create function public.record_campaign_link_visit(p_slug text)
returns text language plpgsql security definer set search_path = '' as $$
declare selected public.campaign_tracking_links;
begin
  if p_slug !~ '^[A-Za-z0-9_-]{18,32}$' then raise exception 'Tracking link is unavailable' using errcode='P0002'; end if;
  select * into selected from public.campaign_tracking_links l where l.slug=p_slug and l.status='active';
  if not found then raise exception 'Tracking link is unavailable' using errcode='P0002'; end if;
  insert into public.campaign_link_daily_visits(organization_id,client_id,link_id,visit_day,visit_count)
    values(selected.organization_id,selected.client_id,selected.id,(pg_catalog.clock_timestamp() at time zone 'UTC')::date,1)
    on conflict(link_id,visit_day) do update set visit_count=public.campaign_link_daily_visits.visit_count+1,
      updated_at=pg_catalog.clock_timestamp();
  update public.campaign_tracking_links set last_clicked_at=pg_catalog.clock_timestamp() where id=selected.id;
  return selected.destination_url;
end;
$$;

revoke all on function han_private.create_campaign_tracking_link(uuid,uuid,uuid,text,uuid,text,text,text),
  public.create_campaign_tracking_link(uuid,uuid,uuid,text,uuid,text,text,text),han_private.set_campaign_tracking_link(uuid,uuid,uuid,text),
  public.set_campaign_tracking_link(uuid,uuid,uuid,text),public.record_campaign_link_visit(text)
  from public,anon,authenticated,service_role;
grant execute on function han_private.create_campaign_tracking_link(uuid,uuid,uuid,text,uuid,text,text,text),
  public.create_campaign_tracking_link(uuid,uuid,uuid,text,uuid,text,text,text),han_private.set_campaign_tracking_link(uuid,uuid,uuid,text),
  public.set_campaign_tracking_link(uuid,uuid,uuid,text) to authenticated;
grant execute on function public.record_campaign_link_visit(text) to anon,authenticated;
