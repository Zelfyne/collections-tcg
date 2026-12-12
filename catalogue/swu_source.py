"""Star Wars Unlimited : génère sources/swu/<code>.json pour une extension, à lancer à la main
(python catalogue/swu_source.py SEC, ou sans argument pour toutes). Le build quotidien lit ces fichiers et y ajoute
les prix Cardmarket.

Sources :
- cartes, noms et images en français : catalogue officiel (admin.starwarsunlimited.com, API publique du site) ;
- correspondance Cardmarket (identifiants produit) : liste des produits Cardmarket, jeu n° 21.
Une carte = un numéro de la série de base ; Foil, Hyperspace, Showcase et Prestige sont des versions de cette carte.

Cardmarket ne nomme pas les versions : un même nom de carte a plusieurs produits, dans un ordre fixe.
- SOR, SHD, TWI : extension de base (normale ; foil = même produit, prix « foil ») et extension Hyperspace
  (Hyperspace, identifiant le plus bas ; Showcase, le plus haut ; Hyperspace Foil = produit Hyperspace, prix « foil ») ;
- à partir de JTL : un produit par version. Base : normale puis foil (le foil standard disparaît avec LAW).
  « Extras » : Hyperspace, Hyperspace Foil et Prestige dans l'ordre de CM_EXP[..]["extras_order"] (vérifié sur les
  prix : produits foil d'un côté, non foil de l'autre ; la Prestige numérotée est la plus chère).
"""
import json
import re
import sys
import time
import unicodedata
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
API = "https://admin.starwarsunlimited.com/api/card-list?locale={loc}&pagination%5BpageSize%5D=100&pagination%5Bpage%5D={page}&filters%5Bexpansion%5D%5Bcode%5D={code}"
CM = "https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_21.json"
UA = "CollectionsTCG/1.0 (+https://github.com/Zelfyne/collections-tcg)"

# ordre des produits Cardmarket « extras » d'une carte (Showcase : leaders seulement, juste après l'Hyperspace)
EXTRAS_A = ["Hyperspace", "Showcase", "Hyperspace Foil", "Standard Prestige", "Foil Prestige", "Serialized Prestige"]
EXTRAS_B = ["Hyperspace", "Showcase", "Standard Prestige", "Hyperspace Foil", "Foil Prestige", "Serialized Prestige"]
# extension -> extensions Cardmarket : base, hyperspace (anciennes) ou extras (récentes), promos (repli Hyperspace)
CM_EXP = {
    "SOR": {"base": 5618, "hyper": 5638},
    "SHD": {"base": 5769, "hyper": 5781},
    "TWI": {"base": 5888, "hyper": 5937, "promo": 5939},
    "JTL": {"base": 5995, "extras": 6074, "extras_order": EXTRAS_A},
    "LOF": {"base": 6105, "extras": 6188, "extras_order": EXTRAS_A},
    "SEC": {"base": 6333, "extras": 6364, "extras_order": EXTRAS_B},
    "LAW": {"base": 6451, "extras": 6452, "extras_order": EXTRAS_A},
    "ASH": {"base": 6591, "extras": 6642, "extras_order": EXTRAS_A},
    "HMW": {"base": 6759, "extras": 6788, "extras_order": EXTRAS_B},
}
# version officielle -> (clé, libellé, type) ; les promos (Weekly Play, tournois…) sont d'autres extensions
VERSIONS = {
    "Standard Foil": ("foil", "Foil", "foil"),
    "Hyperspace": ("hyperspace", "Hyperspace", "hyperspace"),
    "Hyperspace Foil": ("hyperspace-foil", "Hyperspace Foil", "hyperspace"),
    "Showcase": ("showcase", "Showcase", "showcase"),
    "Standard Prestige": ("prestige", "Prestige", "prestige"),
    "Foil Prestige": ("prestige-foil", "Prestige Foil", "prestige"),
    "Serialized Prestige": ("prestige-serial", "Prestige numérotée", "prestige"),
}
FOILS = {"Standard Foil", "Hyperspace Foil", "Showcase", "Foil Prestige", "Serialized Prestige"}
# numéro imprimé d'une version foil = celui de la version non foil correspondante
PRINTED = {"Hyperspace Foil": "Hyperspace", "Foil Prestige": "Standard Prestige", "Serialized Prestige": "Standard Prestige"}


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def cards(code, loc):
    out, page = [], 1
    while True:
        d = get(API.format(loc=loc, page=page, code=code))
        out += [x["attributes"] for x in d["data"]]
        if page >= d["meta"]["pagination"]["pageCount"]:
            return out
        page += 1
        time.sleep(0.4)


def n(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]", "", s)


def cm_key(name):
    # « Chancellor Palpatine // Darth Sidious, Playing Both Sides » ; « Sundari // Battle Droid »
    if " // " in name:
        left, right = name.split(" // ", 1)
        name = left + ("," + right.split(",", 1)[1] if "," in right else "")
    return n(name)


def vt(a):
    d = a["variantTypes"]["data"]
    return d[0]["attributes"]["name"] if d else ""


def attr(a, k):
    return (((a.get(k) or {}).get("data") or {}).get("attributes") or {}).get("name", "")


def img(a):
    # les fichiers du CDN officiel ont une clé qui commence par « / » (adresses en « //card_… ») ; certains
    # navigateurs ou relais fusionnent le double slash et obtiennent un refus : on l'écrit « /%2Fcard_… »
    url = (((a.get("artFront") or {}).get("data") or {}).get("attributes") or {}).get("formats", {}).get("card", {}).get("url", "")
    return re.sub(r"(cdn\.starwarsunlimited\.com)//", r"\1/%2F", url)


