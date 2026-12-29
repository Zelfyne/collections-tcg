# Collections TCG

Application web progressive (PWA) personnelle pour suivre mes collections de cartes :
Pokémon (cartes FR), Magic (The Hobbit, Le Seigneur des Anneaux) et Topps (Turbo Attax F1, Match Attax UCC).

- **Appli** : fichiers statiques sans compilation (HTML / CSS / modules JS), hébergés sur GitHub Pages
  → `https://zelfyne.github.io/collections-tcg/`. Installable sur iPhone (Safari › Partager › Sur l'écran d'accueil)
  et Android (Chrome › Installer l'application). Fonctionne hors ligne.
- **Catalogue public** (`data/`) : reconstruit chaque nuit par GitHub Actions (`catalogue/build.py`, Python sans dépendance).
- **Ma collection** : dans Supabase (connexion par lien e-mail, RLS par utilisateur). Aucune donnée personnelle dans ce dépôt.

## Scanner

Le bouton « Scanner » (en-tête) filme une carte ou une page de classeur (4, 9 ou 12 pochettes) et affiche le prix
sur chaque carte reconnue. Tout se passe sur l'appareil : `js/scan.js` compare l'image à des empreintes de 64 octets
par illustration, calculées par `catalogue/empreintes.py` (`data/empreintes/`). Aucune photo n'est envoyée.
Sous l'image, chaque carte scannée se règle (version, langue, quantité, extension en cas d'illustration identique) puis s'ajoute
à la collection, une par une ou toutes ensemble.
Les calculs lourds sont en WebAssembly (`catalogue/scan-simd.c` → `js/scan-simd.js`, commande en tête de ce fichier) ; sans SIMD,
la version JavaScript équivalente prend le relais. La grille s'adapte au cadrage : la première carte trouvée donne la place des autres.
Limites : pas de Topps (pas de visuels au catalogue) ; une version brillante ne se distingue pas de la normale.

## Catalogue

| Fichier | Contenu |
|---|---|
| `data/index.json` | liste des extensions, dates, empreintes de version |
| `data/catalogue/<licence>/<extension>.json` | cartes : id, numéro, nom, rareté, image, variantes |
| `data/prices/<licence>/<extension>.json` | prix du jour par carte × variante : `[référence, tendance, moy. 1 j, moy. 7 j, moy. 30 j, plus bas]` (0 = absent) |
| `data/history/<licence>/<extension>/<AAAA-MM>.jsonl` | historique : ligne `{"keys":[…]}` puis une ligne par jour `{"d":…, "v":[centimes…]}` |

**Sources et rapprochement**

- Pokémon : [TCGdex](https://tcgdex.dev) (`/v2/fr`) donne les cartes, images et, pour chaque variante,
  l'identifiant produit Cardmarket (`variants_detailed[].thirdParty.cardmarket`). Les prix viennent du fichier public
  Cardmarket `price_guide_6.json`, indexé par cet identifiant. Une reverse vendue sur le même produit que la carte
  normale prend les champs `*-holo` ; une variante avec son propre produit (reverse Pokéball, tampons…) prend les champs simples.
- Magic : [Scryfall](https://scryfall.com) (cartes, noms FR quand ils existent, images, `cardmarket_id`) ;
  prix Cardmarket `price_guide_1.json` (`trend` / `trend-foil`…), repli sur `eur` / `eur_foil` de Scryfall.
- Prix de référence : tendance → moyenne 7 j → moyenne 30 j → moyenne 1 j → moyenne → plus bas.

Les fiches des cartes Pokémon sont rafraîchies pour les extensions récentes (< 120 jours), les nouvelles
extensions, et par rotation (chaque extension une fois par semaine) ; les prix le sont toutes les nuits.
Lancement manuel : onglet **Actions › Catalogue › Run workflow** (case « full » pour tout rafraîchir).

Données Pokémon © The Pokémon Company / Nintendo ; Magic © Wizards of the Coast. Usage personnel, non commercial.
