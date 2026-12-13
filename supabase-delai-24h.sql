-- ============================================================
--  CAR RAPID RIDE — Reservation au plus tard 24 h avant le depart
--  A coller dans Supabase : SQL Editor > New query > Run
--
--  Refuse toute nouvelle reservation 'en_attente' (donc venant du site)
--  dont le depart est dans moins de 24 h. Les departs sont a 9h (Matin)
--  et 14h (Apres-midi), heure de Dakar.
--  Une reservation saisie a la main avec le statut 'paye' reste possible.
-- ============================================================
create or replace function public.check_delai_24h()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  depart timestamptz;
begin
  if new.statut is distinct from 'en_attente' then
    return new;
  end if;
  depart := (new.date + case when new.creneau = 'Matin'
                             then time '09:00' else time '14:00' end)
            at time zone 'Africa/Dakar';
  if depart < now() + interval '24 hours' then
    raise exception 'Reservation fermee : moins de 24 h avant le depart';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_check_delai_24h on public.reservations;
create trigger trg_check_delai_24h
  before insert on public.reservations
  for each row execute function public.check_delai_24h();

-- Pour annuler : drop trigger trg_check_delai_24h on public.reservations;
