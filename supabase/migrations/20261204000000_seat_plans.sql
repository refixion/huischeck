-- Team Pakketten op basis van actieve plekken in plaats van per gebruiker.
alter table public.companies
  add column if not exists plan_name text not null default 'Gratis - Partner',
  add column if not exists max_seats integer not null default 999,
  add column if not exists monthly_price numeric(10, 2) not null default 0,
  add column if not exists contact_email text not null default '',
  add column if not exists trial_ends_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'companies_plan_name_check') then
    alter table public.companies
      add constraint companies_plan_name_check
      check (plan_name in ('Gratis - Partner', 'Proefperiode', 'Starter 10', 'Groei 30', 'Scale 75'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'companies_max_seats_check') then
    alter table public.companies
      add constraint companies_max_seats_check
      check (max_seats between 1 and 999);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'companies_monthly_price_check') then
    alter table public.companies
      add constraint companies_monthly_price_check
      check (monthly_price >= 0);
  end if;
end
$$;

-- Bestaande partnerbedrijven houden onbeperkte plekken; de demo-tenant krijgt Groei 30.
update public.companies
set plan_name = 'Gratis - Partner', max_seats = 999, monthly_price = 0
where plan = 'free' and plan_name = 'Gratis - Partner' and prefix <> 'fdst';

update public.companies
set plan_name = 'Groei 30', max_seats = 30, monthly_price = 119
where prefix = 'fdst';


-- De oude plan-kolom blijft in lijn met het pakket.
update public.companies
set plan = 'paid'
where plan_name in ('Starter 10', 'Groei 30', 'Scale 75');
