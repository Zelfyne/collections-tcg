"""Riftbound (League of Legends TCG) : génère sources/riftbound/<id>.json, à lancer à la main
(python catalogue/rb_source.py, ou python catalogue/rb_source.py unl). Le build quotidien lit ces fichiers et y ajoute
les prix Cardmarket.

Sources :
- cartes et images : galerie officielle playriftbound.com (données de la page, en anglais : la galerie ne donne pas
  les noms français, même sur sa version française) ; raretés et types en français depuis la version française ;
- correspondance Cardmarket : liste des produits, jeu n° 22. Les versions d'une carte (normale, art alternatif,
  overnumbered, signature) y sont des produits du même nom, dans l'ordre des numéros de collection (vérifié sur les prix).
Une carte = un numéro de la série. Communes et peu communes : normale et foil (même produit). Rares et épiques : toujours
foil (une seule version). Art alternatif, overnumbered et signature : foil.
Jetons et runes (codes T.. et R..) ne sont pas repris.
"""
import html
import json
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UA = "CollectionsTCG/1.0 (+https://github.com/Zelfyne/collections-tcg)"
GALLERY = "https://playriftbound.com/{loc}/card-gallery/"
CM = "https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_22.json"
# id -> (code de la galerie, extension Cardmarket)
SETS = {"ogn": ("OGN", 6286), "ogs": ("OGS", 6289), "sfd": ("SFD", 6399), "unl": ("UNL", 6491),
        "ven": ("VEN", 6587), "rad": ("RAD", 6659)}
SUFFIX = {"": (0, None), "a": (1, ("alt", "Art alternatif")), "*": (2, ("signature", "Signature"))}

# Radiance : la galerie donne un type ou un domaine faux ou absent pour ces cartes (constaté le 23/12/2026) ;
# valeurs lues sur l'image officielle de chaque carte. numéro -> (type, domaine)
U, S, E = "Unité", "Sort", "Équipement"
FIX = {"rad": {
    3: (U, "Fury"), 6: (S, "Fury"), 7: (S, "Fury"), 9: (U, "Fury"), 12: (E, "Fury"), 16: (U, "Fury"), 22: (E, "Fury"),
    25: (S, "Calm"), 26: (U, "Calm"), 33: (S, "Calm"), 34: (S, "Calm"), 35: (E, "Calm"), 39: (E, "Calm"), 41: (S, "Calm"),
    44: (E, "Calm"), 46: (E, "Calm"), 47: (S, "Mind"), 49: (U, "Mind"), 56: (S, "Mind"), 59: (S, "Mind"), 62: (E, "Mind"),
    64: (E, "Mind"), 69: (E, "Mind"), 71: (E, "Body"), 72: (U, "Body"), 87: (E, "Body"), 97: (U, "Chaos"),
    101: (S, "Chaos"), 104: (U, "Chaos"), 108: (E, "Chaos"), 120: (U, "Order"), 121: (S, "Order"), 123: (E, "Order"),
    124: (S, "Order"), 127: (S, "Order"), 130: (U, "Order"), 131: (U, "Order"), 134: (S, "Order"), 136: (E, "Order"),
}}


