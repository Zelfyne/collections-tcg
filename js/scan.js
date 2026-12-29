// Reconnaissance d'une carte par son illustration, entièrement sur l'appareil.
// Chaque image du catalogue a une « empreinte » de 128 nombres (catalogue/empreintes.py) ; on calcule la même
// sur l'image filmée et on cherche la plus proche. Le calcul doit rester identique des deux côtés.
// Pas de DOM ici : ce module tourne dans un worker (js/scan-worker.js) et se teste avec Node.

export const FORMAT = 1;
const W = 12, H = 16, CW = 6, CH = 8;
const NL = W * H, NC = CW * CH * 2, RAW = NL + NC, DIM = 128, WORDS = DIM / 32;
const RATIO = 88 / 63; // hauteur / largeur d'une carte

/** Seuils : ressemblance minimale, et avance minimale sur la première carte vraiment différente. */
export const MIN_SCORE = 0.48, MIN_MARGIN = 0.1;
/** Au-delà, deux images du catalogue montrent la même illustration (réédition). */
const TWIN = 0.75;

/**
 * Empreintes d'un jeu : n images, Q (128 petits entiers par image), N (échelle), B (signes, pour le premier tri),
 * cards[k] = cartes qui portent l'image k [{set, id, vk}], mu et P (moyenne et projection à appliquer à l'image filmée).
 */
export function readDb(meta, buf) {
  if (meta.format !== FORMAT) throw new Error('Mettez l’appli à jour pour utiliser le scanner.');
  const head = new Float32Array(buf, 0, RAW * (1 + DIM)), raw = new Uint8Array(buf, head.byteLength), n = (raw.length * 2) / DIM;
  const cards = Array.from({ length: n }, () => []);
  for (const [set, rows] of meta.sets) for (const [id, vk, k] of rows) cards[k]?.push({ set, id, vk });
  if (n !== Math.floor(n) || !cards.at(-1)?.length) throw new Error('Données de reconnaissance incomplètes.');
  const db = { n, cards, mu: head.subarray(0, RAW), P: head.subarray(RAW), Q: new Int8Array(n * DIM), N: new Float32Array(n), B: new Int32Array(n * WORDS) };
  for (let k = 0; k < n; k++) {
    const q = db.Q.subarray(k * DIM, (k + 1) * DIM);
    let s = 0;
    for (let j = 0; j < DIM; j++) { const b = raw[(k * DIM + j) >> 1]; q[j] = (j & 1 ? b & 15 : b >> 4) - 8; s += q[j] * q[j]; }
    db.N[k] = 1 / (Math.sqrt(s) || 1);
    bits(q, db.B, k * WORDS);
  }
  return db;
}

/** Signes des nombres, 32 par entier : premier tri très rapide. */
function bits(v, B, o) {
  for (let w = 0; w < WORDS; w++) { let b = 0; for (let j = 0; j < 32; j++) if (v[w * 32 + j] > 0) b |= 1 << j; B[o + w] = b; }
}
const pop = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };

const lum = new Float64Array(NL), tmp = new Float64Array(NL), dev = new Float64Array(NL), col = new Float64Array(NC), raw = new Float64Array(RAW);
const refl = (i, n) => (i < 0 ? -1 - i : i >= n ? 2 * n - 1 - i : i);
function blur5(src, dst) {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let i = -2; i <= 2; i++) { const r = refl(y + i, H) * W; for (let j = -2; j <= 2; j++) s += src[r + refl(x + j, W)]; }
      dst[y * W + x] = s / 25;
    }
  }
}

