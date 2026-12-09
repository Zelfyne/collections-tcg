-- Ajout de la licence World of Warcraft (« wow ») : à exécuter une fois dans Supabase › SQL Editor.
-- Ne modifie aucune donnée : remplace seulement la règle qui liste les licences acceptées.
do $$
declare t text; c record;
begin
  foreach t in array array['possessions', 'extensions_suivies', 'series_perso', 'prix_manuels'] loop
    -- retire l'ancienne règle « licence in (…) », quel que soit son nom
    for c in select conname from pg_constraint
             where conrelid = format('public.%I', t)::regclass and contype = 'c'
               and pg_get_constraintdef(oid) like '%licence%' loop
      execute format('alter table public.%I drop constraint %I', t, c.conname);
    end loop;
    execute format('alter table public.%I add constraint %I check (licence in (''pokemon'', ''magic'', ''topps'', ''wow''))',
                   t, t || '_licence_check');
  end loop;
end $$;

-- Vérification : doit afficher 4 lignes, chacune avec 'wow'
select conrelid::regclass as table_name, pg_get_constraintdef(oid) as regle
from pg_constraint
where contype = 'c' and pg_get_constraintdef(oid) like '%licence%'
  and conrelid::regclass::text in ('possessions', 'extensions_suivies', 'series_perso', 'prix_manuels');
