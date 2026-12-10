-- T032: observed hourly weather per scenario + per-run forecast issues; forecast_at() (M2 forecast honesty).
create table public.weather_hourly (
  scenario_key text not null references public.scenarios on delete cascade,
  time timestamptz not null,
  temp_c real not null,
  sw_wm2 real not null,
  primary key (scenario_key, time));

create table public.weather_forecasts (
  run_id uuid not null references public.runs on delete cascade,
  site_id uuid not null references public.sites on delete cascade,
  issued_at timestamptz not null,
  valid_time timestamptz not null,
  lead_h smallint not null check (lead_h between 0 and 48),
  temp_c real not null,
  sw_wm2 real not null check (sw_wm2 >= 0),
  primary key (run_id, issued_at, valid_time));

-- forecast_at: newest issue with issued_at <= p_at is a cheap range scan on this index
create index weather_forecasts_run_issued_idx on public.weather_forecasts (run_id, issued_at desc, valid_time);

alter table public.weather_hourly enable row level security;
alter table public.weather_forecasts enable row level security;

-- scenario RLS applies through the subquery (a custom scenario of another site stays invisible)
create policy weather_hourly_select on public.weather_hourly for select to authenticated
  using (exists (select 1 from public.scenarios s where s.key = scenario_key));
create policy weather_forecasts_select on public.weather_forecasts for select to authenticated
  using (public.is_site_member(site_id));
-- no write policies: the runner writes as postgres / service role.

revoke all on public.weather_hourly, public.weather_forecasts from anon;
revoke insert, update, delete, truncate, references, trigger on public.weather_hourly, public.weather_forecasts from authenticated;

create function public.forecast_at(p_run uuid, p_at timestamptz)
  returns setof public.weather_forecasts
  language sql stable security invoker set search_path = ''
as $$
  select f.* from public.weather_forecasts f
  where f.run_id = p_run
    and f.issued_at = (select max(g.issued_at) from public.weather_forecasts g
                       where g.run_id = p_run and g.issued_at <= p_at)
  order by f.valid_time;
$$;
revoke all on function public.forecast_at(uuid, timestamptz) from public, anon;
grant execute on function public.forecast_at(uuid, timestamptz) to authenticated, service_role;
