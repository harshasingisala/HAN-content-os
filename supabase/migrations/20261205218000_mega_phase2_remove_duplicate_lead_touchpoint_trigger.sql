-- Revenue attribution already records initial CRM/CSV touchpoints in
-- han_private.crm_create_lead. Remove the redundant audit trigger.
drop trigger if exists leads_capture_initial_touchpoint on public.leads;
drop function if exists han_private.capture_initial_lead_touchpoint();
