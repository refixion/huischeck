-- Teamprofielen: code, voor- en achternaam en een losse owner-vlag.
-- De rol (rep/manager) staat voortaan los van het owner-zijn, zodat de
-- owner in de teamlijst gewoon van rol kan wisselen.

alter table public.users
  add column if not exists code text,
  add column if not exists first_name text not null default '',
  add column if not exists last_name text not null default '',
  add column if not exists is_owner boolean not null default false;

-- Gebruikerscode is het deel achter de bedrijfsprefix in de gebruikersnaam.
update public.users
set code = substring(username from position('-' in username) + 1)
where (code is null or code = '')
  and position('-' in username) > 1;

update public.users
set first_name = initcap(replace(code, '-', ' '))
where first_name = '' and code is not null and code <> '';

-- De bestaande owner-rol wordt een gewone rol plus een stille owner-vlag.
update public.users
set is_owner = true
where role = 'owner' or username = 'fdst-thopi';

update public.users
set role = 'manager'
where role = 'owner';

update public.users
set first_name = 'Thomas', last_name = 'Prins'
where username = 'fdst-thopi';

create index if not exists users_company_code_idx
  on public.users (company_id, lower(code));

-- Bezoeken komen alleen nog uit opgeslagen dagblokken; de oude automatische
-- bezoeklog wordt niet meer gelezen.
comment on table public.visits is
  'Legacy automatische bezoeklog. Wordt sinds de dagblok-planning niet meer gevuld of gelezen.';
