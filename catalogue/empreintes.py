#!/usr/bin/env python3
"""Empreintes visuelles des cartes, pour les reconnaître avec l'appareil photo (js/scan.js).

1. Chaque illustration du catalogue est réduite à 288 nombres : relief de luminosité (12 × 16 cases) et couleurs
   (6 × 8 cases × 2).
2. Les cartes d'un même jeu partagent leur maquette (cadre, bloc de texte…), ce qui ne prouve rien : une projection
   propre à chaque jeu retire ces ressemblances et ne garde que les DIM nombres les plus parlants (analyse en
   composantes principales, « blanchie »). Elle est calculée une fois, puis figée et livrée avec les empreintes.
3. Chaque nombre est arrondi sur 4 bits : 64 octets par illustration.
Le téléphone fait le même calcul sur l'image filmée et cherche la plus proche ; aucune photo ne quitte l'appareil.
L'étape 1 doit rester identique à js/scan.js.

Produit dans data/empreintes/ :
- <licence>.bin : moyenne et projection (nombres 32 bits), puis les empreintes ;
- <licence>.json : les cartes de chaque extension et le rang de leur empreinte (une même image peut servir plusieurs cartes) ;
- <licence>.cles.json : adresse abrégée de chaque image, pour ne télécharger que les nouvelles aux passages suivants.
La version est inscrite dans data/index.json (« scan »).
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

DATA = Path(__file__).resolve().parent.parent / "data"
OUT = DATA / "empreintes"
FORMAT = 1  # à changer (ici et dans js/scan.js) si le calcul change : tout est alors recalculé
W, H, CW, CH = 12, 16, 6, 8
NL, NC = W * H, CW * CH * 2
RAW, DIM = NL + NC, 128
NOISE_L, NOISE_C = 2.0, 8.0  # bruit attendu, en part de la variance : fort pour la couleur (reflets, lumière chaude)
HEAD = 4 * RAW * (1 + DIM)
BLANK = {("magic", "unk"), ("magic", "ounk")}  # prototypes « Unknown Event », presque vierges : ressemblent à tout
UA = {"User-Agent": "collections-tcg-catalogue/1.0"}


def small(url: str) -> str:
    """Adresse de la plus petite version utile de l'image (comme imageUrl() dans js/catalogue.js)."""
    if "assets.tcgdex.net" in url:
        return f"{url}/low.webp"
    if "cdn.starwarsunlimited.com" in url:
        return url.replace("%2Fcard_", "%2Fxxsmall_").replace("/card_", "/xxsmall_")
    if "cmsassets.rgpub.io" in url:
        return url.replace("&w=600", "&w=240")
    return url.replace("/normal/", "/small/")


def blur5(a: np.ndarray) -> np.ndarray:
    p = np.pad(a, 2, mode="symmetric")
    return sum(p[i:i + a.shape[0], j:j + a.shape[1]] for i in range(5) for j in range(5)) / 25


