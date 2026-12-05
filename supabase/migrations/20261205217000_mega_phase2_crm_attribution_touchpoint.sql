-- Every authenticated lead created through CRM/manual/CSV workflows preserves
-- its first marketing touch. Signed website intake records its own signed touch.
create function han_private.capture_initial_lead_touchpoint()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.source <> 'website' then
    insert into public.lead_touchpoints(organization_id,client_id,lead_id,campaign_id,occurred_at,source,
      utm_source,utm_medium,utm_campaign,utm_term,utm_content,recorded_by)
    values(new.organization_id,new.client_id,new.id,new.campaign_id,new.created_at,new.source,
      new.utm_source,new.utm_medium,new.utm_campaign,new.utm_term,new.utm_content,auth.uid());
  end if;
  return new;
end;
$$;
revoke all on function han_private.capture_initial_lead_touchpoint() from public,anon,authenticated,service_role;
create trigger leads_capture_initial_touchpoint after insert on public.leads
  for each row execute function han_private.capture_initial_lead_touchpoint();
