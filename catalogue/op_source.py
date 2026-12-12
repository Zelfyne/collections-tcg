"""One Piece Card Game : génère sources/op/<id>.json pour les extensions sorties en français, à lancer à la main
(python catalogue/op_source.py, ou python catalogue/op_source.py op18 pour une seule). Le build quotidien lit ces
fichiers et y ajoute les prix Cardmarket.

Sources :
- cartes, noms et raretés en français : liste officielle fr.onepiece-cardgame.com (le français existe depuis OP-09) ;
  noms anglais : en.onepiece-cardgame.com ;
- images : Limitless TCG (scans anglais) ; le site officiel interdit l'affichage de ses images sur un autre site
  (en-tête Cross-Origin-Resource-Policy: same-site), on ne les utilise donc pas ;
- correspondance Cardmarket : liste des produits, jeu n° 18. Cardmarket vend les cartes françaises sous l'extension
  anglaise (la langue est un critère de l'offre) ; les versions d'un même code y sont rangées dans l'ordre du site
  officiel (normale, _p1, _p2…), ce qui se vérifie sur les prix.
Une carte = un code (OP09-001) ; parallèles et SP sont des versions de cette carte. Les cartes SP d'un autre code
(rééditions glissées dans les boosters) sont des cartes de l'extension où elles sortent.
"""
import html
import json
import re
import sys
import time
import urllib.request
from collections import OrderedDict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UA = "CollectionsTCG/1.0 (+https://github.com/Zelfyne/collections-tcg)"
OFFICIAL = "https://{lang}.onepiece-cardgame.com/cardlist/?series={series}"
LIMITLESS = "https://onepiece.limitlesstcg.com/cards/{slug}"
CM = "https://downloads.s3.cardmarket.com/productCatalog/productList/products_singles_18.json"

# id -> (n° de série du site officiel, sans le préfixe de langue 622 / 569 ; page Limitless ; extension Cardmarket)
SETS = {
    "op09": ("109", "op09-emperors-in-the-new-world", 5755),
    "op10": ("110", "op10-royal-blood", 5974),
    "op11": ("111", "op11-a-fist-of-divine-speed", 6033),
    "op12": ("112", "op12-legacy-of-the-master", 6186),
    "op13": ("113", "op13-carrying-on-his-will", 6187),
    "op14": ("114", "op14-the-azure-seas-seven", 6432),
    "op15": ("115", "op15-adventure-on-kamis-island", 6456),
    "op16": ("116", "op16-the-time-of-battle", 6457),
    "op17": ("117", "op17-the-worlds-strongest-warriors", 6492),
    "op18": ("118", "op18-the-dominance-of-god", 6772),
    "eb02": ("202", "eb02-anime-25th-collection", 6028),
    "eb03": ("203", "eb03-one-piece-heroines-edition", 6449),
    "eb05": ("205", "eb05-one-piece-heroines-edition-vol-2", 6562),
}
# codes où l'ordre Cardmarket ne suit pas celui du site officiel (vérifié avec les prix affichés par Limitless) :
# OP13-119 a un produit de plus (version de tournoi), placé avant les deux « manga »
CM_FIX = {"OP13-119": [857342, 857343, 857346, 857347, 857344]}
RARETE = {"L": "Leader", "C": "Commune", "UC": "Peu commune", "R": "Rare", "SR": "Super rare", "SEC": "Secrète rare",
          "SP CARD": "SP", "TR": "Treasure rare", "P": "Promo"}
TYPE = {"LEADER": "Leader", "PERSONNAGE": "Personnage", "ÉVÉNEMENT": "Événement", "LIEU": "Lieu"}


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=90) as r:
        return r.read().decode("utf-8")


def official(lang, series):
    """[{id, code, rar, type, name}] dans l'ordre du site ; id = code, ou code_p1, code_p2…"""
    h = get(OFFICIAL.format(lang=lang, series=series))
    out = []
    for m in re.finditer(r'<dl class="modalCol" id="([^"]+)">(.*?)</dl>', h, re.S):
        id_, b = m.groups()
        info = re.findall(r"<span>(.*?)</span>", re.search(r'class="infoCol">(.*?)</div>', b, re.S).group(1))
        name = html.unescape(re.search(r'class="cardName">(.*?)</div>', b, re.S).group(1)).strip()
        out.append({"id": id_, "code": info[0], "rar": info[1], "type": html.unescape(info[2]), "name": name})
    return out


