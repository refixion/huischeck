-- Werkgebieden in plaats van provincies, en meerdere vestigingen per prefix.
-- Een prefix is een loginprefix, geen unieke tenant: Fieldstars Alkmaar en
-- Fieldstars Haarlem mogen allebei 'fdst' gebruiken.

do $$
declare constraint_name text;
begin
  select con.conname into constraint_name
  from pg_constraint con
  join pg_class rel on rel.oid = con.conrelid
  join pg_namespace nsp on nsp.oid = rel.relnamespace
  where nsp.nspname = 'public'
    and rel.relname = 'companies'
    and con.contype = 'u'
    and pg_get_constraintdef(con.oid) = 'UNIQUE (prefix)'
  limit 1;

  if constraint_name is not null then
    execute format('alter table public.companies drop constraint %I', constraint_name);
  end if;
end
$$;

drop index if exists public.companies_prefix_key;

create index if not exists companies_prefix_idx
  on public.companies (prefix);

alter table public.companies
  add column if not exists regions text[] not null default '{}';

-- De bestaande demo-tenant krijgt meteen een werkgebied.
update public.companies
set regions = array['Alkmaar & Dijk en Waard']
where prefix = 'fdst' and (regions is null or cardinality(regions) = 0);
