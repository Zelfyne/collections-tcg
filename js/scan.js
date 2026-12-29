// Reconnaissance d'une carte par son illustration, entièrement sur l'appareil.
// Chaque image du catalogue a une « empreinte » de 128 nombres (catalogue/empreintes.py) ; on calcule la même
// sur l'image filmée et on cherche la plus proche. Le calcul doit rester identique des deux côtés.
// Pas de DOM ici : ce module tourne dans un worker (js/scan-worker.js) et se teste avec Node.

import { WASM } from './scan-simd.js';

export const FORMAT = 1;
const W = 12, H = 16, CW = 6, CH = 8;
const NL = W * H, NC = CW * CH * 2, RAW = NL + NC, DIM = 128, WORDS = DIM / 32;
const RATIO = 88 / 63; // hauteur / largeur d'une carte
const SLOTS = 2048, KEEP = 64; // empreintes gardées pendant l'examen d'une image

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
  const db = memory(n);
  db.cards = cards;
  db.mu.set(head.subarray(0, RAW));
  db.P.set(head.subarray(RAW));
  for (let k = 0; k < n; k++) {
    const q = db.Q.subarray(k * DIM, (k + 1) * DIM);
    let s = 0;
    for (let j = 0; j < DIM; j++) { const b = raw[(k * DIM + j) >> 1]; q[j] = (j & 1 ? b & 15 : b >> 4) - 8; s += q[j] * q[j]; }
    db.N[k] = 1 / (Math.sqrt(s) || 1);
    bits(q, db.B, k * WORDS);
  }
  return db;
}

/** Tableaux de la base ; dans la mémoire du module WebAssembly quand le navigateur le permet (5 à 10 fois plus rapide). */
function memory(n) {
  let at = 0;
  const lay = (bytes) => { const o = at; at = (at + bytes + 15) & ~15; return o; };
  let bin = null;
  try { bin = SIMD && new WebAssembly.Module(Uint8Array.from(atob(WASM), (c) => c.charCodeAt(0))); } catch (e) { /* calcul en JavaScript */ }
  const mem = bin && new WebAssembly.Memory({ initial: 20 });
  const x = bin && new WebAssembly.Instance(bin, { env: { memory: mem } }).exports;
  if (x) lay(x.__heap_base.value);
  const o = { mu: lay(RAW * 4), P: lay(RAW * DIM * 4), Q: lay(n * DIM), N: lay(n * 4), B: lay(n * 16), near: lay(n * 2), from: lay(n * 2), D: lay(SLOTS * DIM * 4), S: lay(16) };
  const db = { n, x, mem, o, end: at, used: 0, cache: new Map(), room: 0 };
  view(db, mem ? grow(mem, at) : new ArrayBuffer(at));
  return db;
}
let SIMD = true;
/** Pour les tests : comparer avec le calcul en JavaScript. */
export const useSimd = (on) => { SIMD = on; };
function grow(mem, bytes) {
  const more = Math.ceil((bytes - mem.buffer.byteLength) / 65536);
  if (more > 0) mem.grow(more);
  return mem.buffer;
}
function view(db, b) {
  const { n, o } = db;
  db.mu = new Float32Array(b, o.mu, RAW); db.P = new Float32Array(b, o.P, RAW * DIM);
  db.Q = new Int8Array(b, o.Q, n * DIM); db.N = new Float32Array(b, o.N, n); db.B = new Int32Array(b, o.B, n * WORDS);
  db.near = new Uint16Array(b, o.near, n); db.from = new Uint16Array(b, o.from, n);
  db.D = new Float32Array(b, o.D, SLOTS * DIM); db.S = new Int32Array(b, o.S, WORDS);
}
/** Nouvelle image à examiner. */
function load(f, db) {
  if (db.frame === f) return;
  db.frame = f;
  db.cache.clear(); db.used = 0;
  if (!db.x) return;
  const n = f.w * f.h, px = db.end, src = px + n * 16;
  if (n > db.room) { view(db, grow(db.mem, src + n * 4)); db.room = n; }
  new Uint8Array(db.mem.buffer, src, n * 4).set(f.data);
  db.x.init(db.o.mu, db.o.P, db.o.Q, db.o.N, db.o.B, db.o.near, db.o.from, px);
  db.x.frame(src, n);
}
/** Empreinte de la zone p, calculée une seule fois par cadrage (au 1/8 de point près) : rend sa place dans db.D. */
function feat(f, p, db) {
  load(f, db);
  const key = ((Math.round((p.cx + 512) * 8) * 16384 + Math.round((p.cy + 512) * 8)) * 16384 + Math.round(p.w * 8)) * 8192 + Math.round((p.r + 8) * 500);
  let i = db.cache.get(key);
  if (i !== undefined) return i;
  if (db.used === SLOTS) { db.cache.clear(); db.used = KEEP; } // les premières places servent au balayage en cours
  i = db.used++;
  if (db.x) db.x.describe(db.o.D + i * DIM * 4, f.w, f.h, p.cx, p.cy, p.w, Math.cos(p.r), Math.sin(p.r));
  else describe(f, p, db, db.D.subarray(i * DIM, (i + 1) * DIM));
  db.cache.set(key, i);
  return i;
}
const simAt = (db, k, i) => (db.x ? db.x.sim(k, db.o.D + i * DIM * 4) : sim(db, k, db.D.subarray(i * DIM, (i + 1) * DIM)));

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