def name(a):
    return a["title"] + (", " + a["subtitle"] if a.get("subtitle") else "")


def base_of(a):
    b = ((a.get("variantOf") or {}).get("data") or {}).get("attributes") or {}
    return (b.get("cardNumber"), b.get("title"))


def main(code, prods):
    cmx = CM_EXP[code]
    by_exp = {}
    for p in prods:
        by_exp.setdefault(p["idExpansion"], {}).setdefault(cm_key(p["name"]), []).append(p["idProduct"])
    for d in by_exp.values():
        for ids in d.values():
            ids.sort()
    en, fr = cards(code, "en"), cards(code, "fr")
    is_card = lambda a: not re.search(r"Token|Jeton", attr(a, "type"))
    # les jetons ont leur propre numérotation (Espion n° 1, Palpatine n° 1) : on les écarte
    fr_by = {(vt(a), a["cardNumber"]): a for a in fr if is_card(a)}

    # versions rattachées à leur carte de base (variantOf : numéro + nom) ; s'il y en a deux du même type
    # (Hyperspace de promo), celle de la série principale
    extra = {}
    for a in en:
        if vt(a) in VERSIONS and is_card(a):
            slot = extra.setdefault(base_of(a), {})
            cur = slot.get(vt(a))
            if not cur or (cur["cardCount"] != a["cardCount"] and a["cardCount"] >= 250):
                slot[vt(a)] = a

    out, missing, odd = [], [], []
    std = sorted((a for a in en if vt(a) == "Standard" and is_card(a)), key=lambda a: a["cardNumber"])
    size = max(a["cardCount"] for a in std)
    for a in std:
        num = a["cardNumber"]
        if num > size:
            continue
        f = fr_by.get(("Standard", num), a)
        key = cm_key(name(a))
        vers = extra.get((num, a["title"]), {})
        types = [t for t in VERSIONS if t in vers]
        variants = [{"k": "normal", "label": "Normale", "type": "normal", "main": 1}]
        for t in types:
            k, label, typ = VERSIONS[t]
            v = {"k": k, "label": label, "type": typ}
            # numéro imprimé de la version (« pn ») quand il sort de la série de base : 353 pour l'Hyperspace du n° 80
            pa = vers.get(PRINTED.get(t, t)) or vers[t]
            if t != "Standard Foil" and pa["cardNumber"] > size:
                v["pn"] = str(pa["cardNumber"])
            if t == "Serialized Prestige":
                v["num"] = 1
            # illustration propre aux versions qui en changent (Hyperspace, Showcase, Prestige)
            if t != "Standard Foil":
                fa = fr_by.get((t, vers[t]["cardNumber"]))
                vi = (img(fa) if fa else "") or img(vers[t])
                if vi:
                    v["img"] = vi
            variants.append(v)
        by = {v["label"]: v for v in variants}

        # produits Cardmarket
        base_ids = by_exp.get(cmx["base"], {}).get(key) or []
        if base_ids:
            by["Normale"]["cm"] = base_ids[0]
        if "extras" in cmx:
            if "Foil" in by and len(base_ids) > 1:
                by["Foil"].update(cm=base_ids[1], cmf="foil", cmo=1)
            ids = by_exp.get(cmx["extras"], {}).get(key) or []
            want = [t for t in cmx["extras_order"] if t in types]
            if len(ids) == len(want):
                for t, i in zip(want, ids):
                    v = by[VERSIONS[t][1]]
                    v["cm"] = i
                    if t in FOILS:
                        v.update(cmf="foil", cmo=1)
            else:
                odd.append(f"{num} {name(a)} : {len(want)} versions, {len(ids)} produits Cardmarket")
                if ids and "Hyperspace" in want:
                    by["Hyperspace"]["cm"] = ids[0]
        else:
            if "Foil" in by and base_ids:
                by["Foil"].update(cm=base_ids[0], cmf="foil")
            hyp_ids = by_exp.get(cmx["hyper"], {}).get(key) or []
            hid = hyp_ids[0] if hyp_ids else ((by_exp.get(cmx.get("promo"), {}).get(key) or [None])[0])
            if "Hyperspace" in by and hid:
                by["Hyperspace"]["cm"] = hid
                if "Hyperspace Foil" in by:
                    by["Hyperspace Foil"].update(cm=hid, cmf="foil")
            # Cardmarket range le Showcase avec l'Hyperspace du même leader : identifiant le plus élevé ; foil uniquement
            if "Showcase" in by and len(hyp_ids) > 1:
                by["Showcase"].update(cm=hyp_ids[-1], cmf="foil")
        for v in variants:
            if not v.get("cm"):
                missing.append(f"{num} {name(a)} [{v['label']}]")
        card = {"id": f"{code.lower()}-{num}", "num": str(num), "name": name(f), "rarity": attr(f, "rarity"),
                "cat": attr(f, "type"), "img": img(f) or img(a), "variants": variants}
        if name(a) != card["name"]:
            card["nameEn"] = name(a)
        out.append(card)
    path = ROOT / "sources" / "swu" / f"{code.lower()}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"code": code, "cards": out}, ensure_ascii=False, indent=0), encoding="utf-8")
    nv = sum(len(c["variants"]) for c in out)
    print(f"{code} : {len(out)} cartes, {nv} versions, {len(missing)} sans produit Cardmarket -> {path}")
    for line in odd + missing[:15]:
        print("   ", line)


if __name__ == "__main__":
    prods = get(CM)["products"]
    for c in sys.argv[1:] or CM_EXP:
        main(c.upper(), prods)
