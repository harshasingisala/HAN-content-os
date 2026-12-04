create function han_private.analytics_collection_status(org uuid,client uuid,requested_job uuid)
returns table(status text,provider text,period_start date,period_end date,attempt_count integer,due_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select j.status,c.provider,d.period_start,d.period_end,j.attempt_count,j.due_at
  from han_jobs.jobs j join han_jobs.analytics_deliveries d on d.job_id=j.id
    join public.integration_connections c on c.id=j.connection_id
  where j.id=requested_job and j.kind='analytics.collect' and j.organization_id=org and j.client_id=client
    and han_private.can_access(org,client)
$$;
create function public.analytics_collection_status(org uuid,client uuid,requested_job uuid)
returns table(status text,provider text,period_start date,period_end date,attempt_count integer,due_at timestamptz)
language sql security invoker set search_path = '' as $$
  select * from han_private.analytics_collection_status(org,client,requested_job);
$$;
revoke execute on function han_private.analytics_collection_status(uuid,uuid,uuid),
  public.analytics_collection_status(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function han_private.analytics_collection_status(uuid,uuid,uuid),
  public.analytics_collection_status(uuid,uuid,uuid) to authenticated;
