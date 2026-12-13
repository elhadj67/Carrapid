-- ============================================================
--  CAR RAPID RIDE — Notes privees de l'onglet "Clients"
--  A coller dans Supabase : SQL Editor > New query > Run
--  Lisibles et modifiables uniquement par l'administrateur.
-- ============================================================
create table if not exists public.clients_notes (
  cle     text primary key,        -- e-mail du client, ou "tel:..." sans e-mail
  note    text not null check (char_length(note) <= 2000),
  maj_le  timestamptz not null default now()
);

alter table public.clients_notes enable row level security;
revoke all on public.clients_notes from anon;
grant select, insert, update, delete on public.clients_notes to authenticated;

drop policy if exists "clients_notes_admin" on public.clients_notes;
create policy "clients_notes_admin"
  on public.clients_notes for all
  to authenticated
  using (public.est_admin()) with check (public.est_admin());
