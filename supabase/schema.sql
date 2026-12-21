-- =====================================================================
-- Collections TCG — schéma Supabase
-- À exécuter une fois dans Supabase › SQL Editor › New query › Run.
-- Ré-exécutable sans risque (create … if not exists / create or replace).
-- Chaque ligne appartient à un utilisateur (user_id) ; la sécurité au niveau
-- des lignes (RLS) n'autorise que son propriétaire à la lire ou la modifier.
-- =====================================================================

-- ---------------------------------------------------------------- possessions
-- Une ligne = une carte × variante × langue possédée, avec sa quantité.
create table if not exists public.possessions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  licence     text not null check (licence ~ '^[a-z]{2,12}$'),
  extension   text not null,                 -- id TCGdex / code Scryfall / code Topps / code de série perso
  carte       text not null,                 -- id de la carte (ex. me01-001, hob-12, cal2025-05)
  variante    text not null default '',      -- clé de variante du catalogue (normal, reverse, foil…)
  langue      text not null default 'fr',
  quantite    integer not null default 0 check (quantite >= 0 and quantite < 10000),
  note        text,
  updated_at  timestamptz not null default now(),
  unique (user_id, licence, extension, carte, variante, langue)
);
create index if not exists possessions_user_ext on public.possessions (user_id, licence, extension);

-- ---------------------------------------------------------------- extensions suivies
-- Extensions prises en compte dans la complétion (les autres restent dans la collection).
create table if not exists public.extensions_suivies (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  licence     text not null check (licence ~ '^[a-z]{2,12}$'),
  extension   text not null,
  nom         text,
  source      text,                          -- tcgdex, scryfall, topps, perso…
  suivie      boolean not null default true,
  mode        text not null default 'base' check (mode in ('base', 'master')),
  note        text,
  updated_at  timestamptz not null default now(),
  unique (user_id, licence, extension)
);

-- ---------------------------------------------------------------- séries personnelles
-- Ex. « Calendrier des Fêtes 2025 » (cal2025) : chaque carte renvoie à sa carte d'origine
-- dans le catalogue, d'où viennent l'image et le prix.
create table if not exists public.series_perso (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  code        text not null,                 -- ex. cal2025
  nom         text not null,
  licence     text not null check (licence ~ '^[a-z]{2,12}$'),
  updated_at  timestamptz not null default now(),
  unique (user_id, code)
);

create table if not exists public.series_perso_cartes (
  id                  bigint generated always as identity primary key,
  user_id             uuid not null default auth.uid() references auth.users (id) on delete cascade,
  serie               text not null,         -- code de la série perso
  carte               text not null,         -- id dans la série (ex. cal2025-05)
  numero              text not null,
  nom                 text,
  rarete              text,
  origine_extension   text,                  -- extension de la carte d'origine (catalogue)
  origine_carte       text,                  -- id de la carte d'origine
  origine_variante    text,                  -- variante d'origine pour le prix (facultatif)
  updated_at          timestamptz not null default now(),
  unique (user_id, serie, carte)
);

-- ---------------------------------------------------------------- prix manuels (Topps…)
create table if not exists public.prix_manuels (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  licence     text not null check (licence ~ '^[a-z]{2,12}$'),
  extension   text not null,
  carte       text not null,
  variante    text not null default '',
  prix        numeric(10, 2) not null check (prix >= 0),
  updated_at  timestamptz not null default now(),
  unique (user_id, licence, extension, carte, variante)
);

-- Decks : listes de cartes à jouer (indépendantes des quantités possédées)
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

-- ---------------------------------------------------------------- mouvements
-- Journal alimenté automatiquement (déclencheur) à chaque changement de quantité :
-- sert aux « derniers mouvements » et à la courbe de valeur.
create table if not exists public.mouvements (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  at          timestamptz not null default now(),
  licence     text not null,
  extension   text not null,
  carte       text not null,
  variante    text not null default '',
  langue      text not null default 'fr',
  delta       integer not null,
  source      text not null default 'saisie' -- saisie | import
);
create index if not exists mouvements_user_at on public.mouvements (user_id, at desc);

