#!/usr/bin/env python3
"""Construit le catalogue public de Collections TCG dans data/.

Sources
- Pokémon : TCGdex (https://api.tcgdex.net/v2/fr) pour les cartes, variantes et images ;
  prix Cardmarket (price_guide_6.json) rapprochés par l'identifiant produit Cardmarket
  que TCGdex expose pour chaque variante (variants_detailed[].thirdParty.cardmarket).
- Magic : Scryfall pour les cartes et images ; prix Cardmarket (price_guide_1.json)
  rapprochés par cardmarket_id, repli sur les prix eur / eur_foil de Scryfall.

Fichiers produits (aucune donnée de collection personnelle) :
- data/index.json                              liste des extensions + empreintes
- data/search/<licence>.json                   index de recherche des cartes (numéro, nom)
- data/empreintes/<licence>.{json,bin}         empreintes visuelles (voir empreintes.py)
- data/catalogue/<licence>/<extension>.json    cartes et variantes (change rarement)
- data/prices/<licence>/<extension>.json       prix du jour
- data/history/<licence>/<extension>/<AAAA-MM>.jsonl
      historique compact : 1re ligne {"keys": [...]}, puis une ligne par jour
      {"d": "AAAA-MM-JJ", "v": [centimes...]} alignée sur la dernière ligne "keys".

Uniquement la bibliothèque standard Python (pas de dépendance à installer).
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import gzip
import hashlib
import json
import os
import re
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
CONFIG = json.loads((Path(__file__).parent / "config.json").read_text(encoding="utf-8"))

UA = "CollectionsTCG/1.0 (+https://github.com/Zelfyne/collections-tcg)"
TCGDEX = "https://api.tcgdex.net/v2/fr"
SCRYFALL = "https://api.scryfall.com"
PRICE_GUIDE = "https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_{}.json"

TODAY = dt.datetime.now(dt.timezone.utc).date()


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------- HTTP
def http_json(url: str, *, retries: int = 6, accept_404: bool = False):
    last = None
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code == 404 and accept_404:
                return None
            last = e
            if e.code in (429, 500, 502, 503, 504):
                try:
                    wait = float(e.headers.get("Retry-After") or 0)
                except ValueError:
                    wait = 0
                time.sleep(max(wait, (30 if e.code == 429 else 2) * (i + 1)))
                continue
            raise
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last = e
            time.sleep(2 * (i + 1))
    raise RuntimeError(f"Échec {url}: {last}")


_scry_lock = threading.Lock()
_scry_last = [0.0]


def scryfall(path: str, params: dict | None = None):
    """Appel Scryfall poli : 1 appel à la fois, ≥ 550 ms d’écart (la recherche Scryfall accepte 2 appels par seconde)."""
    url = path if path.startswith("http") else SCRYFALL + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    with _scry_lock:
        wait = 0.55 - (time.time() - _scry_last[0])
        if wait > 0:
            time.sleep(wait)
        try:
            return http_json(url, accept_404=True)
        finally:
            _scry_last[0] = time.time()


def scryfall_search(q: str, **extra):
    params = {"q": q, "unique": "prints", "order": "set", **extra}
    page = scryfall("/cards/search", params)
    out = []
    while page:
        out.extend(page.get("data", []))
        if not page.get("has_more"):
            break
        page = scryfall(page["next_page"])
    return out


# ---------------------------------------------------------------- utilitaires
def slug(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s)).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "x"


def num(x):
    """Prix Cardmarket : None ou 0 = donnée absente."""
    try:
        x = float(x)
    except (TypeError, ValueError):
        return 0.0
    return round(x, 2) if x > 0 else 0.0


def ref_price(trend, avg7, avg30, avg1, avg, low):
    """Ordre de repli : tendance → moyenne 7 j → 30 j → 1 j → moyenne → plus bas."""
    for v in (trend, avg7, avg30, avg1, avg, low):
        if v and v > 0:
            return v
    return 0.0


def dump(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def write_if_changed(path: Path, text: str) -> bool:
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.read_text(encoding="utf-8") == text:
        return False
    path.write_text(text, encoding="utf-8")
    return True


def short_hash(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()[:10]


def load_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return default


def load_price_guide(n: int) -> tuple[dict, str]:
    log(f"Téléchargement price_guide_{n}.json…")
    d = http_json(PRICE_GUIDE.format(n))
    guide = {p["idProduct"]: p for p in d["priceGuides"]}
    log(f"  {len(guide)} produits, créé le {d.get('createdAt')}")
    return guide, d.get("createdAt", "")


def cm_prices(entry: dict | None, suffix: str = "") -> list[float]:
    """[réf, tendance, moy.1j, moy.7j, moy.30j, plus bas] depuis une ligne du price guide."""
    if not entry:
        return [0.0] * 6
    g = lambda k: num(entry.get(k + suffix))
    trend, avg1, avg7, avg30, low, avg = g("trend"), g("avg1"), g("avg7"), g("avg30"), g("low"), g("avg")
    return [ref_price(trend, avg7, avg30, avg1, avg, low), trend, avg1, avg7, avg30, low]


# ---------------------------------------------------------------- Pokémon
TYPE_FR = {"normal": "Normale", "holo": "Holo", "reverse": "Reverse", "lenticular": "Lenticulaire"}
FOIL_FR = {"league": "Ligue", "pokeball": "Pokéball", "masterball": "Master Ball"}
STAMP_FR = {
    "30th-anniversary": "Tampon 30 ans",
    "30th-pokeday": "Tampon Journée Pokémon 30 ans",
    "player-rewards-program": "Tampon Play! Pokémon",
    "logo-de-la-serie": "Tampon logo extension",
    "regional-championships": "Tampon Championnats régionaux",
    "trick-or-trade": "Tampon Halloween",
    "ligue-ultra-ball": "Tampon Ligue",
    "1re-edition": "1re Édition",
    "pikachu": "Tampon Pikachu",
    "pokemon-day": "Tampon Journée Pokémon",
    "snowflake": "Tampon flocon",
    "countdown-calendar": "Tampon calendrier de l'Avent",
    "mcdonalds": "Tampon McDonald's",
    "ligue-poke-ball": "Tampon Ligue Poké Ball",
    "platinum": "Tampon Platine",
    "finalist": "Tampon finaliste",
    "semi-finalist": "Tampon demi-finaliste",
    "quarter-finalist": "Tampon quart de finaliste",
    "top-sixteen": "Tampon Top 16",
    "top-thirty-two": "Tampon Top 32",
    "top-eight": "Tampon Top 8",
    "champion": "Tampon champion",
}
FOIL_PRETTY = {"cracked-ice": "Cracked Ice", "tinsel": "Tinsel", "mirror": "Miroir", "player-reward": "Play! Pokémon",
               "professor-program": "Programme Professeur"}


def stamp_fr(s: str) -> str:
    k = slug(s)
    if k in STAMP_FR:
        return STAMP_FR[k]
    m = re.fullmatch(r"worlds-(\d{4})", k)
    if m:
        return f"Tampon Championnats du monde {m[1]}"
    if s == s.lower() and "-" in s:  # identifiant brut (ex. nom de joueur « david-cohen »)
        return "Tampon " + " ".join(w.capitalize() for w in s.split("-"))
    return "Tampon " + s


def poke_variant_key(v: dict) -> str:
    parts = [slug(v.get("type") or "normal")]
    if v.get("foil"):
        parts.append(slug(v["foil"]))
    if v.get("subtype"):
        parts.append(slug(v["subtype"]))
    for s in v.get("stamp") or []:
        parts.append("t-" + slug(s))
    if v.get("size") and v["size"] != "Standard":
        parts.append(slug(v["size"]))
    return "-".join(parts)


def poke_variant_label(v: dict) -> str:
    t = (v.get("type") or "normal").lower()
    label = TYPE_FR.get(t, v.get("type") or "Normale")
    if v.get("foil"):
        label += " " + FOIL_FR.get(slug(v["foil"]), FOIL_PRETTY.get(slug(v["foil"]), v["foil"]))
    extra = []
    if v.get("subtype"):
        extra.append(v["subtype"])
    for s in v.get("stamp") or []:
        extra.append(stamp_fr(s))
    if v.get("size") and v["size"] != "Standard":
        extra.append(v["size"])
    return label + (" · " + " · ".join(extra) if extra else "")


def poke_card_meta(card: dict, setwide_stamps: set[str]) -> dict:
    vd = card.get("variants_detailed") or []
    if not vd:  # repli sur l'ancien format booléen
        flags = card.get("variants") or {}
        vd = [{"type": t} for t, f in (("Normal", flags.get("normal")), ("Holo", flags.get("holo")),
                                        ("Reverse", flags.get("reverse"))) if f] or [{"type": "Normal"}]
    variants, seen = [], set()
    plain_cm = {(v.get("thirdParty") or {}).get("cardmarket") for v in vd if (v.get("type") or "").lower() != "reverse"}
    for i, v in enumerate(vd):
        k = base = poke_variant_key(v)
        n = 2
        while k in seen:
            k = f"{base}-{n}"
            n += 1
        seen.add(k)
        cm = (v.get("thirdParty") or {}).get("cardmarket")
        is_rev = (v.get("type") or "").lower() == "reverse"
        # Cardmarket : la reverse d'une carte est vendue sur le même produit, prix dans les champs « -holo ».
        field = "holo" if (is_rev and cm and cm in plain_cm) else ""
        stamps = [s for s in (v.get("stamp") or []) if s not in setwide_stamps]
        score = (100 if is_rev else 0) + (50 if (v.get("size") or "Standard") != "Standard" else 0) \
            + (20 if v.get("foil") else 0) + 10 * len(stamps) + (5 if v.get("subtype") and i else 0)
        item = {"k": k, "label": poke_variant_label(v), "type": (v.get("type") or "Normal").lower()}
        for f in ("foil", "subtype", "size"):
            if v.get(f) and not (f == "size" and v[f] == "Standard"):
                item[f] = v[f]
        if v.get("stamp"):
            item["stamp"] = v["stamp"]
        if cm:
            item["cm"] = cm
        if field:
            item["cmf"] = field
        item["_score"] = (score, i)
        variants.append(item)
    main = min(variants, key=lambda x: x["_score"])
    for x in variants:
        x.pop("_score")
        if x is main:
            x["main"] = 1
    out = {"id": card["id"], "num": card.get("localId", ""), "name": card.get("name", ""),
           "rarity": card.get("rarity") or ""}
    if card.get("image"):
        out["img"] = card["image"]  # + /high.webp ou /low.webp côté appli
    if card.get("category") and card["category"] != "Pokémon":
        out["cat"] = card["category"]
    out["variants"] = variants
    return out


# ---------------------------------------------------------------- illustrations manquantes
# L'API TCGdex n'annonce pas toujours l'image d'une carte (promos surtout). Ordre de recherche :
#   1. TCGdex en français (grande image), même si l'API ne l'annonce pas ;
#   2. la base officielle Pokémon en français (assets.pokemon.com, image plus petite) ;
#   3. TCGdex dans une autre langue (anglais, puis allemand, italien, espagnol, portugais).
# Une carte sans image française est recherchée à nouveau chaque semaine.
ASSETS = "https://assets.tcgdex.net"
OFFICIAL = ["https://assets.pokemon.com/static-assets/content-assets/cms2-fr-fr/img/cards/web",
            "https://assets.pokemon.com/assets/cms2-fr-fr/img/cards/web"]
IMG_LANGS = ["fr", "en", "de", "it", "es", "pt"]
RETRY_DAYS = 7
IMG_PROBE_VERSION = 3  # à augmenter quand la recherche change : tout est recherché à nouveau


def asset_exists(url: str):
    """True / False ; None si le serveur ne répond pas correctement (on retentera plus tard)."""
    for i in range(5):
        try:
            req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                return 200 <= r.status < 300
        except urllib.error.HTTPError as e:
            if e.code in (403, 404, 410):
                return False
            time.sleep(2 * (i + 1))
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            time.sleep(2 * (i + 1))
    return None


def official_codes(sid: str) -> list[str]:
    """Codes d'extension possibles dans la base officielle (sm7.5 → SM75, sv03.5 → SV03PT5, mep → MEP…)."""
    s = sid.upper().removesuffix("-FR")
    out = [s, s.replace(".", ""), s.replace(".", "PT")]
    m = re.match(r"^([A-Z]+)(\d+)(?:\.(\d))?$", s)
    if m:
        n2 = f"{int(m[2]):02d}"
        out += [f"{m[1]}{n2}"] if not m[3] else [f"{m[1]}{n2}PT{m[3]}", f"{m[1]}{m[2]}{m[3]}"]
    parent = re.sub(r"(TG|GG|SV|CC)$", "", s)
    if parent != s:
        out += official_codes(parent.lower())
    return list(dict.fromkeys(out))