/** Empreinte de la zone p = {cx, cy, w, r} (centre, largeur, angle en radians) d'une image {data (RGBA), w, h}. */
export function describe(f, p, db, out = new Float32Array(DIM)) {
  const { data, w, h } = f, cos = Math.cos(p.r), sin = Math.sin(p.r), pw = p.w / 48, ph = (p.w * RATIO) / 64;
  lum.fill(0); col.fill(0);
  for (let y = 0; y < 64; y++) {
    const v = (y - 31.5) * ph, ly = (y >> 2) * W, cy = (y >> 3) * CW;
    for (let x = 0; x < 48; x++) {
      const u = (x - 23.5) * pw;
      let fx = p.cx + u * cos - v * sin, fy = p.cy + u * sin + v * cos;
      fx = fx < 0 ? 0 : fx > w - 1.001 ? w - 1.001 : fx;
      fy = fy < 0 ? 0 : fy > h - 1.001 ? h - 1.001 : fy;
      const x0 = fx | 0, y0 = fy | 0, a = fx - x0, b = fy - y0;
      const i = (y0 * w + x0) * 4, k = i + w * 4;
      const c0 = (1 - a) * (1 - b), c1 = a * (1 - b), c2 = (1 - a) * b, c3 = a * b;
      const R = data[i] * c0 + data[i + 4] * c1 + data[k] * c2 + data[k + 4] * c3;
      const G = data[i + 1] * c0 + data[i + 5] * c1 + data[k + 1] * c2 + data[k + 5] * c3;
      const B = data[i + 2] * c0 + data[i + 6] * c1 + data[k + 2] * c2 + data[k + 6] * c3;
      lum[ly + (x >> 2)] += (0.3 * R + 0.59 * G + 0.11 * B) / 16;
      const c = (cy + (x >> 3)) * 2;
      col[c] += (R - G) / 64;
      col[c + 1] += ((R + G) / 2 - B) / 64;
    }
  }
  blur5(lum, tmp);
  for (let i = 0; i < NL; i++) { lum[i] -= tmp[i]; dev[i] = lum[i] * lum[i]; }
  blur5(dev, tmp);
  for (let i = 0; i < NL; i++) raw[i] = lum[i] / (Math.sqrt(tmp[i]) + 14);
  let m0 = 0, m1 = 0, s = 0;
  for (let i = 0; i < NC; i += 2) { m0 += col[i]; m1 += col[i + 1]; }
  m0 /= NC / 2; m1 /= NC / 2;
  for (let i = 0; i < NC; i += 2) { col[i] -= m0; col[i + 1] -= m1; s += col[i] * col[i] + col[i + 1] * col[i + 1]; }
  s = 1 / (Math.sqrt(s / NC) + 10);
  for (let i = 0; i < NC; i++) raw[NL + i] = col[i] * s;
  for (let i = 0; i < RAW; i++) raw[i] -= db.mu[i];
  let z = 0;
  for (let i = 0; i < DIM; i++) {
    let t = 0;
    for (let j = 0, q = i * RAW; j < RAW; j++) t += db.P[q + j] * raw[j];
    out[i] = t; z += t * t;
  }
  z = 1 / (Math.sqrt(z) || 1);
  for (let i = 0; i < DIM; i++) out[i] *= z;
  return out;
}

/** Ressemblance (cosinus) entre l'image k du catalogue et l'empreinte d. */
function sim(db, k, d) {
  const { Q } = db, o = k * DIM;
  let a = 0;
  for (let j = 0; j < DIM; j++) a += Q[o + j] * d[j];
  return a * db.N[k];
}

const buf = new Float32Array(DIM);
const move = (p, d) => ({ cx: p.cx + d[0] * p.w, cy: p.cy + d[1] * p.w, w: p.w * d[2], r: p.r + d[3] });

/** Ajuste le cadrage au plus près de la carte k. */
export function refine(f, p, k, db, rounds = 3, step = 1) {
  let v = sim(db, k, describe(f, p, db, buf));
  const st = [0.03 * step, 0.03 * step, 0.035 * step, 0.035 * step];
  for (let n = 0; n < rounds; n++) {
    for (let i = 0; i < 4; i++) {
      for (const s of [-1, 1]) {
        const d = [0, 0, 1, 0];
        d[i] += s * st[i];
        const q = move(p, d), z = sim(db, k, describe(f, q, db, buf));
        if (z > v) { v = z; p = q; break; }
      }
    }
    for (let i = 0; i < 4; i++) st[i] *= 0.6;
  }
  return { k, v, p };
}

const GRID = [];
for (const s of [0.92, 1, 1.08]) for (const y of [-0.07, 0, 0.07]) for (const x of [-0.06, 0, 0.06]) GRID.push([x, y, s, 0]);

/** Meilleure carte pour la zone p : {k, v, p, margin, alt:[k…]} ; alt = cartes à l'illustration quasi identique. */
export function search(f, p, db, top = 24) {
  const { n, B } = db, near = new Uint16Array(n).fill(999), from = new Uint8Array(n), count = new Uint32Array(DIM + 1), D = [];
  const go = (turn) => GRID.forEach((g, i) => {
    const d = describe(f, { ...move(p, g), r: p.r + turn }, db, new Float32Array(DIM)), q = new Int32Array(WORDS), c = i + (turn ? 128 : 0);
    D[c] = d;
    bits(d, q, 0);
    for (let k = 0, o = 0; k < n; k++, o += WORDS) {
      let h = 0;
      for (let w = 0; w < WORDS; w++) h += pop(B[o + w] ^ q[w]);
      if (h < near[k]) { near[k] = h; from[k] = c; }
    }
  });
  // les 300 cartes les plus proches d'après les signes, puis comparaison exacte
  const leaders = () => {
    count.fill(0);
    for (let k = 0; k < n; k++) count[near[k]]++;
    let lim = 0;
    for (let t = 0; lim < DIM && (t += count[lim]) < 300;) lim++;
    const l = [];
    for (let k = 0; k < n; k++) if (near[k] <= lim) l.push({ k, v: sim(db, k, D[from[k]]) });
    return l.sort((a, b) => b.v - a.v).slice(0, top);
  };
  go(0);
  let l = leaders();
  if (l[0].v < 0.3) { go(Math.PI); l = leaders(); } // carte rangée à l'envers
  return judge(f, l.map(({ k }) => ({ k, p: { ...move(p, GRID[from[k] & 127]), r: p.r + (from[k] & 128 ? Math.PI : 0) } })), db);
}