-- L'appli indique la source d'une écriture via un paramètre de transaction
-- (set_config('app.source', 'import', true)) ; par défaut : saisie.
create or replace function public.log_mouvement() returns trigger
language plpgsql security invoker set search_path = public as $$
declare
  d integer;
  r public.possessions;
  src text := coalesce(nullif(current_setting('app.source', true), ''), 'saisie');
begin
  if tg_op = 'INSERT' then
    d := new.quantite; r := new;
  elsif tg_op = 'UPDATE' then
    d := new.quantite - old.quantite; r := new;
  else
    d := -old.quantite; r := old;
  end if;
  if d <> 0 then
    insert into public.mouvements (user_id, licence, extension, carte, variante, langue, delta, source)
    values (r.user_id, r.licence, r.extension, r.carte, r.variante, r.langue, d, src);
  end if;
  return null;
end $$;

create or replace function public.touch_updated_at() returns trigger
language plpgsql security invoker set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- AFTER : avec « insert … on conflict do update », seule l'opération réellement faite est journalisée.
drop trigger if exists possessions_mouvement on public.possessions;
create trigger possessions_mouvement
  after insert or update or delete on public.possessions
  for each row execute function public.log_mouvement();

do $$
declare t text;
begin
  foreach t in array array['possessions', 'extensions_suivies', 'series_perso', 'series_perso_cartes', 'prix_manuels', 'decks'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_updated_at', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.touch_updated_at()',
                   t || '_updated_at', t);
  end loop;
end $$;

-- Écriture groupée (saisie rapide, import) : une seule requête, source précisée.
-- lignes = [{licence, extension, carte, variante, langue, quantite, note?}, …]
-- mode 'set' : la quantité remplace l'existante ; mode 'add' : elle s'y ajoute.
create or replace function public.ecrire_possessions(lignes jsonb, mode text default 'set', source text default 'saisie')
returns integer
language plpgsql security invoker set search_path = public as $$
declare
  n integer;
begin
  if auth.uid() is null then
    raise exception 'non connecté';
  end if;
  perform set_config('app.source', source, true);
  with src as (
    select x.licence, x.extension, x.carte, coalesce(x.variante, '') as variante,
           coalesce(nullif(x.langue, ''), 'fr') as langue, greatest(coalesce(x.quantite, 0), 0) as quantite, x.note
    from jsonb_to_recordset(lignes) as x(licence text, extension text, carte text, variante text,
                                         langue text, quantite integer, note text)
  ), up as (
    insert into public.possessions as p (user_id, licence, extension, carte, variante, langue, quantite, note)
    select auth.uid(), licence, extension, carte, variante, langue, quantite, note from src
    on conflict (user_id, licence, extension, carte, variante, langue) do update
      set quantite = case when mode = 'add' then p.quantite + excluded.quantite else excluded.quantite end,
          note = coalesce(excluded.note, p.note)
    returning 1
  )
  select count(*) into n from up;
  -- les quantités ramenées à zéro sont supprimées (le journal garde la trace)
  delete from public.possessions where user_id = auth.uid() and quantite = 0;
  return n;
end $$;

-- ---------------------------------------------------------------- sécurité (RLS)
do $$
declare t text;
begin
  foreach t in array array['possessions', 'extensions_suivies', 'series_perso', 'series_perso_cartes',
                           'prix_manuels', 'mouvements', 'decks'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists "proprietaire" on public.%I', t);
    execute format('create policy "proprietaire" on public.%I for all to authenticated '
                   'using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
  end loop;
end $$;

revoke all on function public.ecrire_possessions(jsonb, text, text) from public, anon;
grant execute on function public.ecrire_possessions(jsonb, text, text) to authenticated;
revoke all on function public.log_mouvement() from public, anon;
revoke all on function public.touch_updated_at() from public, anon;

-- Vérification : doit afficher 7 lignes avec rls_active = true
select c.relname as table_name, c.relrowsecurity as rls_active
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('possessions', 'extensions_suivies', 'series_perso', 'series_perso_cartes', 'prix_manuels', 'mouvements', 'decks')
order by 1;
