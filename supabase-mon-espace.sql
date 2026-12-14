-- ============================================================
--  CAR RAPID RIDE — "Mon espace" : profils clients et regles d'acces
--  A coller EN ENTIER dans Supabase : SQL Editor > New query > Run
--
--  Regles :
--   1. Un visiteur sans compte ne lit aucune table ci-dessous.
--   2. Un client connecte ne lit AUCUNE table directement. Il passe par
--      deux fonctions qui ne traitent que son compte et les reservations
--      faites avec SON e-mail, verifie par le code recu.
--   3. Seul l'administrateur (est_admin) lit reservations, profils, notes,
--      codes promo, partenaires et fermetures.
--
--  Le script se controle lui-meme a la fin : si une regle ne tient pas, il
--  affiche une erreur et RIEN n'est modifie. Il peut etre relance.
-- ============================================================
begin;

-- 1) Profils ------------------------------------------------------------
create table if not exists public.clients_profils (
  user_id  uuid primary key references auth.users (id) on delete cascade,
  email    text not null,
  nom      text not null default '' check (char_length(nom) <= 120),
  tel      text not null default '' check (char_length(tel) <= 40),
  langue   text not null default 'fr' check (langue in ('fr', 'en')),
  cree_le  timestamptz not null default now(),
  maj_le   timestamptz not null default now()
);

-- 2) Notes privees de l'onglet "Clients" (identique a supabase-clients.sql) --
create table if not exists public.clients_notes (
  cle     text primary key,
  note    text not null check (char_length(note) <= 2000),
  maj_le  timestamptz not null default now()
);

alter table public.clients_profils enable row level security;
alter table public.clients_notes   enable row level security;
revoke all on public.clients_profils, public.clients_notes from anon, authenticated;
grant select on public.clients_profils to authenticated;
grant select, insert, update, delete on public.clients_notes to authenticated;

drop policy if exists "clients_profils_admin" on public.clients_profils;
create policy "clients_profils_admin" on public.clients_profils
  for select to authenticated using (public.est_admin());

drop policy if exists "clients_notes_admin" on public.clients_notes;
create policy "clients_notes_admin" on public.clients_notes
  for all to authenticated
  using (public.est_admin()) with check (public.est_admin());

-- 3) Verrou administrateur ----------------------------------------------
--    Regle "restrictive" : elle s'ajoute a TOUTES les regles existantes,
--    meme trop larges. Un compte connecte non admin ne voit plus rien.
do $$
declare t text;
begin
  foreach t in array array['reservations', 'promo_codes', 'fermetures',
                           'partenaires', 'clients_profils', 'clients_notes'] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('drop policy if exists "verrou_admin" on public.%I', t);
      execute format('create policy "verrou_admin" on public.%I as restrictive '
        'for all to authenticated using (public.est_admin()) with check (public.est_admin())', t);
    end if;
  end loop;
end $$;

-- 4) Ce que le client peut faire ----------------------------------------
create index if not exists idx_resa_email
  on public.reservations (lower(btrim(email)));

-- Lire SON profil et SES reservations (payees ou annulees).
create or replace function public.mon_espace()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_email text;
begin
  select lower(btrim(u.email)) into v_email
    from auth.users u
    where u.id = auth.uid() and u.email_confirmed_at is not null;
  if coalesce(v_email, '') = '' then
    raise exception 'Connexion requise' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'email', v_email,
    'profil', (select jsonb_build_object('nom', p.nom, 'tel', p.tel, 'langue', p.langue)
                 from public.clients_profils p where p.user_id = auth.uid()),
    'reservations', coalesce((
      select jsonb_agg(jsonb_build_object(
               'ref', r.ref, 'date', r.date, 'creneau', r.creneau,
               'adultes', r.adultes, 'enfants', r.enfants,
               'montant', r.montant, 'statut', r.statut, 'nom', r.nom, 'tel', r.tel)
             order by r.date desc, r.creneau desc)
        from public.reservations r
        where lower(btrim(r.email)) = v_email
          and r.statut in ('paye', 'annule')), '[]'::jsonb));
end;
$$;

