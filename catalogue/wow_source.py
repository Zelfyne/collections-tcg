"""World of Warcraft TCG : ajoute des extensions à sources/wow_cards.csv, à lancer à la main
(python catalogue/wow_source.py, ou python catalogue/wow_source.py tomb pour une seule). Une extension déjà présente
dans le fichier n'est pas touchée (certaines ont des noms français saisis à la main).

Sources :
- cartes, numéros, raretés et images : wowcards.info (robots.txt : tout est autorisé), en anglais ;
- correspondance Cardmarket : liste des produits, jeu n° 2 ; l'extension Cardmarket est celle qui contient le plus de noms
  de la page, et une carte n'est reliée que si son nom y est présent une seule fois.
"""
import csv
import html
import json
import re
import sys
import time
import urllib.request
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CSV = ROOT / "sources" / "wow_cards.csv"
CONF = ROOT / "catalogue" / "config.json"
UA = "CollectionsTCG/1.0 (+https://github.com/Zelfyne/collections-tcg)"
PAGE = "https://wowcards.info/edition/{}/en"
CM = "https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_2.json"
# id -> (page wowcards.info, nom, série, sortie)
SETS = {
    "leg": ("legion", "March of the Legion", "Burning Crusade", "2007-11-01"),
    "sob": ("betrayer", "Servants of the Betrayer", "Burning Crusade", "2008-03-01"),
    "bog": ("gladiators", "Blood of Gladiators", "Drums of War", "2009-03-01"),
    "sw": ("scourgewar", "Scourgewar", "Scourgewar", "2009-11-01"),
    "wg": ("wrathgate", "Wrathgate", "Scourgewar", "2010-05-01"),
    "wb": ("worldbreaker", "Worldbreaker", "Worldbreaker", "2010-12-01"),
    "wote": ("elements", "War of the Elements", "Worldbreaker", "2011-04-01"),
    "tott": ("throne", "Throne of the Tides", "Aftermath", "2011-10-01"),
    "coh": ("crown", "Crown of the Heavens", "Aftermath", "2012-02-01"),
    "tomb": ("tomb", "Tomb of the Forgotten", "Aftermath", "2012-06-01"),
    "wota": ("ancients", "War of the Ancients", "Timewalkers", "2012-10-01"),
    "botg": ("betrayal", "Betrayal of the Guardian", "Timewalkers", "2013-02-01"),
    "rof": ("reign", "Reign of Fire", "Timewalkers", "2013-07-01"),
    "tw": ("timewalkers", "Timewalkers (Hero Set)", "Timewalkers", "2012-10-01"),
    "ony": ("onyxia", "Onyxia's Lair", "Raids et donjons", "2006-12-01"),
    "mc": ("molten-core", "Molten Core", "Raids et donjons", "2007-06-01"),
    "mag": ("magtheridon", "Magtheridon's Lair", "Raids et donjons", "2007-10-01"),
    "bt": ("black-temple", "Black Temple", "Raids et donjons", "2008-08-01"),
    "naxx": ("naxxramas", "Naxxramas", "Raids et donjons", "2009-08-01"),
    "aicc": ("citadel", "Assault on Icecrown Citadel", "Raids et donjons", "2010-11-01"),
    "dun": ("dungeon-treasure", "Dungeons", "Raids et donjons", "2011-06-01"),
    "aspects": ("aspects-treasure", "Battle of the Aspects", "Raids et donjons", "2012-04-01"),
    "cot": ("caverns-treasure", "Caverns of Time", "Raids et donjons", "2013-05-01"),
    "class": ("class", "Class Starters 2010", "Decks", "2010-04-01"),
}
RARITY = {"Common": "Commune", "Uncommon": "Inhabituel", "Rare": "Rare", "Epic": "Épique", "Legendary": "Légendaire"}


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=60) as r:
        return r.read().decode("utf-8")


def nk(s):
    return re.sub(r"[^a-z0-9]", "", html.unescape(s).lower())


def main(only):
    rows = list(csv.DictReader(CSV.read_text(encoding="utf-8-sig").splitlines(), delimiter=";"))
    fields = list(rows[0])
    conf = json.loads(CONF.read_text(encoding="utf-8"))
    have = {r["extension"] for r in rows}
    prods: dict[int, dict[str, list]] = {}
    for p in json.loads(get(CM))["products"]:
        prods.setdefault(p["idExpansion"], {}).setdefault(nk(p["name"]), []).append(p["idProduct"])
    for sid in only or SETS:
        page, title, serie, date = SETS[sid]
        if sid in have:
            continue
        cards = []
        for tr in re.findall(r"<tr>.*?</tr>", get(PAGE.format(page)), re.S):
            a = re.search(r'href="/card/[^/]+/en/([^/]+)/([^/"]*)/?" title="([^"]*)" data-img="([^"]*)"', tr)
            r = re.search(r'class="c-rarity">(.*?)</td>', tr, re.S)
            if a and a.group(4):
                cards.append((a.group(1), a.group(2), html.unescape(a.group(3)), re.sub("<.*?>", "", r.group(1)).strip() if r else ""))
        exp = Counter({e: sum(nk(c[2]) in names for c in cards) for e, names in prods.items()}).most_common(1)[0]
        n = 0
        for num, slug, name, rar in cards:
            ids = prods[exp[0]].get(nk(name), [])
            n += len(ids) == 1
            rows.append({"extension": sid, "card_id": f"{sid}-{num}", "numero": num, "nom": name, "nom_en": name,
                         "rarete": RARITY.get(rar, rar), "slug": slug, "cm": ids[0] if len(ids) == 1 else ""})
        conf["wow"]["sets"][sid] = {"name": title, "serie": serie, "releaseDate": date, "scans": page}
        print(f"{sid:8} {len(cards):4} cartes, {n:4} reliées à Cardmarket (extension {exp[0]} : {exp[1]} noms, {sum(map(len, prods[exp[0]].values()))} produits)", flush=True)
        time.sleep(0.5)
    with CSV.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fields, delimiter=";", lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    CONF.write_text(json.dumps(conf, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1:])
