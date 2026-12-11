"""Star Wars Unlimited : génère sources/swu/<code>.json pour une extension, à lancer à la main
(python catalogue/swu_source.py TWI). Le build quotidien lit ce fichier et y ajoute les prix Cardmarket.

Sources :
- cartes, noms et images en français : catalogue officiel (admin.starwarsunlimited.com, API publique du site) ;
- correspondance Cardmarket (identifiants produit) : liste des produits Cardmarket, jeu n° 21.
Une carte = un numéro de la série de base ; Hyperspace, Showcase et Foil sont des versions de cette carte.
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
# extension -> identifiants d'extension Cardmarket : base, hyperspace (+ showcase), promos
CM_EXP = {"TWI": {"base": 5888, "hyper": 5937, "promo": 5939}}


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
        time.sleep(0.5)


def n(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]", "", s)


def cm_key(name):
    # « Chancellor Palpatine // Darth Sidious, Playing Both Sides » ; « Sundari // Battle Droid »
    if " // " in name:
        left, right = name.split(" // ", 1)
        name = left + ("," + right.split(",", 1)[1] if "," in right else "")
    return n(name)


def main(code):
    cmx = CM_EXP[code]
    prods = get(CM)["products"]
    by_exp = {}
    for p in prods:
        by_exp.setdefault(p["idExpansion"], {}).setdefault(cm_key(p["name"]), []).append(p["idProduct"])
    for d in by_exp.values():
        for ids in d.values():
            ids.sort()

    vt = lambda a: a["variantTypes"]["data"][0]["attributes"]["name"]
    en, fr = cards(code, "en"), cards(code, "fr")
    fr_by = {(vt(a), a["cardNumber"]): a for a in fr}
    name = lambda a: a["title"] + (", " + a["subtitle"] if a.get("subtitle") else "")
    # les fichiers du CDN officiel ont une clé qui commence par « / » (adresses en « //card_… ») ; certains
    # navigateurs ou relais fusionnent le double slash et obtiennent un refus : on l'écrit « /%2Fcard_… »
    img = lambda a: re.sub(r"(cdn\.starwarsunlimited\.com)//", r"\1/%2F",
                           (((a.get("artFront") or {}).get("data") or {}).get("attributes") or {}).get("formats", {}).get("card", {}).get("url", ""))
    attr = lambda a, k: (((a.get(k) or {}).get("data") or {}).get("attributes") or {}).get("name", "")

    # versions rattachées à leur carte de base (variantOf → numéro de base)
    # versions rattachées à leur carte de base (variantOf : numéro + nom) ; à défaut de la série principale
    # (même nombre de cartes), une version de promo est retenue
    def base_of(a):
        b = ((a.get("variantOf") or {}).get("data") or {}).get("attributes") or {}
        return (b.get("cardNumber"), b.get("title"))
    extra = {}
    for a in en:
        if vt(a) in ("Hyperspace", "Showcase") and "Token" not in attr(a, "type"):
            slot = extra.setdefault(base_of(a), {})
            cur = slot.get(vt(a))
            if not cur or (cur["cardCount"] != a["cardCount"] and a["cardCount"] >= 250):
                slot[vt(a)] = a

    out, missing = [], []
    for a in sorted((a for a in en if vt(a) == "Standard" and "Token" not in attr(a, "type")), key=lambda a: a["cardNumber"]):
        num = a["cardNumber"]
        f = fr_by.get(("Standard", num), a)
        key = cm_key(name(a))
        std = (by_exp[cmx["base"]].get(key) or [None])[0]
        hyp_ids = by_exp[cmx["hyper"]].get(key) or []
        variants = [{"k": "normal", "label": "Normale", "type": "normal", "main": 1, "cm": std}]
        if a.get("hasFoil"):
            variants.append({"k": "foil", "label": "Foil", "type": "foil", "cm": std, "cmf": "foil"})
        h = extra.get((num, a["title"]), {}).get("Hyperspace")
        if h:
            hid = hyp_ids[0] if hyp_ids else (by_exp[cmx["promo"]].get(key) or [None])[0]
            lab = "Hyperspace"
            # numéro imprimé de la version (« pn ») quand il sort de la série de base : 353 pour l'Hyperspace du n° 80
            pn = {"pn": str(h["cardNumber"])} if h["cardNumber"] > a["cardCount"] else {}
            variants.append({"k": "hyperspace", "label": lab, "type": "hyperspace", "cm": hid, **pn})
            if h.get("hasFoil"):
                variants.append({"k": "hyperspace-foil", "label": lab.replace("Hyperspace", "Hyperspace Foil"), "type": "hyperspace", "cm": hid, "cmf": "foil", **pn})
        s = extra.get((num, a["title"]), {}).get("Showcase")
        if s:
            # Cardmarket range le Showcase avec l'Hyperspace du même leader : identifiant le plus élevé ; foil uniquement
            sid = hyp_ids[-1] if len(hyp_ids) > 1 else None
            variants.append({"k": "showcase", "label": "Showcase", "type": "showcase", "cm": sid, "cmf": "foil",
                             **({"pn": str(s["cardNumber"])} if s["cardNumber"] > a["cardCount"] else {})})
        for v in variants:
            if not v.get("cm"):
                v.pop("cm", None)
                v.pop("cmf", None)
                missing.append(f"{num} {name(a)} [{v['label']}]")
        card = {"id": f"{code.lower()}-{num}", "num": str(num), "name": name(f), "rarity": attr(f, "rarity"),
                "cat": attr(f, "type"), "img": img(f) or img(a), "variants": variants}
        if name(a) != card["name"]:
            card["nameEn"] = name(a)
        out.append(card)
    path = ROOT / "sources" / "swu" / f"{code.lower()}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"code": code, "cards": out}, ensure_ascii=False, indent=0), encoding="utf-8")
    print(f"{code} : {len(out)} cartes -> {path}")
    print(f"sans produit Cardmarket ({len(missing)}) :", *missing, sep="\n  ")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "TWI")
