-- Bèta-aanvragen van testteams en feedback uit de app.
alter table public.trial_requests
  add column if not exists phone text not null default '',
  add column if not exists region text not null default '',
  add column if not exists note text not null default '',
  add column if not exists runners_count integer;

create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies (id) on delete set null,
  tenant_prefix text not null default '',
  username text not null default '',
  category text not null default 'idee',
  message text not null,
  current_address text not null default '',
  status text not null default 'nieuw',
  created_at timestamptz not null default now()
);

create index if not exists feedback_created_idx
  on public.feedback (created_at desc);

create index if not exists feedback_company_idx
  on public.feedback (company_id);

alter table public.feedback enable row level security;
grant all on public.feedback to service_role;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'feedback_category_check') then
    alter table public.feedback
      add constraint feedback_category_check
      check (category in ('kaart-gps', 'energielabel-woz', 'gemeenteregels', 'idee', 'overig'));
  end if;
end
$$;
