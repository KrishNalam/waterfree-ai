-- T008: core schema (ARCH "Data model", EXACT). pg_cron is added by T009.
create table sites (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null, name text not null, lat double precision not null, lon double precision not null,
  heating_setpoint_c real not null default 18, band_low_c real not null default 16,
  band_high_c real not null default 28, vent_setpoint_c real not null default 26,
  gh_floor_m2 real not null default 4000, created_at timestamptz not null default now());

create table site_members (site_id uuid references sites on delete cascade, user_id uuid references auth.users on delete cascade,
  role text not null default 'operator' check (role in ('operator','viewer')), primary key (site_id, user_id));

create table site_device_keys (id bigint generated always as identity primary key,
  site_id uuid not null references sites on delete cascade, key_sha256 text unique not null,  -- hex sha256 of plaintext
  label text not null default 'default', created_at timestamptz not null default now(), revoked_at timestamptz);

create table scenarios (key text primary key, name text not null, location_name text not null,
  lat double precision not null, lon double precision not null, start_date date not null, end_date date not null,
  definition jsonb not null);   -- Scenario.to_dict()

create table runs (
  id uuid primary key default gen_random_uuid(), site_id uuid not null references sites on delete cascade,
  scenario_key text not null references scenarios, controller text not null check (controller in ('none','rule')),
  seed int not null, speed real not null default 24 check (speed > 0), mode text not null default 'live' check (mode in ('live')),
  status text not null default 'requested' check (status in ('requested','running','stopped','finished','failed')),
  compare_group uuid, sim_start timestamptz, constants jsonb not null default '{}', site_config jsonb not null default '{}',
  requested_by uuid references auth.users, created_at timestamptz not null default now(),
  started_at timestamptz, finished_at timestamptz, error text);   -- error: set by runner when status='failed' (e.g. weather fetch failed)
create index on runs (site_id, created_at desc); create index on runs (compare_group);

create table readings (
  run_id uuid not null references runs on delete cascade, site_id uuid not null references sites on delete cascade,
  sim_time timestamptz not null, received_at timestamptz not null default now(),
  it_kw real not null, inference_kw real not null, training_kw real not null,
  q_gh_kw real not null, q_dry_kw real not null, q_tower_kw real not null,
  q_backup_kw real not null, q_sun_kw real not null, q_vent_kw real not null,
  gh_temp_c real, t_out_c real not null, sw_wm2 real not null, vent_frac real not null,
  gh_pump_ok boolean not null, jobs_running int not null, jobs_waiting int not null,
  applied_command_id bigint, faults_active text[] not null default '{}',
  it_kwh_cum double precision not null, gh_kwh_cum double precision not null, dry_kwh_cum double precision not null,
  tower_kwh_cum double precision not null, backup_heat_kwh_cum double precision not null,
  gas_kwh_cum double precision not null, water_l_cum double precision not null,
  gh_pump_kwh_cum double precision not null, dry_fan_kwh_cum double precision not null,
  tower_fan_kwh_cum double precision not null, comfort_min_cum int not null, minutes_cum int not null,
  primary key (run_id, sim_time));                       -- idempotency key (SPEC)
create index on readings (site_id, sim_time); create index on readings (received_at);
create index readings_valid_temp on readings (run_id, sim_time) where gh_temp_c is not null;

create table commands (id bigint generated always as identity primary key,
  run_id uuid not null references runs on delete cascade, site_id uuid not null references sites on delete cascade,
  effective_sim_time timestamptz not null, controller text not null,
  gh_max_kw real not null check (gh_max_kw >= 0), dry_max_kw real not null check (dry_max_kw >= 0),
  vent_frac real not null check (vent_frac between 0 and 1), defer_training boolean not null,
  safe_mode boolean not null, reason text not null check (length(btrim(reason)) > 0),   -- AC9
  reason_codes text[] not null, created_at timestamptz not null default now());
create index on commands (run_id, effective_sim_time desc);

create table decisions (id bigint generated always as identity primary key,
  run_id uuid not null references runs on delete cascade, site_id uuid not null references sites on delete cascade,
  sim_time timestamptz not null, controller text not null, command_id bigint references commands,
  command_changed boolean not null, stale boolean not null, inputs jsonb not null,
  reason text not null, created_at timestamptz not null default now(), unique (run_id, sim_time));

create table faults (id bigint generated always as identity primary key,
  run_id uuid not null references runs on delete cascade, site_id uuid not null references sites on delete cascade,
  kind text not null check (kind in ('pump_failure','sensor_dropout')),
  created_by uuid references auth.users, created_at timestamptz not null default now(), cleared_at timestamptz);
create unique index faults_one_active on faults (run_id, kind) where cleared_at is null;

create table alerts (id bigint generated always as identity primary key,
  run_id uuid not null references runs on delete cascade, site_id uuid not null references sites on delete cascade,
  kind text not null check (kind in ('gh_out_of_band','fault_active','sensor_stale')),
  severity text not null check (severity in ('warning','critical')), message text not null,
  source text not null check (source in ('db','controller')),
  opened_sim_time timestamptz not null, resolved_sim_time timestamptz, created_at timestamptz not null default now());
create unique index alerts_one_open on alerts (run_id, kind) where resolved_sim_time is null;

create table readings_hourly (run_id uuid references runs on delete cascade, site_id uuid not null references sites on delete cascade,
  hour timestamptz not null, n int not null,
  it_kw_avg real, q_gh_kw_avg real, q_dry_kw_avg real, q_tower_kw_avg real, q_backup_kw_avg real,
  gh_temp_c_avg real, gh_temp_c_min real, gh_temp_c_max real, t_out_c_avg real, sw_wm2_avg real,
  water_l double precision, gas_kwh double precision,      -- delta of cum meters within the hour
  updated_at timestamptz not null default now(), primary key (run_id, hour));

create table rollup_state (id int primary key default 1 check (id = 1), last_received_at timestamptz not null default 'epoch');

alter publication supabase_realtime add table runs, readings, decisions, commands, faults, alerts;