def blocks(a: np.ndarray, n: int) -> np.ndarray:
    return a.reshape(a.shape[0] // n, n, a.shape[1] // n, n, -1).mean((1, 3))


def upright(im: Image.Image) -> np.ndarray:
    """Image détourée (certains visuels ont un bord transparent), debout, en 48 × 64."""
    if im.mode in ("RGBA", "LA", "P"):
        im = im.convert("RGBA")
        box = im.getchannel("A").point(lambda a: 255 * (a > 127)).getbbox()
        a = np.asarray(im.crop(box) if box else im).astype(np.float32)
        m = a[..., 3:] / 255
        mean = (a[..., :3] * m).sum((0, 1)) / max(m.sum(), 1)
        im = Image.fromarray((a[..., :3] * m + mean * (1 - m)).round().astype(np.uint8))
    im = im.convert("RGB")
    if im.width > im.height:  # carte couchée : toujours comparée debout
        im = im.transpose(Image.Transpose.ROTATE_270)
    return np.asarray(im.resize((48, 64), Image.Resampling.BOX))


def describe(small_rgb: np.ndarray) -> np.ndarray:
    a = small_rgb.astype(np.float64)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    lum = blocks(.3 * r + .59 * g + .11 * b, 4)[..., 0]
    mean = blur5(lum)
    rel = (lum - mean) / (np.sqrt(blur5((lum - mean) ** 2)) + 14)
    col = blocks(np.stack([r - g, (r + g) / 2 - b], -1), 8)
    col = col - col.mean((0, 1))
    col = col / (np.sqrt((col ** 2).mean()) + 10)
    return np.concatenate([rel.ravel(), col.ravel()]).astype(np.float32)


def fit(raw: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Moyenne et projection d'un jeu : (RAW,), (DIM, RAW)."""
    mu = raw.mean(0)
    x = (raw - mu).astype(np.float64)
    cov = x.T @ x / len(x)
    var = np.diag(cov)
    d = 1 / np.sqrt(np.concatenate([np.full(NL, var[:NL].mean() * NOISE_L), np.full(NC, var[NL:].mean() * NOISE_C)]) + 1e-9)
    lam, vec = np.linalg.eigh(cov * d[:, None] * d)
    top = np.argsort(-lam)[:DIM]
    return mu.astype(np.float32), ((vec[:, top] / np.sqrt(lam[top].clip(0) + 1)).T * d).astype(np.float32)


def pack(raw: np.ndarray, mu: np.ndarray, proj: np.ndarray) -> list[bytes]:
    v = (raw - mu) @ proj.T
    v /= np.linalg.norm(v, axis=1, keepdims=True) + 1e-9
    q = np.clip(np.floor(v * np.sqrt(DIM) * 7 / 2.5 + .5), -7, 7).astype(np.int16) + 8
    return [bytes(x) for x in ((q[:, 0::2] << 4) | q[:, 1::2]).astype(np.uint8)]


def fetch(url: str) -> np.ndarray | None:
    for i in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(small(url), headers=UA), timeout=20) as r:
                return describe(upright(Image.open(io.BytesIO(r.read()))))
        except urllib.error.HTTPError as e:
            if e.code in (403, 404, 410):
                return None
        except Exception:  # réseau ou image illisible
            pass
        time.sleep(1 + i * 2)
    return None


def wanted(lic: str) -> list[tuple[str, str, str, str]]:
    """(extension, carte, version, image) : la carte, puis ses versions qui ont leur propre illustration.
    Une réédition à l'identique (champ « same » : même illustration, même cadre) reprend l'image de la première."""
    first: dict[str, str] = {}
    out = []
    for f in sorted((DATA / "catalogue" / lic).glob("*.json")):
        if (lic, f.stem) in BLANK:
            continue
        s = json.loads(f.read_text(encoding="utf-8"))
        for c in s.get("cards", []):
            seen = set()
            for vk, url in [("", c.get("img"))] + [(v["k"], v.get("img")) for v in c.get("variants", [])]:
                if url and url not in seen:
                    seen.add(url)
                    if c.get("same") and not vk:
                        url = first.setdefault(c["same"], url)
                    out.append((f.stem, c["id"], vk, url))
    return out


def key(url: str) -> str:
    return hashlib.sha1(url.encode()).hexdigest()[:10]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="une seule licence")
    ap.add_argument("--minutes", type=float, default=20, help="durée maximale ; le reste attend le prochain passage")
    ap.add_argument("--workers", type=int, default=10)
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    end = time.time() + args.minutes * 60
    index = json.loads((DATA / "index.json").read_text(encoding="utf-8"))
    scan = dict(index.get("scan") or {})
    for lic in sorted(p.name for p in (DATA / "catalogue").iterdir() if p.is_dir()):
        if args.only and lic != args.only:
            continue
        todo = wanted(lic)
        if not todo:
            continue
        jf, bf, kf = OUT / f"{lic}.json", OUT / f"{lic}.bin", OUT / f"{lic}.cles.json"
        have: dict[str, bytes] = {}
        proj = None
        urls = {key(u): u for *_, u in todo}
        meta = json.loads(jf.read_text(encoding="utf-8")) if jf.exists() and bf.exists() and kf.exists() else {}
        # projection calculée sur « fit » images ; si le jeu a beaucoup grandi depuis, on recommence tout avec une nouvelle
        base = meta.get("fit", 0)
        if meta.get("format") == FORMAT and len(urls) < 8 * base:
            data = bf.read_bytes()
            head = np.frombuffer(data[:HEAD], "<f4").reshape(1 + DIM, RAW)
            proj = (head[0], head[1:])
            have = {k: data[HEAD + i * DIM // 2:HEAD + (i + 1) * DIM // 2] for i, k in enumerate(json.loads(kf.read_text(encoding="utf-8")))}
        miss = [k for k in urls if k not in have]
        with ThreadPoolExecutor(args.workers) as ex:
            got = [(k, r) for k, r in zip(miss, ex.map(lambda k: fetch(urls[k]) if time.time() < end else None, miss)) if r is not None]
        if got:
            raw = np.stack([r for _, r in got])
            if proj is None:
                if len(got) < 2 * DIM:
                    continue
                proj, base = fit(raw), len(got)
            have.update(zip([k for k, _ in got], pack(raw, *proj)))
        rank: dict[str, int] = {}
        sets: dict[str, list] = {}
        for sid, cid, vk, url in todo:
            k = key(url)
            if k in have:
                sets.setdefault(sid, []).append([cid, vk, rank.setdefault(k, len(rank))])
        print(f"{lic} : {len(rank)} empreintes sur {len(urls)} images ({len(got)} nouvelles)", flush=True)
        if not rank:
            continue
        text = json.dumps({"format": FORMAT, "fit": base, "sets": list(sets.items())}, ensure_ascii=False, separators=(",", ":"))
        data = np.vstack([proj[0][None], proj[1]]).astype("<f4").tobytes() + b"".join(have[k] for k in rank)
        jf.write_text(text, encoding="utf-8")
        kf.write_text(json.dumps(list(rank), separators=(",", ":")), encoding="utf-8")
        bf.write_bytes(data)
        scan[lic] = {"v": hashlib.sha1(text.encode() + data).hexdigest()[:10], "n": len(rank)}
    index["scan"] = scan
    (DATA / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=0), encoding="utf-8")


if __name__ == "__main__":
    sys.exit(main())