def items(loc):
    req = urllib.request.Request(GALLERY.format(loc=loc), headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=90) as r:
        h = r.read().decode("utf-8")
    d = json.loads(re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', h, re.S).group(1))
    blade = next(b for b in d["props"]["pageProps"]["page"]["blades"] if b.get("fragmentId") == "card-gallery")
    return blade["cards"]["items"], {s["id"]: s["collectorNumberMax"] for s in blade["sets"]["items"]}


def nk(s):
    return re.sub(r"[^a-z0-9]", "", s.lower())


def ctype(x):
    t = (x.get("cardType") or {}).get("type") or []
    return t[0] if t else {}


def display_name(x):
    tags = (x.get("tags") or {}).get("tags") or []
    if ctype(x).get("id") == "legend" and tags:
        return f"{tags[0]}, {x['name']}"
    return x["name"] + (f", {x['subtitle']}" if x.get("subtitle") else "")


def keys(x):
    """Noms possibles chez Cardmarket : « Lee Sin, Blind Monk » (légende), « Ahri, Inquisitive », « Foxfire »."""
    out = []
    if ctype(x).get("id") == "legend":
        out += [nk(t + x["name"]) for t in (x.get("tags") or {}).get("tags") or []]
    if x.get("subtitle"):
        out.append(nk(x["name"] + x["subtitle"]))
    out.append(nk(x["name"]))
    return out


def code(x):
    """(spéciale, numéro, suffixe) depuis « OGN-119a/298 », « VEN-SP3/166 » ; None pour jetons et runes."""
    m = re.match(r"[A-Z]+-(SP)?(\d+)([a-z*]*)(?:/|$)", x["publicCode"])
    return (bool(m.group(1)), int(m.group(2)), m.group(3)) if m else None


def image(x, w=600):
    url = ((x.get("cardImage") or {}).get("url")) or ""
    return f"{url}&w={w}&fm=webp" if url else ""


def plain(rich):
    """Texte de règles sans balises : « :rb_might: » → [Might], « :rb_rune_fury: » → [Fury]."""
    t = ((rich or {}).get("richText") or {}).get("body") or ""
    t = html.unescape(re.sub(r"<[^>]+>", "", re.sub(r"<br\s*/?>|</p>\s*<p>", " ", t)))
    t = re.sub(r":rb_(?:rune_)?([a-z0-9_]+):", lambda m: "[" + m.group(1).replace("_", " ").capitalize() + "]", t)
    return re.sub(r"\s+", " ", t).strip()


def game(x):
    """Données de jeu, pour l'export d'un deck : domaines, coûts, puissance, tags, texte (anglais)."""
    val = lambda k: ((x.get(k) or {}).get("value") or {}).get("label", "")
    g = {"dom": [v["label"] for v in (x.get("domain") or {}).get("values") or [] if v["id"] != "colorless"],
         "en": val("energy"), "pow": val("power"), "might": val("might") or val("mightBonus"),
         "tags": (x.get("tags") or {}).get("tags") or [],
         "txt": " ".join(t for t in (plain(x.get("text")), plain(x.get("effect"))) if t)}
    return {k: v for k, v in g.items() if v}


def build(sid, en, fr, size, prods):
    gcode, exp = SETS[sid]
    cm, added = {}, {}
    for p in prods:
        if p["idExpansion"] == exp:
            cm.setdefault(nk(p["name"]), []).append(p["idProduct"])
            added[p["idProduct"]] = p["dateAdded"]
    xs = [x for x in en if x["set"]["value"]["id"] == gcode and code(x)]
    # rattacher chaque version à sa carte : même nom Cardmarket ; une version sans carte de base devient une carte
    groups = {}
    for x in xs:
        k = next((k for k in keys(x) if k in cm), keys(x)[-1])
        groups.setdefault(k, []).append(x)
    cards, missing, odd = [], [], []
    for k, group in groups.items():
        group.sort(key=lambda x: (code(x)[0], code(x)[1], SUFFIX.get(code(x)[2], (3,))[0]))
        ids = sorted(cm.get(k, []))
        if len(ids) > len(group) and min(added[i] for i in ids[len(group):]) > max(added[i] for i in ids[:len(group)]):
            # produits ajoutés après coup (versions pas encore dans la galerie) : les premiers suivent la galerie
            ids = ids[:len(group)]
        elif len(ids) != len(group):
            odd.append(f"{display_name(group[0])} : {len(group)} versions, {len(ids)} produits Cardmarket")
            ids = ids[:1]
        bases = [x for x in group if not code(x)[0] and not code(x)[2] and code(x)[1] <= size] or group[:1]
        for base in bases:
            num = code(base)[1]
            f = fr.get(base["id"], base)
            rar = (f.get("rarity") or {}).get("value", {}).get("label", "")
            rar_id = (base.get("rarity") or {}).get("value", {}).get("id", "")
            variants = []
            mine = [x for x in group if x is base or (x not in bases and len(bases) == 1)]
            for x in mine:
                sp, n, suf = code(x)
                i = group.index(x)
                if x is base:
                    # rares et épiques n'existent qu'en foil : une seule version, appelée « Foil » (clé « normal »)
                    foil_only = rar_id not in ("common", "uncommon")
                    v = {"k": "normal", "label": "Foil" if foil_only else "Normale", "type": "foil" if foil_only else "normal", "main": 1}
                elif sp:
                    v = {"k": f"sp{n}", "label": "Spéciale", "type": "special"}
                elif suf in ("a", "*"):
                    k2, lab = SUFFIX[suf][1]
                    v = {"k": k2, "label": lab, "type": k2}
                else:
                    v = {"k": "overnumbered", "label": "Overnumbered", "type": "overnumbered"}
                if x is not base:
                    v["pn"] = x["publicCode"].split("-", 1)[1].split("/")[0].lstrip("0")
                    v["img"] = image(x)
                if i < len(ids):
                    v["cm"] = ids[i]
                    # rares, épiques et versions spéciales sont toujours foil : prix foil, sinon prix du produit
                    if x is not base or rar_id not in ("common", "uncommon"):
                        v.update(cmf="foil", cmo=1)
                variants.append(v)
                if x is base and rar_id in ("common", "uncommon"):
                    fv = {"k": "foil", "label": "Foil", "type": "foil"}
                    if "cm" in v:
                        fv.update(cm=v["cm"], cmf="foil")
                    variants.append(fv)
            for v in variants:
                if not v.get("cm"):
                    missing.append(f"{num} {display_name(base)} [{v['label']}]")
            cat = re.sub(r"\s*\(.*\)$", "", ctype(f).get("label", ""))
            cat = {"Unit": "Unité", "Spell": "Sort", "Gear": "Équipement", "Legend": "Légende", "Battlefield": "Champ de bataille"}.get(cat, cat)
            g = game(base)
            if not code(base)[0] and num in FIX.get(sid, {}):
                cat, dom = FIX[sid][num]
                g = {"dom": [dom], **{k2: v2 for k2, v2 in g.items() if k2 != "dom"}}
            # carte qui n'existe qu'en « spéciale » (VEN-SP3) : numéro SP3, distinct de la carte n° 3
            n = f"SP{num}" if code(base)[0] else str(num)
            cards.append({"id": f"{sid}-{n.lower()}", "num": n, "name": display_name(base), "rarity": rar, "cat": cat,
                          "img": image(base), "imgLang": "en", "game": g, "variants": variants})
    cards.sort(key=lambda c: (c["num"].startswith("SP"), int(c["num"].removeprefix("SP"))))
    assert len({c["id"] for c in cards}) == len(cards), "identifiants en double"
    path = ROOT / "sources" / "riftbound" / f"{sid}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"code": gcode, "cards": cards}, ensure_ascii=False, indent=0), encoding="utf-8")
    print(f"{sid} : {len(cards)} cartes, {sum(len(c['variants']) for c in cards)} versions, {len(missing)} sans produit -> {path}")
    for line in odd + missing[:12]:
        print("   ", line)


def main(only):
    en, sizes = items("en-us")
    fr = {x["id"]: x for x in items("fr-fr")[0]}
    req = urllib.request.Request(CM, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=90) as r:
        prods = json.load(r)["products"]
    for sid in only or SETS:
        build(sid, en, fr, sizes[SETS[sid][0]], prods)


if __name__ == "__main__":
    main(sys.argv[1:])
