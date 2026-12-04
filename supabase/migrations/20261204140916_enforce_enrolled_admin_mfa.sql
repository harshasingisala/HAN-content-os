create function han_private.session_meets_mfa() returns boolean language sql stable
security definer set search_path = '' as $$
  select auth.uid() is not null and (
    (auth.jwt()->>'aal') = 'aal2' or not exists (
      select 1 from auth.mfa_factors where user_id = (select auth.uid()) and status = 'verified'
    )
  );
$$;
revoke execute on function han_private.session_meets_mfa() from public, anon, authenticated;
grant execute on function han_private.session_meets_mfa() to authenticated;

create or replace function han_private.is_member(org uuid) returns boolean language sql stable
security invoker set search_path = '' as $$
  select (select han_private.session_meets_mfa()) and exists (select 1 from public.admin_memberships m
    where m.organization_id = org and m.user_id = (select auth.uid()) and m.active);
$$;
create or replace function han_private.is_owner(org uuid) returns boolean language sql stable
security invoker set search_path = '' as $$
  select (select han_private.session_meets_mfa()) and exists (select 1 from public.admin_memberships m
    where m.organization_id = org and m.user_id = (select auth.uid()) and m.active and m.role = 'owner');
$$;

alter policy memberships_read_self on public.admin_memberships
using (user_id = (select auth.uid()) and active and (select han_private.session_meets_mfa()));
revoke execute on function han_private.validate_timezone() from public, anon, authenticated;
