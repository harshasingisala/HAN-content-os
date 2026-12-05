create function public.publication_delivery_history(org uuid,client uuid)
returns table(publication_id uuid,publication_status text,scheduled_at timestamptz,account_name text,platform text,
  job_status text,attempt_count integer,max_attempts integer,next_attempt_at timestamptz,attempt_number integer,
  attempt_outcome text,result_code text,attempt_started_at timestamptz,attempt_finished_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not han_private.can_access(org,client) then
    raise exception 'Client access required' using errcode='42501';
  end if;
  return query
  with selected as (
    select p.id,p.status,p.scheduled_at,p.account_id,p.organization_id,p.client_id
    from public.publications p
    where p.organization_id=org and p.client_id=client and p.mode='automatic'
    order by p.scheduled_at desc,p.id
    limit 200
  )
  select p.id,p.status,p.scheduled_at,a.name,a.platform,j.status,j.attempt_count,j.max_attempts,j.due_at,
    x.attempt,x.outcome,x.result_code,x.started_at,x.finished_at
  from selected p
    join public.social_accounts a on a.id=p.account_id and a.organization_id=p.organization_id and a.client_id=p.client_id
    left join han_jobs.social_deliveries d on d.publication_id=p.id
    left join han_jobs.jobs j on j.id=d.job_id and j.organization_id=p.organization_id and j.client_id=p.client_id
    left join han_jobs.attempts x on x.job_id=j.id
  order by p.scheduled_at desc,p.id,x.attempt desc nulls last;
end;
$$;

revoke all on function public.publication_delivery_history(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.publication_delivery_history(uuid,uuid) to authenticated;
