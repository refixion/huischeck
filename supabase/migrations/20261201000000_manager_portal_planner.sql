alter table public.municipal_rules
  add column if not exists red_labels text[] not null default '{}',
  add column if not exists max_woz_action text not null default 'red' check (max_woz_action in ('red', 'yellow')),
  add column if not exists custom_rules jsonb not null default '[]'::jsonb;

alter table public.users
  add column if not exists assigned_blocks_count integer not null default 0,
  add column if not exists streak_days integer not null default 0;

create table if not exists public.planning_blocks (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  created_by uuid references public.users(id) on delete set null,
  location_name text not null,
  location_type text not null check (location_type in ('woonplaats', 'wijk', 'gemeente')),
  map_region text not null,
  municipality text not null default '',
  block_date date not null,
  period text not null check (period in ('morning', 'afternoon', 'full_day')),
  created_at timestamptz not null default now()
);

create index if not exists planning_blocks_company_date_idx
  on public.planning_blocks (company_id, block_date);

create table if not exists public.planning_block_assignments (
  id uuid primary key default gen_random_uuid(),
  block_id uuid not null references public.planning_blocks(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  assigned_at timestamptz not null default now(),
  unique (block_id, user_id)
);

create index if not exists planning_assignments_user_idx
  on public.planning_block_assignments (user_id);

alter table public.planning_blocks enable row level security;
alter table public.planning_block_assignments enable row level security;
grant all on public.planning_blocks, public.planning_block_assignments to service_role;

create or replace function public.refresh_user_block_stats(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_streak integer;
begin
  select count(*)::integer into v_count
  from public.planning_block_assignments
  where user_id = p_user_id;

  with dates as (
    select distinct b.block_date
    from public.planning_block_assignments a
    join public.planning_blocks b on b.id = a.block_id
    where a.user_id = p_user_id and b.block_date <= current_date
  ), numbered as (
    select block_date,
      block_date - row_number() over (order by block_date)::integer as group_key
    from dates
  ), latest as (
    select group_key, max(block_date) as latest_date
    from numbered
    group by group_key
    order by max(block_date) desc
    limit 1
  )
  select count(*)::integer into v_streak
  from numbered n
  join latest l using (group_key)
  where l.latest_date >= current_date - 1;

  update public.users
  set assigned_blocks_count = v_count,
      streak_days = coalesce(v_streak, 0)
  where id = p_user_id;
end;
$$;

create or replace function public.sync_user_block_stats_trigger()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform public.refresh_user_block_stats(old.user_id);
    return old;
  end if;
  perform public.refresh_user_block_stats(new.user_id);
  return new;
end;
$$;

create trigger planning_assignment_stats_after_change
  after insert or delete on public.planning_block_assignments
  for each row execute function public.sync_user_block_stats_trigger();

revoke all on function public.refresh_user_block_stats(uuid) from public;
revoke all on function public.sync_user_block_stats_trigger() from public;
grant execute on function public.refresh_user_block_stats(uuid) to service_role;

do $$
declare
  member record;
begin
  for member in select id from public.users loop
    perform public.refresh_user_block_stats(member.id);
  end loop;
end;
$$;
