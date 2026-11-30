-- Eén actief apparaat per account en B2B-aanvragen voor een proefperiode.
alter table public.users
  add column if not exists active_session_id uuid;

create table if not exists public.trial_requests (
  id uuid primary key default gen_random_uuid(),
  company_name text not null,
  registration text not null default '',
  contact_name text not null default '',
  email text not null,
  team_size text not null default '',
  status text not null default 'nieuw',
  created_at timestamptz not null default now()
);

create index if not exists trial_requests_created_idx
  on public.trial_requests (created_at desc);

alter table public.trial_requests enable row level security;
grant all on public.trial_requests to service_role;