/** Départage des candidates [{k, p}] : cadrage affiné vite pour toutes, puis à fond pour les meilleures. */
export function judge(f, list, db) {
  const byV = (a, b) => b.v - a.v;
  const quick = list.map((x) => refine(f, x.p, x.k, db, 2)).sort(byV);
  const r = quick.slice(0, 9).map((x) => refine(f, x.p, x.k, db, 3, 0.5)).sort(byV);
  const b = r[0], own = db.Q.subarray(b.k * DIM, (b.k + 1) * DIM);
  const same = (x) => db.cards[x.k].some((c) => db.cards[b.k].some((e) => c.id === e.id && c.set === e.set));
  const twin = (x) => same(x) || sim(db, x.k, own) * db.N[b.k] > TWIN; // autre version, ou réédition avec la même image
  const other = r.find((x) => x !== b && !twin(x));
  return { ...b, margin: b.v - (other ? other.v : 0), alt: r.filter((x) => x !== b && twin(x) && x.v > b.v - 0.06).map((x) => x.k), list: quick };
}

/**
 * Suivi d'une grille de cases d'une image à l'autre. Une carte est affichée quand deux images successives
 * donnent la même réponse (ou une seule, très nette) ; ensuite on ne vérifie plus qu'elle, ce qui est rapide.
 */
export class Tracker {
  constructor(db) { this.db = db; this.cells = []; this.next = 0; }

  /** cells : [{cx, cy, w}] attendues ; budget : temps de calcul par image (ms). */
  step(f, cells, budget = 220, now = () => performance.now()) {
    const t0 = now(), S = this.cells;
    if (S.length !== cells.length) { this.cells = cells.map(() => ({})); return this.step(f, cells, budget, now); }
    S.forEach((c, i) => {
      if (!c.hit) return;
      const r = refine(f, c.hit.p, c.hit.k, this.db, 2, 0.7);
      const far = Math.hypot(r.p.cx - cells[i].cx, r.p.cy - cells[i].cy) > cells[i].w * 0.45;
      if (r.v > MIN_SCORE - 0.03 && r.v > c.hit.v * 0.6 && !far) { c.hit = { ...c.hit, ...r, v: Math.max(r.v, c.hit.v * 0.97) }; c.miss = 0; }
      else if (++c.miss > 2) S[i] = {};
    });
    const shift = drift(cells, S);
    for (let n = 0; n < cells.length; n++) {
      const i = this.next++ % cells.length, c = S[i];
      if (c.hit) continue;
      if (n && now() - t0 > budget) { this.next--; break; }
      // deuxième image : on ne redépartage que les candidates de la première, c'est bien plus rapide
      const r = c.list ? judge(f, c.list, this.db) : search(f, { ...shift(cells[i]), r: 0 }, this.db);
      const ok = r.v >= MIN_SCORE && r.margin >= MIN_MARGIN;
      if (ok && ((r.v > 0.62 && r.margin > 0.2) || c.maybe === r.k)) S[i] = { hit: { ...r, list: null }, miss: 0 };
      else S[i] = ok ? { maybe: r.k, list: r.list } : {};
    }
    return this.cells.map((c) => c.hit || null);
  }
}

/** Décalage commun de la page d'après les cartes déjà trouvées (position + échelle + biais, amorti). */
function drift(cells, S) {
  const pts = [];
  S.forEach((c, i) => { if (c.hit) pts.push([cells[i], c.hit.p]); });
  if (!pts.length) return (c) => c;
  const u = cells[0].w, mx = pts.reduce((a, [c]) => a + c.cx, 0) / pts.length, my = pts.reduce((a, [c]) => a + c.cy, 0) / pts.length;
  const fit = (get) => {
    const m = pts.reduce((a, q) => a + get(q), 0) / pts.length;
    let xx = 1, yy = 1, xy = 0, xd = 0, yd = 0; // 1 : amortissement, en largeurs de carte²
    for (const q of pts) { const x = (q[0].cx - mx) / u, y = (q[0].cy - my) / u, d = get(q) - m; xx += x * x; yy += y * y; xy += x * y; xd += x * d; yd += y * d; }
    const det = xx * yy - xy * xy, a = (xd * yy - yd * xy) / det, b = (yd * xx - xd * xy) / det;
    return (c) => m + a * ((c.cx - mx) / u) + b * ((c.cy - my) / u);
  };
  const fx = fit(([c, p]) => p.cx - c.cx), fy = fit(([c, p]) => p.cy - c.cy), fw = pts.reduce((a, [c, p]) => a + p.w / c.w, 0) / pts.length;
  return (c) => ({ cx: c.cx + fx(c), cy: c.cy + fy(c), w: c.w * fw });
}
