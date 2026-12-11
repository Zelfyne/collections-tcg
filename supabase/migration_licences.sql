-- Licences : remplace la liste fermée (pokemon, magic, topps, wow…) par une règle générale
-- (identifiant court en minuscules). À exécuter une fois dans Supabase › SQL Editor ;
-- les licences ajoutées ensuite (Star Wars Unlimited…) ne demanderont plus de modification.
-- Ne modifie aucune donnée.
do $$
declare t text; c record;
begin
  foreach t in array array['possessions', 'extensions_suivies', 'series_perso', 'prix_manuels'] loop
    for c in select conname from pg_constraint
             where conrelid = format('public.%I', t)::regclass and contype = 'c'
               and pg_get_constraintdef(oid) like '%licence%' loop
      execute format('alter table public.%I drop constraint %I', t, c.conname);
    end loop;
    execute format('alter table public.%I add constraint %I check (licence ~ ''^[a-z]{2,12}$'')', t, t || '_licence_check');
  end loop;
end $$;

-- Vérification : doit afficher 4 lignes avec « licence ~ '^[a-z]{2,12}$' »
select conrelid::regclass as table_name, pg_get_constraintdef(oid) as regle
from pg_constraint
where contype = 'c' and pg_get_constraintdef(oid) like '%licence%'
  and conrelid::regclass::text in ('possessions', 'extensions_suivies', 'series_perso', 'prix_manuels');