def num_forms(num: str) -> list[str]:
    return list(dict.fromkeys([num, num.lstrip("0") or "0"]))


def official_url(base: str, code: str, num: str) -> str:
    return f"{base}/{code}/{code}_FR_{urllib.parse.quote(num)}.png"


def find_official_code(sid: str, cards: list[dict]) -> tuple[str, str] | None:
    """(base, code) de l'extension dans la base officielle, d'après quelques cartes ; None si absente."""
    sample = cards[:: max(1, len(cards) // 4)][:4]
    for code in official_codes(sid):
        for base in OFFICIAL:
            for c in sample:
                if any(asset_exists(official_url(base, code, n)) for n in num_forms(c["num"])):
                    return base, code
    return None


def fill_images(meta: dict, old: dict | None, workers: int) -> int:
    """Complète les images manquantes ou non françaises. Renvoie le nombre de cartes modifiées."""
    serie, sid = meta.get("serieId") or "", meta["id"]
    old_cards = {c["id"]: c for c in (old or {}).get("cards", [])}
    todo = []
    for c in meta["cards"]:
        if c.get("img") and not c.get("imgLang") and not c.get("imgv"):
            continue  # image française annoncée par l'API TCGdex
        o = old_cards.get(c["id"]) or c  # ancienne version de la carte (ou elle-même si pas rafraîchie)
        # nouvel essai au bout de 7 à 13 jours selon la carte, pour étaler le travail sur la semaine
        retry = RETRY_DAYS + zlib.crc32(c["id"].encode()) % 7
        fresh = o.get("imgv") == IMG_PROBE_VERSION and o.get("imgd") \
            and (TODAY - dt.date.fromisoformat(o["imgd"])).days < retry
        french = o.get("imgv") == IMG_PROBE_VERSION and o.get("img") and not o.get("imgLang")
        if fresh or french:
            for k in ("img", "imgLang", "imgv", "imgd"):
                if o.get(k):
                    c[k] = o[k]
                else:
                    c.pop(k, None)
        else:
            todo.append(c)
    if not todo:
        return 0
    off = find_official_code(sid, todo)
    folders = [sid] + ([re.sub(r"(tg|gg|sv)$", "", sid)] if re.search(r"(tg|gg|sv)$", sid) else [])

    def tcgdex(c, lang):
        for folder in folders:
            base = f"{ASSETS}/{lang}/{serie}/{urllib.parse.quote(folder)}/{urllib.parse.quote(c['num'])}"
            ok = asset_exists(base + "/low.webp")
            if ok:
                return base, False
            if ok is None:
                return None, True
        return None, False

    def probe(c):
        unknown = False
        if not c.get("num"):
            return c, None, None, False
        if serie:
            url, u = tcgdex(c, "fr")
            if url:
                return c, url, None, False
            unknown |= u
        if off:
            for n in num_forms(c["num"]):
                url = official_url(off[0], off[1], n)
                ok = asset_exists(url)
                if ok:
                    return c, url, None, False
                unknown |= ok is None
        if serie:
            for lang in IMG_LANGS[1:]:
                url, u = tcgdex(c, lang)
                if url:
                    return c, url, lang, False
                unknown |= u
        return c, None, None, unknown

    changed = 0
    with cf.ThreadPoolExecutor(min(workers, 4)) as ex:
        for c, url, lang, unknown in ex.map(probe, todo):
            if unknown and not url:
                continue  # serveur indisponible : on garde l'état actuel, on retentera
            if url:
                c["img"] = url
            else:
                c.pop("img", None)
            if lang:
                c["imgLang"] = lang
            else:
                c.pop("imgLang", None)
            c["imgv"], c["imgd"] = IMG_PROBE_VERSION, TODAY.isoformat()
            c.pop("noimg", None)
            c.pop("noimgv", None)
            changed += 1
    fr = sum(1 for c in todo if c.get("img") and not c.get("imgLang"))
    other = sum(1 for c in todo if c.get("imgLang"))
    log(f"  {sid:10} images : {fr} en français, {other} dans une autre langue, {len(todo) - fr - other} sans image"
        + (f" (base officielle : {off[1]})" if off else ""))
    return changed


def relabel(meta: dict) -> bool:
    """Recalcule les libellés de variantes (traductions ajoutées depuis) sans tout retélécharger."""
    changed = False
    forced = CONFIG["pokemon"].get("variant_labels", {})
    for c in meta["cards"]:
        for v in c["variants"]:
            lab = forced.get(f"{c['id']}/{v['k']}") or poke_variant_label(v)
            if lab != v.get("label"):
                v["label"] = lab
                changed = True
    return changed


def poke_price(v: dict, entry: dict | None, card: dict) -> list[float]:
    return cm_prices(entry, "-" + v["cmf"] if v.get("cmf") else "")


def build_pokemon(guide: dict, *, full: bool, only_sets: set[str] | None, workers: int) -> list[dict]:
    sets = http_json(f"{TCGDEX}/sets")
    try:  # noms anglais, pour retrouver une extension par son nom anglais (Delta Reign → Règne Delta)
        en_names = {s["id"]: s["name"] for s in http_json(TCGDEX.rsplit("/", 1)[0] + "/en/sets")}
    except Exception as e:  # noqa: BLE001 — confort, pas indispensable
        log(f"Noms anglais indisponibles : {e}")
        en_names = {}
    log(f"Pokémon : {len(sets)} extensions TCGdex (fr)")
    if only_sets:
        sets = [s for s in sets if s["id"] in only_sets]
    weekday = TODAY.weekday()

    def brief(s):
        return http_json(f"{TCGDEX}/sets/{urllib.parse.quote(s['id'])}")

    with cf.ThreadPoolExecutor(workers) as ex:
        briefs = list(ex.map(brief, sets))

    entries = []
    seen_cm: set = set()
    excluded = set(CONFIG["pokemon"].get("exclude_series", []))
    for s, b in zip(sets, briefs):
        sid = s["id"]
        if not b.get("cards") or (b.get("serie") or {}).get("id") in excluded:
            continue  # extensions vides ou numériques (Pokémon TCG Pocket)
        path = DATA / "catalogue" / "pokemon" / f"{slug(sid) if '/' in sid else sid}.json"
        old = load_json(path)
        release = b.get("releaseDate") or ""
        recent = False
        try:
            recent = (TODAY - dt.date.fromisoformat(release)).days < CONFIG["pokemon"]["recent_days"]
        except ValueError:
            pass
        old_ids = [c["id"] for c in (old or {}).get("cards", [])]
        new_ids = [c["id"] for c in b.get("cards", [])]
        rotation = zlib.crc32(sid.encode()) % 7 == weekday
        refresh = full or old is None or old_ids != new_ids or recent or rotation

        if refresh:
            def detail(c):
                return http_json(f"{TCGDEX}/cards/{urllib.parse.quote(c['id'])}", accept_404=True) or c
            with cf.ThreadPoolExecutor(workers) as ex:
                details = list(ex.map(detail, b.get("cards", [])))
            stamp_count: dict[str, int] = {}
            for c in details:
                st = set()
                for v in c.get("variants_detailed") or []:
                    st.update(v.get("stamp") or [])
                for x in st:
                    stamp_count[x] = stamp_count.get(x, 0) + 1
            setwide = {x for x, n in stamp_count.items() if details and n >= 0.8 * len(details)}
            cards = [poke_card_meta(c, setwide) for c in details]
            meta = {
                "licence": "pokemon", "id": sid, "name": b.get("name", sid),
                "serie": (b.get("serie") or {}).get("name", ""), "serieId": (b.get("serie") or {}).get("id", ""),
                "releaseDate": release,
                "official": (b.get("cardCount") or {}).get("official", 0),
                "total": (b.get("cardCount") or {}).get("total", len(cards)),
                "logo": b.get("logo", ""), "symbol": b.get("symbol", ""),
                "cards": cards,
            }
            relabel(meta)
            fill_images(meta, old, workers)
            write_if_changed(path, dump(meta))
            log(f"  {sid:10} {len(cards):4} cartes (rafraîchies)")
        else:
            meta = old
            relabelled = relabel(meta)
            if fill_images(meta, old, workers) or relabelled:
                write_if_changed(path, dump(meta))
        seen_cm.update(v["cm"] for c in meta["cards"] for v in c["variants"] if v.get("cm"))
        entry = finish_set(meta, guide, poke_price)
        if en_names.get(sid) and en_names[sid] != entry["name"]:
            entry["nameEn"] = en_names[sid]
        # code officiel de l'extension, imprimé sur les cartes (OBF, MEW, PFL…) et code français quand il diffère (FLO)
        ab = b.get("abbreviation") or {}
        if ab.get("official"):
            entry["abbr"] = ab["official"]
        if ab.get("localized") and ab["localized"] != ab.get("official"):
            entry["abbrFr"] = ab["localized"]
        entries.append(entry)
    entries += build_pokemon_extra(guide, seen_cm, only_sets, workers)
    return entries


def build_pokemon_extra(guide: dict, seen_cm: set, only_sets: set[str] | None, workers: int) -> list[dict]:
    """Extensions absentes de TCGdex, décrites dans config.json d'après Cardmarket (ex. McDonald's 2026)."""
    entries = []
    for x in CONFIG["pokemon"].get("extra_sets", []):
        sid = x["id"]
        if only_sets and sid not in only_sets:
            continue
        if any(c["cm"] in seen_cm for c in x["cards"]):
            log(f"  {sid:10} désormais fournie par TCGdex : description manuelle ignorée")
            continue
        path = DATA / "catalogue" / "pokemon" / f"{sid}.json"
        old = load_json(path)
        meta = {
            "licence": "pokemon", "id": sid, "name": x["name"], "serie": x.get("serie", ""), "serieId": x.get("serieId", ""),
            "releaseDate": x.get("releaseDate", ""), "official": len(x["cards"]), "total": len(x["cards"]),
            "logo": "", "symbol": "", "manual": 1,
            "cards": [{"id": f"{sid}-{c['num']}", "num": c["num"], "name": c["name"], "rarity": c.get("rarity", x.get("rarity", "")),
                       "variants": [{**x.get("variant", {"k": "normal", "label": "Normale", "type": "normal"}), "cm": c["cm"], "main": 1}]}
                      for c in x["cards"]],
        }
        fill_images(meta, old, workers)
        write_if_changed(path, dump(meta))
        log(f"  {sid:10} {len(meta['cards']):4} cartes (description manuelle)")
        entries.append(finish_set(meta, guide, poke_price))
    return entries


# ---------------------------------------------------------------- Magic
RARITY_MTG = {"common": "Commune", "uncommon": "Peu commune", "rare": "Rare", "mythic": "Mythique",
              "special": "Spéciale", "bonus": "Bonus"}
SF_PRICES: dict[str, dict] = {}
WARNINGS: list[str] = []
FINISH = {"nonfoil": ("normal", "Normale"), "foil": ("foil", "Foil"), "etched": ("etched", "Foil gravé")}


def mtg_image(c: dict) -> str:
    uris = c.get("image_uris") or ((c.get("card_faces") or [{}])[0].get("image_uris")) or {}
    return uris.get("normal", "")


def mtg_card(c: dict, fr_names: dict, set_prefix: bool) -> dict:
    key = (c["set"], c["collector_number"])
    variants = []
    for f in c.get("finishes") or ["nonfoil"]:
        k, label = FINISH.get(f, (slug(f), f))
        v = {"k": k, "label": label, "type": k}
        if c.get("cardmarket_id"):
            v["cm"] = c["cardmarket_id"]
            if f != "nonfoil":
                v["cmf"] = "foil"
        variants.append(v)
    if variants:
        variants[0]["main"] = 1
    out = {
        "id": f"{c['set']}-{c['collector_number']}",
        "num": (c["set"].upper() + " " if set_prefix else "") + c["collector_number"],
        "name": (fr_names.get(key) or "").strip() or c["name"],
        "rarity": RARITY_MTG.get(c.get("rarity"), c.get("rarity", "")),
    }
    if out["name"] != c["name"]:
        out["nameEn"] = c["name"]
    img = mtg_image(c)
    if img:
        out["img"] = img
    promo = [p for p in (c.get("promo_types") or []) if p != "universesbeyond"]
    if promo:
        out["promo"] = promo
    if c.get("type_line", "").startswith("Token"):
        out["cat"] = "Jeton"
    # prix Scryfall (repli) : gardés hors du fichier catalogue, qui ne doit changer que rarement
    SF_PRICES[out["id"]] = {"eur": num(c.get("prices", {}).get("eur")), "eur_foil": num(c.get("prices", {}).get("eur_foil"))}
    out["variants"] = variants
    return out


def mtg_price(v: dict, entry: dict | None, card: dict) -> list[float]:
    p = cm_prices(entry, "-foil" if v.get("cmf") else "")
    if not p[0]:
        sf = SF_PRICES.get(card["id"]) or {}
        alt = sf.get("eur_foil") if v["k"] != "normal" else sf.get("eur")
        if alt:
            p[0] = alt
    return p


def build_magic(guide: dict, *, only_sets: set[str] | None) -> list[dict]:
    entries = []
    try:
        sf_sets = {s["code"]: s for s in scryfall("/sets")["data"]}
    except Exception as e:
        log(f"  ATTENTION : liste des extensions Scryfall indisponible ({e})")
        sf_sets = {}
    groups = CONFIG["magic"]["sets"]
    oracle_of: dict[str, set] = {}
    built: dict[str, dict] = {}

    for g in groups:
        code = g["id"]
        if only_sets and code not in only_sets:
            continue
        s = sf_sets.get(code)
        if not s:
            old = load_json(DATA / "catalogue" / "magic" / f"{code}.json")
            log(f"  ATTENTION {code} : introuvable sur Scryfall" + (" ; fiche précédente conservée" if old else ""))
            WARNINGS.append(code)
            if old:
                built[code] = old
            continue
        try:
            cards = scryfall_search(f"e:{code}", include_extras="true", include_variations="true")
            fr = {(c["set"], c["collector_number"]): c.get("printed_name") or c["name"]
                  for c in scryfall_search(f"e:{code} lang:fr", include_extras="true", include_variations="true")}
        except Exception as e:  # Scryfall indisponible : on garde la fiche de la veille, les prix CM sont mis à jour
            old = load_json(DATA / "catalogue" / "magic" / f"{code}.json")
            log(f"  ATTENTION {code} : Scryfall indisponible ({e}) ; fiche précédente conservée")
            WARNINGS.append(code)
            if old:
                built[code] = old
            continue
        for c in cards:
            if not c.get("reprint"):
                oracle_of.setdefault(g.get("licence_group", code), set()).add(c.get("oracle_id"))
        meta = {
            "licence": "magic", "id": code, "name": g.get("name") or s["name"], "serie": g.get("serie", ""),
            "releaseDate": s.get("released_at", ""), "official": s.get("printed_size") or s.get("card_count", 0),
            "total": len(cards), "logo": "", "symbol": s.get("icon_svg_uri", ""),
            "cards": [mtg_card(c, fr, False) for c in cards],
        }
        built[code] = meta
        log(f"  {code:10} {len(cards):4} cartes")

    # Promos dispersées dans d'autres extensions Scryfall (ex. : The Hobbit)
    for p in CONFIG["magic"].get("promo_groups", []):
        if only_sets and p["id"] not in only_sets:
            continue
        oracles = set()
        for src in p["from"]:
            oracles |= oracle_of.get(src, set())
        oracles.discard(None)
        if not oracles:
            old = load_json(DATA / "catalogue" / "magic" / f"{p['id']}.json")
            if old:
                built[p["id"]] = old
            continue
        excl = " ".join(f"-e:{x}" for x in p["exclude_sets"])
        try:
            cands = scryfall_search(f"game:paper {excl} date>={p['since']} ({p['query']})",
                                    include_extras="true", include_variations="true")
        except Exception as e:
            old = load_json(DATA / "catalogue" / "magic" / f"{p['id']}.json")
            log(f"  ATTENTION {p['id']} : Scryfall indisponible ({e}) ; fiche précédente conservée")
            WARNINGS.append(p["id"])
            if old:
                built[p["id"]] = old
            continue
        cards = [c for c in cands if c.get("oracle_id") in oracles]
        built[p["id"]] = {
            "licence": "magic", "id": p["id"], "name": p["name"], "serie": p.get("serie", ""),
            "releaseDate": p["since"], "official": len(cards), "total": len(cards), "logo": "", "symbol": "",
            "cards": [mtg_card(c, {}, True) for c in cards],
        }
        log(f"  {p['id']:10} {len(cards):4} promos (sur {len(cands)} candidates)")

    for code, meta in built.items():
        write_if_changed(DATA / "catalogue" / "magic" / f"{code}.json", dump(meta))
        entries.append(finish_set(meta, guide, mtg_price))
    return entries


MTG_TYPES = {  # type d'extension Scryfall -> série affichée
    "expansion": "Extensions", "core": "Éditions de base", "commander": "Commander", "masters": "Masters",
    "draft_innovation": "Draft spéciaux", "masterpiece": "Masterpiece", "eternal": "Eternal", "funny": "Un-sets",
    "promo": "Promos", "box": "Coffrets et Secret Lair", "starter": "Decks de découverte", "duel_deck": "Duel Decks",
}
MTG_SKIP = "token memorabilia minigame vanguard".split()  # jetons, art cards, objets : pas des cartes jouables
MTG_FIELDS = ("set set_name set_type digital games collector_number finishes cardmarket_id name printed_name rarity promo_types "
              "type_line image_uris card_faces prices illustration_id frame border_color full_art").split()
MTG_DAY = 4  # vendredi : le fonds Magic (100 000 cartes) est rafraîchi une fois par semaine


def mtg_same(c: dict) -> str:
    """Même illustration, même cadre : deux impressions que l'œil ne distingue pas (sert au scanner)."""
    ill = c.get("illustration_id") or ((c.get("card_faces") or [{}])[0].get("illustration_id"))
    return short_hash("|".join(map(str, (ill, c.get("frame"), c.get("border_color"), c.get("full_art"))))) if ill else ""


def mtg_bulk(kind: str, must: bytes = b""):
    """Cartes d'un fichier groupé Scryfall (une par ligne, compressé) ; must : texte que la ligne doit contenir."""
    url = next(b["jsonl_download_uri"] for b in scryfall("/bulk-data")["data"] if b["type"] == kind)
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=120) as r:
        for line in gzip.GzipFile(fileobj=r):
            line = line.strip().rstrip(b",")
            if line.startswith(b"{") and must in line:
                c = json.loads(line)
                yield {k: c[k] for k in MTG_FIELDS if k in c}  # le reste (textes, légalités…) prendrait 1 Go en mémoire


def build_magic_rest(guide: dict, old_sets: dict, *, full: bool) -> list[dict]:
    """Toutes les autres extensions Magic. Elles ne sont relues sur Scryfall qu'une fois par semaine, fiches et prix
    ensemble (fichiers groupés), et n'ont pas d'historique quotidien : le dépôt grossirait trop vite.
    Pour suivre une extension tous les jours, l'ajouter à magic.sets dans config.json."""
    daily = {g["id"] for g in CONFIG["magic"]["sets"]} | {p["id"] for p in CONFIG["magic"].get("promo_groups", [])}
    keep = [e for (lic, sid), e in old_sets.items() if lic == "magic" and sid not in daily]
    if keep and not full and TODAY.weekday() != MTG_DAY:
        return keep
    try:
        sf_sets = {x["code"]: x for x in scryfall("/sets")["data"]}
        by_set: dict[str, list] = {}
        for c in mtg_bulk("default_cards"):
            if c["set"] not in daily and c.get("set_type") not in MTG_SKIP and not c.get("digital") and "paper" in c.get("games", []):
                by_set.setdefault(c["set"], []).append(c)
        fr: dict[tuple, str] = {}
        for c in mtg_bulk("all_cards", b'"lang":"fr"'):
            name = c.get("printed_name") or " // ".join(f.get("printed_name") or f["name"] for f in c.get("card_faces") or [])
            if name:
                fr[(c["set"], c["collector_number"])] = name
    except Exception as e:
        log(f"  ATTENTION : fonds Magic non rafraîchi ({e})")
        WARNINGS.append("fonds Magic")
        return keep
    if sum(map(len, by_set.values())) < 0.9 * sum(e["cards"] for e in keep):
        log("  ATTENTION : fonds Magic incomplet, version précédente conservée")
        WARNINGS.append("fonds Magic")
        return keep
    count: dict[str, int] = {}
    for c in (c for cards in by_set.values() for c in cards):
        count[mtg_same(c)] = count.get(mtg_same(c), 0) + 1
    entries = []
    for code, cards in by_set.items():
        cards.sort(key=lambda c: (int(re.sub(r"\D", "", c["collector_number"]) or 0), c["collector_number"]))
        x = sf_sets.get(code) or {}
        out = []
        for c in cards:
            card = mtg_card(c, fr, False)
            if card.get("img"):
                card["img"] = card["img"].split("?")[0]
            if count.get(mtg_same(c), 0) > 1:
                card["same"] = mtg_same(c)
            out.append(card)
        meta = {
            "licence": "magic", "id": code, "name": x.get("name") or cards[0].get("set_name") or code.upper(),
            "serie": MTG_TYPES.get(x.get("set_type"), "Autres"), "releaseDate": x.get("released_at", ""),
            "official": x.get("printed_size") or len(cards), "total": len(cards), "logo": "",
            "symbol": (x.get("icon_svg_uri") or "").split("?")[0], "cards": out,
        }
        write_if_changed(DATA / "catalogue" / "magic" / f"{code}.json", dump(meta))
        entries.append({**finish_set(meta, guide, mtg_price, history=False), "abbr": code.upper(), "weekly": 1})
    log(f"  fonds Magic : {len(entries)} extensions, {sum(map(len, by_set.values()))} cartes")
    return entries


# ---------------------------------------------------------------- prix + historique
def finish_set(meta: dict, guide: dict, price_fn, *, history: bool = True) -> dict:
    lic, sid = meta["licence"], meta["id"]
    prices: dict[str, dict[str, list]] = {}
    for card in meta["cards"]:
        pc = {}
        for v in card["variants"]:
            entry = guide.get(v.get("cm")) if v.get("cm") else None
            p = price_fn(v, entry, card)
            if any(p):
                pc[v["k"]] = p
        if pc:
            prices[card["id"]] = pc
    ptext = dump({"date": TODAY.isoformat(), "p": prices})
    write_if_changed(DATA / "prices" / lic / f"{sid}.json", ptext)
    if history:
        append_history(lic, sid, prices)
    mtext = (DATA / "catalogue" / lic / f"{sid}.json").read_text(encoding="utf-8")
    return {
        "licence": lic, "id": sid, "name": meta["name"], "serie": meta.get("serie", ""),
        "releaseDate": meta.get("releaseDate", ""), "official": meta.get("official", 0),
        "total": meta.get("total", 0), "cards": len(meta["cards"]),
        "logo": meta.get("logo", ""), "symbol": meta.get("symbol", ""),
        **({"aliases": meta["aliases"]} if meta.get("aliases") else {}),
        "priced": len(prices), "v": short_hash(mtext), "pv": short_hash(ptext),
        "months": sorted(p.stem for p in (DATA / "history" / lic / sid).glob("*.jsonl")),
    }


def build_search(sets: list) -> dict:
    """Index de recherche des cartes de tout le catalogue : data/search/<licence>.json
    = {id d'extension: [[numéro, nom, id si différent de « extension-numéro », nom anglais], …]}.
    Renvoie l'empreinte de chaque fichier, rangée dans l'index."""
    by_lic: dict[str, dict] = {}
    for s in sets:
        path = DATA / "catalogue" / s["licence"] / f"{s['id']}.json"
        if not path.exists():
            continue
        rows = []
        for c in json.loads(path.read_text(encoding="utf-8")).get("cards", []):
            cid = "" if c["id"] == f"{s['id']}-{c['num']}" else c["id"]
            en = c.get("nameEn") or ""
            rows.append([c["num"], c["name"]] + ([cid, en] if en else [cid] if cid else []))
        by_lic.setdefault(s["licence"], {})[s["id"]] = rows
    out = {}
    for lic, d in sorted(by_lic.items()):
        text = dump(d)
        write_if_changed(DATA / "search" / f"{lic}.json", text)
        out[lic] = short_hash(text)
    return out


def append_history(lic: str, sid: str, prices: dict):
    """Une valeur (prix de référence, en centimes) par carte × variante et par jour."""
    path = DATA / "history" / lic / sid / f"{TODAY:%Y-%m}.jsonl"
    values = {f"{cid}|{k}": int(round(p[0] * 100)) for cid, pc in prices.items() for k, p in pc.items() if p[0] > 0}
    if not values:
        return
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else []
    keys = None
    kept = []
    for line in lines:
        o = json.loads(line)
        if "keys" in o:
            keys = o["keys"]
            kept.append(line)
        elif o.get("d") != TODAY.isoformat():
            kept.append(line)
    if keys is None or any(k not in set(keys) for k in values):
        keys = sorted(set(keys or []) | set(values))
        kept.append(dump({"keys": keys}))
    kept.append(dump({"d": TODAY.isoformat(), "v": [values.get(k, 0) for k in keys]}))
    write_if_changed(path, "\n".join(kept) + "\n")



# ---------------------------------------------------------------- Topps (checklists CSV fournies)
TOPPS_CSV = ROOT / "sources" / "topps_checklists.csv"


def build_topps() -> list[dict]:
    """Checklists Topps : sources/topps_checklists.csv
    (UTF-8, séparateur « ; », colonnes licence;extension;card_id;numero;nom;famille;detail;type).
    Pas de cote automatique : les prix sont saisis dans l'appli."""
    if not TOPPS_CSV.exists():
        log("Topps : pas de checklist (sources/topps_checklists.csv absent)")
        return []
    import csv
    text = TOPPS_CSV.read_text(encoding="utf-8-sig")
    rows = list(csv.DictReader(text.splitlines(), delimiter=";"))
    names = CONFIG.get("topps", {}).get("sets", {})
    groups: dict[str, list] = {}
    for r in rows:
        r = {(k or "").strip().lower(): (v or "").strip() for k, v in r.items()}
        if r.get("licence", "topps").lower() != "topps" or not r.get("card_id"):
            continue
        groups.setdefault(r.get("extension", ""), []).append(r)
    entries = []
    for ext, cards in groups.items():
        sid = slug(ext)
        conf = names.get(sid, {})
        # parallèles de la série de base (config « parallels ») : une version par parallèle
        # (les parallèles numérotés « /99 », « 1/1 » restent hors du mode master)
        parallels = [{"k": slug(p), "label": p, "type": "parallel", **({"num": 1} if "/" in p or "numérot" in p.lower() else {})}
                     for p in conf.get("parallels", [])]
        meta = {
            "licence": "topps", "id": sid, "name": conf.get("name") or ext, "serie": conf.get("serie", "Topps"),
            "aliases": sorted({ext} - {sid}), "releaseDate": conf.get("releaseDate", ""),
            "official": sum(1 for c in cards if c.get("type", "").lower().startswith("num")), "total": len(cards),
            "logo": "", "symbol": "",
            "cards": [{
                "id": c["card_id"], "num": c.get("numero", ""), "name": c.get("nom", ""),
                "rarity": c.get("type", ""), "fam": c.get("famille", ""), "det": c.get("detail", ""),
                "variants": [{"k": "normal", "label": "Normale", "type": "normal", "main": 1}]
                + (parallels if c.get("type", "").lower().startswith("num") else []),
            } for c in cards],
        }
        write_if_changed(DATA / "catalogue" / "topps" / f"{sid}.json", dump(meta))
        entries.append(finish_set(meta, {}, lambda v, entry, card: [0.0] * 6))
        log(f"  {sid:10} {len(cards):4} cartes (Topps)")
    return entries

# ---------------------------------------------------------------- World of Warcraft TCG
WOW_CSV = ROOT / "sources" / "wow_cards.csv"
WOWCARDS = "https://www.wowcards.info/scans/{folder}/en/{num}_{slug}.jpg"


def wow_price(v: dict, entry: dict | None, card: dict) -> list[float]:
    out = cm_prices(entry, "-foil" if v.get("cmf") else "")
    # produit Cardmarket propre à une version foil (SWU : Hyperspace Foil, Prestige…) : les vendeurs ne cochent
    # pas toujours « foil » ; sans prix foil, on prend le prix du produit
    if v.get("cmo") and not out[0]:
        out = cm_prices(entry)
    return out


def build_wow(guide: dict) -> list[dict]:
    """World of Warcraft TCG (2006-2013) : sources/wow_cards.csv
    (extension;card_id;numero;nom;nom_en;rarete;slug;cm). Prix Cardmarket (jeu n° 2), images anglaises wowcards.info."""
    if not WOW_CSV.exists():
        log("WoW : pas de liste (sources/wow_cards.csv absent)")
        return []
    import csv
    rows = list(csv.DictReader(WOW_CSV.read_text(encoding="utf-8-sig").splitlines(), delimiter=";"))
    groups: dict[str, list] = {}
    for r in rows:
        groups.setdefault(r["extension"], []).append(r)
    entries = []
    for sid, conf in CONFIG.get("wow", {}).get("sets", {}).items():
        cards = groups.get(sid, [])
        if not cards:
            continue
        out = []
        for c in cards:
            cm = int(c["cm"]) if c.get("cm") else None
            variants = [{"k": "normal", "label": "Normale", "type": "normal", "main": 1}, {"k": "foil", "label": "Foil", "type": "foil"}]
            if cm:
                variants[0]["cm"] = variants[1]["cm"] = cm
                variants[1]["cmf"] = "foil"
            card = {"id": c["card_id"], "num": c["numero"], "name": c["nom"] or c["nom_en"], "rarity": c["rarete"],
                    "img": WOWCARDS.format(folder=conf["scans"], num=c["numero"], slug=c["slug"]), "imgLang": "en",
                    "variants": variants}
            if c["nom_en"] and c["nom_en"] != card["name"]:
                card["nameEn"] = c["nom_en"]
            out.append(card)
        meta = {"licence": "wow", "id": sid, "name": conf["name"], "serie": conf.get("serie", ""),
                "releaseDate": conf.get("releaseDate", ""), "official": len(out), "total": len(out),
                "logo": "", "symbol": "", "cards": out}
        write_if_changed(DATA / "catalogue" / "wow" / f"{sid}.json", dump(meta))
        entries.append(finish_set(meta, guide, wow_price))
        log(f"  {sid:10} {len(out):4} cartes (WoW)")
    return entries

# ---------------------------------------------------------------- Star Wars Unlimited
def build_sourced(lic: str, label: str, guide: dict) -> list[dict]:
    """Extensions dont la liste est générée à la main dans sources/<licence>/<id>.json (cartes, noms, images,
    identifiants Cardmarket par version) : prix Cardmarket ajoutés ici."""
    entries = []
    for sid, conf in CONFIG.get(lic, {}).get("sets", {}).items():
        src = load_json(ROOT / "sources" / lic / f"{sid}.json")
        if not src:
            log(f"  {label} {sid} : pas de liste (sources/{lic}/{sid}.json)")
            continue
        meta = {"licence": lic, "id": sid, "name": conf["name"], "serie": conf.get("serie", ""),
                "releaseDate": conf.get("releaseDate", ""), "official": len(src["cards"]), "total": len(src["cards"]),
                "logo": "", "symbol": "", "cards": src["cards"]}
        write_if_changed(DATA / "catalogue" / lic / f"{sid}.json", dump(meta))
        entry = finish_set(meta, guide, wow_price)
        if conf.get("nameEn"):
            entry["nameEn"] = conf["nameEn"]
        entries.append(entry)
        log(f"  {sid:10} {len(src['cards']):4} cartes ({label})")
    return entries


def build_swu(guide: dict) -> list[dict]:
    """Star Wars Unlimited : sources/swu/<id>.json (catalogue officiel en français, catalogue/swu_source.py),
    prix Cardmarket (jeu n° 21)."""
    return build_sourced("swu", "SWU", guide)


def build_op(guide: dict) -> list[dict]:
    """One Piece Card Game : sources/op/<id>.json (liste officielle française, images Limitless,
    catalogue/op_source.py), prix Cardmarket (jeu n° 18)."""
    return build_sourced("op", "One Piece", guide)


def build_riftbound(guide: dict) -> list[dict]:
    """Riftbound : sources/riftbound/<id>.json (galerie officielle, catalogue/rb_source.py), prix Cardmarket (jeu n° 22)."""
    return build_sourced("riftbound", "Riftbound", guide)

# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", action="store_true", help="rafraîchir toutes les cartes Pokémon")
    ap.add_argument("--only", choices=["pokemon", "magic", "topps", "wow", "swu", "op", "riftbound"], help="une seule licence")
    ap.add_argument("--sets", help="liste d'extensions (séparées par des virgules), pour tester")
    ap.add_argument("--magic", action="store_true", help="relire tout le fonds Magic sans attendre le jour prévu")
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()
    only_sets = set(args.sets.split(",")) if args.sets else None

    index = load_json(DATA / "index.json", {"sets": []})
    old_sets = {(s["licence"], s["id"]): s for s in index.get("sets", [])}
    entries, guides = [], {}

    if args.only in (None, "pokemon"):
        g6, created6 = load_price_guide(6)
        guides["pokemon"] = created6
        entries += build_pokemon(g6, full=args.full, only_sets=only_sets, workers=args.workers)
    if args.only in (None, "topps"):
        entries += build_topps()
    if args.only in (None, "magic"):
        g1, created1 = load_price_guide(1)
        guides["magic"] = created1
        log("Magic :")
        entries += build_magic(g1, only_sets=only_sets)
        if not only_sets:
            entries += build_magic_rest(g1, old_sets, full=args.full or args.magic)
    if args.only in (None, "wow"):
        g2, created2 = load_price_guide(2)
        guides["wow"] = created2
        log("World of Warcraft :")
        entries += build_wow(g2)
    if args.only in (None, "swu"):
        g21, created21 = load_price_guide(21)
        guides["swu"] = created21
        log("Star Wars Unlimited :")
        entries += build_swu(g21)
    if args.only in (None, "op"):
        g18, created18 = load_price_guide(18)
        guides["op"] = created18
        log("One Piece :")
        entries += build_op(g18)
    if args.only in (None, "riftbound"):
        g22, created22 = load_price_guide(22)
        guides["riftbound"] = created22
        log("Riftbound :")
        entries += build_riftbound(g22)

    # Passage partiel : conserver les extensions non reconstruites
    if only_sets is None and args.only is None:
        old_sets = {}
    for e in entries:
        old_sets[(e["licence"], e["id"])] = e
    sets = sorted(old_sets.values(), key=lambda s: (s["licence"], s.get("releaseDate", ""), s["id"]))
    index = {
        "generated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "date": TODAY.isoformat(),
        "priceGuides": {**index.get("priceGuides", {}), **guides},
        "search": build_search(sets),
        "scan": index.get("scan", {}),  # empreintes visuelles, tenues à jour par empreintes.py
        "sets": sets,
    }
    (DATA / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=0), encoding="utf-8")
    log(f"Terminé : {len(sets)} extensions dans l'index.")
    if WARNINGS:
        # visible dans le résumé GitHub Actions, sans faire échouer la mise à jour des prix
        print(f"::warning::Scryfall indisponible pour : {', '.join(WARNINGS)} (fiches de la veille conservées)")


if __name__ == "__main__":
    sys.exit(main())
