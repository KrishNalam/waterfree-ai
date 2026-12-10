-- Run cap + stale-run cleanup. Keepalive inserts via REST (not request_run), so the cap only gates users.
do $$
declare d text := pg_get_functiondef('public.request_run'::regproc);
begin
  if d not like '%Too many simulations%' then
    d := replace(d, E'  if v_n < 1 or v_n > 3 then',
      E'  if (select count(*) from public.runs where status in (''running'', ''requested'')) >= 6 then\n    raise exception ''Too many simulations running, try again in a minute'' using errcode = ''54000'';\n  end if;\n  if v_n < 1 or v_n > 3 then');
    execute d;
  end if;
end $$;

create or replace function public.stop_stale_runs() returns int
language sql security definer set search_path = '' as $$
  with s as (
    update public.runs r set status = 'stopped', finished_at = now()
     where r.status in ('running', 'requested')
       and coalesce((select max(received_at) from public.readings x where x.run_id = r.id), r.started_at, r.created_at)
           < now() - interval '5 minutes'
    returning 1)
  select count(*)::int from s
$$;
revoke all on function public.stop_stale_runs() from public, anon, authenticated;

create extension if not exists pg_cron;
select cron.unschedule('stop-stale-runs') where exists (select 1 from cron.job where jobname = 'stop-stale-runs');
select cron.schedule('stop-stale-runs', '*/5 * * * *', 'select public.stop_stale_runs()');