def limitless(slug):
    """id officiel (OP09-001, OP09-001_p1…) -> image ; une carte SP d'un autre code peut porter un autre suffixe."""
    h = get(LIMITLESS.format(slug=slug))
    return {m.group(2): m.group(0) for m in re.finditer(
        r"https://limitlesstcg\.nyc3\.cdn\.digitaloceanspaces\.com/one-piece/([A-Z0-9]+)/([A-Z0-9]+-\d+(?:_[a-z]\d+)?)_EN\.webp", h)}


def base_image(code):
    url = f"https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/one-piece/{code.split('-')[0]}/{code}_EN.webp"
    try:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=30) as r:
            return url if r.status == 200 else ""
    except OSError:
        return ""


def order(id_):
    if "_" not in id_:
        return (0, 0)
    s = id_.split("_")[1]
    return (1 if s[0] == "p" else 2, int(s[1:]))


def labels(vs):
    """Normale, Parallèle, Parallèle 2…, SP, Treasure rare."""
    out, n = [], {}
    for v in vs:
        if "_" not in v["id"]:
            out.append(("normal", "Normale", "normal"))
            continue
        kind = {"SP CARD": ("SP", "sp"), "TR": ("Treasure rare", "tr")}.get(v["rar"], ("Parallèle", "parallel"))
        n[kind[0]] = n.get(kind[0], 0) + 1
        out.append((v["id"].split("_")[1], kind[0] + (f" {n[kind[0]]}" if n[kind[0]] > 1 else ""), kind[1]))
    return out


def build(sid, prods):
    series, slug, exp = SETS[sid]
    fr = official("fr", "622" + series)
    time.sleep(1)
    en = {x["id"]: x["name"] for x in official("en", "569" + series)}
    time.sleep(1)
    imgs = limitless(slug)
    time.sleep(1)
    cm = {}
    for p in prods:
        m = re.search(r"\(([A-Z0-9]+-\d+)\)\s*$", p["name"])
        if m and p["idExpansion"] == exp:
            cm.setdefault(m.group(1), []).append(p["idProduct"])

    by_code = OrderedDict()
    for x in fr:
        by_code.setdefault(x["code"], []).append(x)
    cards, missing, odd = [], [], []
    for code, vs in by_code.items():
        vs.sort(key=lambda x: order(x["id"]))
        ids = CM_FIX.get(code) or sorted(cm.get(code, []))
        if len(ids) != len(vs):
            odd.append(f"{code} : {len(vs)} versions, {len(ids)} produits Cardmarket")
            ids = ids[:1] if "_" not in vs[0]["id"] else []
        variants = []
        for i, (v, (k, label, typ)) in enumerate(zip(vs, labels(vs))):
            var = {"k": k, "label": label, "type": typ}
            if i == 0:
                var["main"] = 1
            if i < len(ids):
                var["cm"] = ids[i]
            else:
                missing.append(f"{v['id']} {v['name']} [{label}]")
            img = imgs.get(v["id"])
            if not img:
                # carte d'un autre code : Limitless la numérote dans sa propre suite (OP06-119_p1 -> _p2…)
                cands = [u for i2, u in imgs.items() if i2.startswith(code + "_")]
                img = cands[0] if len(cands) == 1 and len(vs) == 1 else ""
            if not img and i == 0:
                # à défaut, l'illustration de base du même code (autre dessin, mais la bonne carte)
                img = base_image(code)
            if img:
                var["img"] = img
            variants.append(var)
        b = vs[0]
        card = {"id": f"{sid}-{code.lower()}", "num": code, "name": b["name"], "rarity": RARETE.get(b["rar"], b["rar"]),
                "cat": TYPE.get(b["type"], b["type"].capitalize()), "imgLang": "en",
                "img": next((v["img"] for v in variants if v.get("img")), ""), "variants": variants}
        # l'image de la carte est celle de sa première version : inutile de la répéter
        if variants[0].get("img") == card["img"]:
            variants[0].pop("img")
        name_en = en.get(b["id"]) or next((en[i] for i in en if i.split("_")[0] == code), "")
        if name_en and name_en != card["name"]:
            card["nameEn"] = name_en
        if not card["img"]:
            missing.append(f"{code} : pas d'image")
        cards.append(card)
    path = ROOT / "sources" / "op" / f"{sid}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"code": sid.upper(), "cards": cards}, ensure_ascii=False, indent=0), encoding="utf-8")
    nv = sum(len(c["variants"]) for c in cards)
    print(f"{sid} : {len(cards)} cartes, {nv} versions -> {path}")
    for line in odd + missing:
        print("   ", line)


def main(only):
    prods = json.loads(get(CM))["products"]
    for sid in only or SETS:
        build(sid, prods)


if __name__ == "__main__":
    main(sys.argv[1:])
