-- Decks : listes de cartes à jouer (n'ajoute rien aux possessions).
-- À exécuter une fois dans Supabase › SQL Editor. Peut être relancé sans risque ; ne modifie aucune donnée existante.
create table if not exists public.decks (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  code        text not null,                 -- ex. vex
  nom         text not null,
  licence     text not null check (licence ~ '^[a-z]{2,12}$'),
  cartes      jsonb not null default '[]' check (jsonb_typeof(cartes) = 'array'), -- [{ext, carte, q, nom, ch}]
  updated_at  timestamptz not null default now(),
  unique (user_id, code)
);

alter table public.decks enable row level security;
alter table public.decks force row level security;
revoke all on public.decks from anon;
grant select, insert, update, delete on public.decks to authenticated;
drop policy if exists "proprietaire" on public.decks;
create policy "proprietaire" on public.decks for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop trigger if exists decks_updated_at on public.decks;
create trigger decks_updated_at before update on public.decks
  for each row execute function public.touch_updated_at();

notify pgrst, 'reload schema';