const move = (p, d) => ({ cx: p.cx + d[0] * p.w, cy: p.cy + d[1] * p.w, w: p.w * d[2], r: p.r + d[3] });

/** Ajuste le cadrage au plus près de la carte k. */
export function refine(f, p, k, db, rounds = 3, step = 1) {
  let v = simAt(db, k, feat(f, p, db));
  const st = [0.03 * step, 0.03 * step, 0.035 * step, 0.035 * step];
  for (let n = 0; n < rounds; n++) {
    for (let i = 0; i < 4; i++) {
      for (const s of [-1, 1]) {
        const d = [0, 0, 1, 0];
        d[i] += s * st[i];
        const q = move(p, d), z = simAt(db, k, feat(f, q, db));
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
  load(f, db);
  db.cache.clear(); db.used = 0;
  const { n } = db, count = new Uint32Array(DIM + 1), { near, from } = db;
  near.fill(999);
  const go = (turn) => GRID.forEach((g) => {
    const c = feat(f, { ...move(p, g), r: p.r + turn }, db);
    bits(db.D.subarray(c * DIM, (c + 1) * DIM), db.S, 0);
    if (db.x) return db.x.scan(db.o.S, n, c);
    const { B, S: q } = db;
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
    for (let k = 0; k < n; k++) if (near[k] <= lim) l.push({ k, v: simAt(db, k, from[k]) });
    return l.sort((a, b) => b.v - a.v).slice(0, top);
  };
  go(0);
  let l = leaders();
  if (l[0].v < 0.3) { go(Math.PI); l = leaders(); } // carte rangée à l'envers
  return judge(f, l.map(({ k }) => ({ k, p: { ...move(p, GRID[from[k] % 27]), r: p.r + (from[k] >= 27 ? Math.PI : 0) } })), db);
}

/** Départage des candidates [{k, p}] : cadrage affiné vite pour toutes, puis à fond pour les meilleures. */
export function judge(f, list, db) {
  const byV = (a, b) => b.v - a.v;
  const quick = list.map((x) => refine(f, x.p, x.k, db, 2)).sort(byV);
  // les candidates loin derrière ne rattraperont pas la première : inutile de les affiner
  const r = quick.slice(0, 9).map((x) => (x.v > quick[0].v - 0.16 ? refine(f, x.p, x.k, db, 3, 0.5) : x)).sort(byV);
  const b = r[0], own = db.Q.subarray(b.k * DIM, (b.k + 1) * DIM);
  const same = (x) => db.cards[x.k].some((c) => db.cards[b.k].some((e) => c.id === e.id && c.set === e.set));
  const twin = (x) => same(x) || sim(db, x.k, own) * db.N[b.k] > TWIN; // autre version, ou réédition avec la même image
  const other = r.find((x) => x !== b && !twin(x));
  return { ...b, margin: b.v - (other ? other.v : 0), alt: r.filter((x) => x !== b && twin(x) && x.v > b.v - 0.06).map((x) => x.k), list: quick };
}

/** Cadrages essayés tant qu'aucune carte n'est trouvée : [décalage x, y (en largeurs de carte), échelle], du plus au moins probable. */
const TRY = [];
for (const z of [1, 0.85, 1.17]) for (const [x, y] of [[0, 0], [0.22, 0], [-0.22, 0], [0, 0.22], [0, -0.22], [0.22, 0.22], [-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22]]) TRY.push([x, y, z]);
TRY.sort((a, b) => Math.hypot(a[0], a[1], a[2] - 1) - Math.hypot(b[0], b[1], b[2] - 1));
const TRY1 = [...TRY, [0, 0, 0.72], [0, 0, 0.6], [0.2, 0, 0.72], [-0.2, 0, 0.72], [0, 0.2, 0.72], [0, -0.2, 0.72]]; // carte seule : souvent tenue plus loin
const NUDGE = [[0, 0], [0.1, 0], [-0.1, 0], [0, 0.1], [0, -0.1]];
const HOLD = 800, TRIES = 6, AGAIN = 500; // après TRIES échecs, un essai toutes les AGAIN ms

/**
 * Suivi d'une grille de cases d'une image à l'autre. Une carte est affichée quand deux images successives
 * donnent la même réponse (ou une seule, très nette) ; ensuite on ne vérifie plus qu'elle, ce qui est rapide.
 * Le cadrage n'a pas besoin d'être exact : on en essaie plusieurs, puis la première carte trouvée donne la place des autres.
 * Une carte perdue de vue un instant (main qui tremble, reflet) reste affichée HOLD ms, le temps de la retrouver.
 */
export class Tracker {
  constructor(db) { this.db = db; this.reset(); }

  reset() { this.cells = []; this.next = 0; this.tried = 0; this.last = null; this.fit = null; }

  /** La page a bougé nettement (page tournée) : on oublie les cartes perdues et on redonne sa chance à chaque case. */
  moved() { this.cells.forEach((c) => { c.n = 0; c.was = null; }); this.tried = 0; }

  /** Rien trouvé encore, et tous les cadrages n'ont pas été essayés deux fois. */
  probing() { return !this.fit && this.tried < 2 * TRY1.length + this.cells.length; }

  /** Où en est chaque case : 'ok' reconnue, 'empty' pochette vide, 'out' hors de l'image, 'unknown' rien trouvé après plusieurs essais, 'search'. */
  states() { return this.cells.map((c) => (c.hit ? 'ok' : c.empty ? 'empty' : c.out ? 'out' : c.n >= TRIES && !this.probing() ? 'unknown' : 'search')); }

  /** cells : [{cx, cy, w}] attendues ; budget : temps de calcul par image (ms). */
  step(f, cells, budget = 220, now = () => performance.now()) {
    const t0 = now(), S = this.cells;
    if (S.length !== cells.length) { this.reset(); this.cells = cells.map(() => ({ n: 0 })); return this.step(f, cells, budget, now); }
    const lose = (i) => { S[i] = { was: S[i].hit, until: t0 + HOLD, n: 0 }; };
    S.forEach((c, i) => {
      if (!c.hit) return;
      const r = refine(f, c.hit.p, c.hit.k, this.db, 2, 0.7);
      if (r.v > MIN_SCORE - 0.03 && r.v > c.hit.v * 0.6) { c.hit = { ...c.hit, ...r, v: Math.max(r.v, c.hit.v * 0.97) }; c.miss = 0; }
      else if (++c.miss > 2) lose(i);
    });
    this.settle(cells, S);
    for (let n = 0, jobs = Math.max(cells.length, 6); n < jobs; n++) {
      const i = this.next++ % cells.length, c = S[i];
      if (c.hit || c.seen === f || (c.n >= TRIES && t0 - c.at < AGAIN && !this.probing())) continue; // une seule réponse par image
      if (n && now() - t0 > budget) { this.next--; break; }
      const keep = { was: c.was, until: c.until }, fit = this.fit;
      let at;
      if (fit && (fit.n > 1 || !(c.n & 1))) { // une seule carte trouvée peut être une fausse piste : on continue aussi à chercher ailleurs
        at = fit.at(cells[i]);
        const [x, y] = NUDGE[c.n % NUDGE.length];
        at = { ...at, cx: at.cx + x * at.w, cy: at.cy + y * at.w };
        const out = Math.max(-at.cx + at.w * 0.12, at.cx + at.w * 0.12 - f.w, -at.cy + at.w * RATIO * 0.12, at.cy + at.w * RATIO * 0.12 - f.h) > 0;
        if (out) { S[i] = { ...keep, out: true, n: 0 }; continue; }
      } else {
        // une hypothèse différente par case : quelques images suffisent à les passer toutes en revue
        const L = cells.length > 1 ? TRY : TRY1, h = this.tried++;
        if (h < cells.length) at = (this.last || guess([0, 0, 1], cells, f)).at(cells[i]);
        else at = guess(L[(h - cells.length + 1) % L.length], cells, f).at(cells[i]);
      }
      if (flat(f, at)) { S[i] = { ...keep, empty: true, n: 0 }; continue; }
      // deuxième image : on ne redépartage que les candidates de la première, c'est bien plus rapide
      const r = c.list ? judge(f, c.list, this.db) : search(f, at, this.db);
      const near = !fit || fit.n < 2 || Math.hypot(r.p.cx - at.cx, r.p.cy - at.cy) < at.w * 0.3;
      const ok = near && r.v >= MIN_SCORE && r.margin >= MIN_MARGIN;
      if (ok && ((r.v > 0.62 && r.margin > 0.2) || c.maybe === r.k)) {
        S[i] = { hit: { ...r, list: null }, miss: 0 };
        this.settle(cells, S);
      } else S[i] = ok ? { ...keep, maybe: r.k, list: r.list, n: (c.n || 0) + 1, seen: f } : { ...keep, n: (c.n || 0) + 1, at: t0 };
    }
    return S.map((c) => c.hit || (c.was && t0 < c.until ? { ...c.was, held: true } : null));
  }

  /** Cale la grille sur les cartes trouvées, et écarte celles qui ne tombent pas à leur place. */
  settle(cells, S) {
    const had = this.fit;
    for (;;) {
      const pts = S.map((c, i) => c.hit && { i, c: cells[i], p: c.hit.p }).filter(Boolean);
      this.fit = layout(cells, pts);
      if (!this.fit) break;
      const off = pts.map((q) => { const e = this.fit.at(q.c); return { i: q.i, d: Math.hypot(e.cx - q.p.cx, e.cy - q.p.cy) / e.w + Math.abs(q.p.w / e.w - 1) }; }).sort((a, b) => b.d - a.d);
      let bad = -1;
      if (off[0].d > 0.4) bad = pts.length > 2 ? off[0].i : pts.sort((a, b) => S[a.i].hit.margin - S[b.i].hit.margin)[0].i; // à deux, on garde la plus nette
      // deux cases sur la même carte : on garde la mieux placée
      for (const { i } of off) if (bad < 0 && pts.some((q) => q.i !== i && Math.hypot(q.p.cx - S[i].hit.p.cx, q.p.cy - S[i].hit.p.cy) < q.p.w * 0.5)) bad = i;
      if (bad < 0) break;
      S[bad] = { n: 0 };
    }
    if (this.fit) this.last = this.fit;
    if (!!this.fit !== !!had) { this.tried = 0; S.forEach((c) => { if (!c.hit) c.n = 0; }); }
  }
}

/** Grille supposée : décalée de x, y largeurs de carte et agrandie de z autour du centre de l'image. */
function guess([x, y, z], cells, f) {
  return { n: 0, at: (c) => ({ cx: f.w / 2 + (c.cx - f.w / 2) * z + x * c.w * z, cy: f.h / 2 + (c.cy - f.h / 2) * z + y * c.w * z, w: c.w * z, r: 0 }) };
}

const median = (l) => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Place de toutes les cases d'après les cartes trouvées pts [{c : case, p : position}] : échelle, rotation, décalage, puis écartement réel des pochettes. */
function layout(cells, pts) {
  if (!pts.length) return null;
  const z = median(pts.map(({ c, p }) => p.w / c.w)), r = median(pts.map(({ p }) => p.r - Math.PI * Math.round(p.r / Math.PI))); // carte à l'envers : même place
  const u = cells[0].w, co = Math.cos(r) * z, si = Math.sin(r) * z, turn = (c) => [c.cx * co - c.cy * si, c.cx * si + c.cy * co];
  const d = pts.map(({ c, p }) => { const [x, y] = turn(c); return [p.cx - x, p.cy - y]; }), tx = median(d.map((q) => q[0])), ty = median(d.map((q) => q[1]));
  const mx = pts.reduce((a, q) => a + q.c.cx, 0) / pts.length, my = pts.reduce((a, q) => a + q.c.cy, 0) / pts.length;
  const slope = (j, t) => {
    let xx = 1, yy = 1, xy = 0, xd = 0, yd = 0; // 1 : amortissement, en largeurs de carte²
    pts.forEach(({ c }, i) => {
      const x = (c.cx - mx) / u, y = (c.cy - my) / u, e = Math.max(-0.4 * u, Math.min(0.4 * u, d[i][j] - t));
      xx += x * x; yy += y * y; xy += x * y; xd += x * e; yd += y * e;
    });
    const det = xx * yy - xy * xy, a = (xd * yy - yd * xy) / det, b = (yd * xx - xd * xy) / det;
    return (c) => t + a * ((c.cx - mx) / u) + b * ((c.cy - my) / u);
  };
  const fx = slope(0, tx), fy = slope(1, ty);
  return { n: pts.length, at: (c) => { const [x, y] = turn(c); return { cx: x + fx(c), cy: y + fy(c), w: c.w * z, r }; } };
}

/** Zone presque unie : pochette vide, table, mur. */
function flat(f, p) {
  let s = 0, s2 = 0, n = 0;
  for (let y = -0.55; y <= 0.56; y += 0.11) for (let x = -0.4; x <= 0.41; x += 0.1) {
    const X = Math.round(p.cx + x * p.w), Y = Math.round(p.cy + y * p.w);
    if (X < 0 || Y < 0 || X >= f.w || Y >= f.h) continue;
    const i = (Y * f.w + X) * 4, v = 0.3 * f.data[i] + 0.59 * f.data[i + 1] + 0.11 * f.data[i + 2];
    s += v; s2 += v * v; n++;
  }
  return !n || s2 / n - (s / n) ** 2 < 49;
}