-- Enregistrer SON profil. L'e-mail vient du compte, jamais de la page.
create or replace function public.enregistrer_profil(p_nom text, p_tel text, p_langue text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text;
begin
  select lower(btrim(u.email)) into v_email
    from auth.users u
    where u.id = auth.uid() and u.email_confirmed_at is not null;
  if coalesce(v_email, '') = '' then
    raise exception 'Connexion requise' using errcode = '42501';
  end if;
  insert into public.clients_profils as p (user_id, email, nom, tel, langue)
  values (auth.uid(), v_email, left(btrim(coalesce(p_nom, '')), 120),
          left(btrim(coalesce(p_tel, '')), 40),
          case when p_langue = 'en' then 'en' else 'fr' end)
  on conflict (user_id) do update
    set email = excluded.email, nom = excluded.nom, tel = excluded.tel,
        langue = excluded.langue, maj_le = now();
end;
$$;

revoke all on function public.mon_espace() from public, anon;
revoke all on function public.enregistrer_profil(text, text, text) from public, anon;
grant execute on function public.mon_espace() to authenticated;
grant execute on function public.enregistrer_profil(text, text, text) to authenticated;

-- 5) Controle automatique -----------------------------------------------
do $$
declare
  t text; n bigint; u record; admins int := 0; trop text := '';
  proteges text[] := array['reservations', 'promo_codes', 'fermetures',
                           'partenaires', 'clients_profils', 'clients_notes'];
begin
  -- a) tables ouvertes a tout compte connecte, hors tables protegees
  select string_agg(distinct c.relname::text, ', ') into trop
    from pg_class c join pg_namespace s on s.oid = c.relnamespace
    where s.nspname = 'public' and c.relkind in ('r', 'p')
      and c.relname <> all (proteges)
      and has_table_privilege('authenticated', c.oid, 'select, insert, update, delete')
      and (not c.relrowsecurity or exists (
        select 1 from pg_policies p
        where p.schemaname = 'public' and p.tablename = c.relname
          and p.permissive = 'PERMISSIVE'
          and p.roles && array['public', 'authenticated']::name[]
          and (btrim(coalesce(p.qual, p.with_check), '()') = 'true'
               or btrim(coalesce(p.with_check, ''), '()') = 'true')));
  if trop is null then   -- une vue sans security_invoker contourne les regles
    select string_agg(c.relname::text, ', ') into trop
      from pg_class c join pg_namespace s on s.oid = c.relnamespace
      where s.nspname = 'public' and c.relkind in ('v', 'm')
        and c.relname <> 'places_reservees'      -- simple comptage, sans nom
        and has_table_privilege('authenticated', c.oid, 'select')
        and not coalesce(c.reloptions && array['security_invoker=on', 'security_invoker=true'], false);
  end if;
  if trop is not null then
    raise exception 'STOP, rien n''est modifie. Tables ou vues ouvertes a tout compte connecte : %', trop;
  end if;

  -- b) un compte inconnu ne doit rien voir
  perform set_config('request.jwt.claims',
    '{"sub":"00000000-0000-4000-8000-000000000000","email":"inconnu@example.invalid","role":"authenticated"}', true);
  perform set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000000', true);
  set local role authenticated;
  if public.est_admin() is true then
    raise exception 'STOP, rien n''est modifie. est_admin() accepte un compte inconnu';
  end if;
  foreach t in array proteges loop
    if to_regclass('public.' || t) is not null
       and has_table_privilege('public.' || t, 'select') then
      execute format('select count(*) from public.%I', t) into n;
      if n > 0 then
        raise exception 'STOP, rien n''est modifie. Un compte inconnu voit la table %', t;
      end if;
    end if;
  end loop;
  reset role;

  -- c) l'administrateur doit garder son acces
  for u in select id, email from auth.users loop
    perform set_config('request.jwt.claims', json_build_object(
      'sub', u.id, 'email', u.email, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', u.id::text, true);
    set local role authenticated;
    if public.est_admin() is true then admins := admins + 1; end if;
    reset role;
  end loop;
  if admins = 0 then
    raise exception 'STOP, rien n''est modifie. Aucun compte administrateur reconnu';
  end if;
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
end $$;

commit;

select 'OK : regles en place' as resultat;
