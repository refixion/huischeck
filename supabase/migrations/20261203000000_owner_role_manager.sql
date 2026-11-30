-- De owner (fdst-thopi) test tussen rep en manager en moet daarbij altijd
-- owner blijven: de rol staat weer op manager, de owner-vlag blijft staan.
-- Het wisselen zelf gebeurt via /api/auth/role en is alleen voor is_owner.

update public.users
set role = 'manager',
    is_owner = true
where username = 'fdst-thopi';
