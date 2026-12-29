// Ma collection : chargement depuis Supabase, cache local (hors ligne), file d'écriture,
// et calculs (valeur, complétion, historique).
import { sb, auth } from './store.js';
import { loadIndex, loadSet, loadPrices, loadHistoryMonth } from './catalogue.js';

export const LANGS = { pokemon: ['fr', 'en', 'ja'], magic: ['fr', 'en'], topps: ['fr'], wow: ['fr', 'en'], swu: ['fr', 'en'], op: ['fr', 'en'], riftbound: ['fr', 'en'] };
export const LANG_LABEL = { fr: 'FR', en: 'EN', ja: 'JP', de: 'DE', it: 'IT', es: 'ES', pt: 'PT', ko: 'KO', zh: 'ZH' };
export const DEFAULT_MODE = { pokemon: 'base', magic: 'master', topps: 'base', wow: 'base', swu: 'base', op: 'base', riftbound: 'base' };

const keyRow = (r) => `${r.licence}|${r.extension}|${r.carte}|${r.variante}|${r.langue}`;
export const setKey = (licence, id) => `${licence}/${id}`;

// ---------------------------------------------------------------- état
export const db = {
  rows: new Map(),          // keyRow -> {licence, extension, carte, variante, langue, quantite, note}
  bySet: new Map(),         // "lic/ext" -> Map(carte -> [row…])
  suivies: new Map(),       // "lic/ext" -> {licence, extension, nom, suivie, mode, source, note}
  series: new Map(),        // code -> {code, nom, licence, cartes:[…]}
  prixManuels: new Map(),   // "lic/ext/carte/variante" -> prix
  decks: new Map(),         // code -> {code, nom, licence, cartes:[{ext, carte, q, nom?, ch?}], _dirty?} (ch : championne choisie)
  decksOk: true,            // false tant que la table « decks » n'existe pas dans la base
  mouvements: [],           // [{at, licence, extension, carte, variante, langue, delta, source}] récents d'abord
  loadedAt: null,
  error: null,
};

const listeners = new Set();
export const onData = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
let emitTimer = null;
function emit() {
  clearTimeout(emitTimer);
  emitTimer = setTimeout(() => listeners.forEach((fn) => fn()), 0);
}

function cacheKey() { return auth.user ? `ctcg-data:${auth.user.id}` : null; }
function pendingKey() { return auth.user ? `ctcg-pending:${auth.user.id}` : null; }

function reindex() {
  db.bySet = new Map();
  for (const r of db.rows.values()) {
    if (!(r.quantite > 0)) continue;
    const sk = setKey(r.licence, r.extension);
    if (!db.bySet.has(sk)) db.bySet.set(sk, new Map());
    const m = db.bySet.get(sk);
    if (!m.has(r.carte)) m.set(r.carte, []);
    m.get(r.carte).push(r);
  }
}

function saveCache() {
  const k = cacheKey();
  if (!k) return;
  try {
    localStorage.setItem(k, JSON.stringify({
      rows: [...db.rows.values()], suivies: [...db.suivies.values()], series: [...db.series.values()],
      decks: [...db.decks.values()], prix: [...db.prixManuels], mouvements: db.mouvements.slice(0, 3000), loadedAt: db.loadedAt,
    }));
  } catch (e) { console.warn('cache local plein', e); }
}

function loadCache() {
  const k = cacheKey();
  if (!k) return false;
  try {
    const c = JSON.parse(localStorage.getItem(k) || 'null');
    if (!c) return false;
    db.rows = new Map(c.rows.map((r) => [keyRow(r), r]));
    db.suivies = new Map(c.suivies.map((s) => [setKey(s.licence, s.extension), s]));
    db.series = new Map(c.series.map((s) => [s.code, s]));
    db.prixManuels = new Map(c.prix);
    db.decks = new Map((c.decks || []).map((d) => [d.code, d]));
    db.mouvements = c.mouvements || [];
    db.loadedAt = c.loadedAt;
    applyPending();
    reindex();
    return true;
  } catch (e) { return false; }
}

export function clearLocal() {
  db.rows = new Map(); db.bySet = new Map(); db.suivies = new Map(); db.series = new Map();
  db.prixManuels = new Map(); db.decks = new Map(); db.mouvements = []; db.loadedAt = null;
  emit();
}

async function selectAll(table, columns, order = 'id') {
  const out = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await sb.from(table).select(columns).order(order, { ascending: true }).range(from, from + page - 1);
    if (error) throw error;
    out.push(...data);
    if (data.length < page) break;
  }
  return out;
}

/** Charge ma collection : cache local immédiat, puis Supabase. */
export async function loadAll() {
  if (!auth.user) { clearLocal(); return; }
  if (loadCache()) emit();
  if (!navigator.onLine) return;
  try {
    await flush();
    await flushDecks().catch((e) => console.warn('decks', e));
    const [rows, suivies, series, cartes, prix, mvts, decks] = await Promise.all([
      selectAll('possessions', 'licence,extension,carte,variante,langue,quantite,note'),
      selectAll('extensions_suivies', 'licence,extension,nom,source,suivie,mode,note'),
      selectAll('series_perso', 'code,nom,licence'),
      selectAll('series_perso_cartes', 'serie,carte,numero,nom,rarete,origine_extension,origine_carte,origine_variante'),
      selectAll('prix_manuels', 'licence,extension,carte,variante,prix'),
      sb.from('mouvements').select('at,licence,extension,carte,variante,langue,delta,source')
        .order('at', { ascending: false }).limit(3000).then(({ data, error }) => { if (error) throw error; return data; }),
      selectAll('decks', 'code,nom,licence,cartes').catch((e) => { if (noTable(e)) return null; throw e; }),
    ]);
    db.rows = new Map(rows.map((r) => [keyRow(r), r]));
    db.suivies = new Map(suivies.map((s) => [setKey(s.licence, s.extension), s]));
    db.series = new Map(series.map((s) => [s.code, { ...s, cartes: [] }]));
    for (const c of cartes) db.series.get(c.serie)?.cartes.push(c);
    db.prixManuels = new Map(prix.map((p) => [`${p.licence}/${p.extension}/${p.carte}/${p.variante}`, Number(p.prix)]));
    db.mouvements = mvts;
    db.decksOk = !!decks;
    const local = [...db.decks.values()].filter((d) => d._dirty); // modifiés ici, pas encore envoyés
    db.decks = new Map([...(decks || []), ...local].map((d) => [d.code, d]));
    db.loadedAt = new Date().toISOString();
    db.error = null;
    applyPending();
    reindex();
    saveCache();
  } catch (e) {
    console.error(e);
    db.error = e;
  }
  emit();
}

// ---------------------------------------------------------------- écritures (file hors ligne)
let pending = null; // Map keyRow -> row (quantité absolue) + source
function getPending() {
  if (!pending) {
    try { pending = new Map(JSON.parse(localStorage.getItem(pendingKey()) || '[]')); } catch (e) { pending = new Map(); }
  }
  return pending;
}
function savePending() {
  try { localStorage.setItem(pendingKey(), JSON.stringify([...getPending()])); } catch (e) { /* plein */ }
}
function applyPending() {
  for (const [k, r] of getPending()) db.rows.set(k, { ...r });
}
export const pendingCount = () => (auth.user ? getPending().size : 0);

let flushTimer = null;
function scheduleFlush() {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => flush().catch(() => {}), 600);
}

export async function flush() {
  if (!auth.user || !navigator.onLine) return;
  const p = getPending();
  if (!p.size) return;
  const batch = [...p.entries()];
  const bySource = new Map();
  for (const [, r] of batch) {
    const src = r.source || 'saisie';
    if (!bySource.has(src)) bySource.set(src, []);
    bySource.get(src).push({ licence: r.licence, extension: r.extension, carte: r.carte, variante: r.variante,
      langue: r.langue, quantite: r.quantite, note: r.note ?? null });
  }
  for (const [src, lignes] of bySource) {
    for (let i = 0; i < lignes.length; i += 500) {
      const { error } = await sb.rpc('ecrire_possessions', { lignes: lignes.slice(i, i + 500), mode: 'set', source: src });
      if (error) { db.error = error; emit(); throw error; }
    }
  }
  const now = new Date().toISOString();
  for (const [k, r] of batch) {
    if (p.get(k) === r) p.delete(k);
    const delta = r.quantite - (r._before ?? 0);
    if (delta) db.mouvements.unshift({ at: now, licence: r.licence, extension: r.extension, carte: r.carte,
      variante: r.variante, langue: r.langue, delta, source: r.source || 'saisie' });
  }
  savePending();
  saveCache();
  emit();
}
window.addEventListener('online', () => { flush().catch(() => {}); flushDecks().catch(() => {}); });

/** Fixe la quantité (absolue) d'une carte × variante × langue. */
export function setQty(licence, extension, carte, variante, langue, quantite, source = 'saisie') {
  putRow(licence, extension, carte, variante, langue, quantite, source);
  written();
}
function putRow(licence, extension, carte, variante, langue, quantite, source) {
  const k = keyRow({ licence, extension, carte, variante, langue });
  const old = db.rows.get(k);
  const before = getPending().get(k)?._before ?? old?.quantite ?? 0;
  const row = { licence, extension, carte, variante, langue, quantite: Math.max(0, quantite | 0), note: old?.note ?? null, source, _before: before };
  db.rows.set(k, row);
  getPending().set(k, row);
}
function written() {
  savePending();
  reindex();
  saveCache();
  emit();
  scheduleFlush();
}
export function addQty(licence, extension, carte, variante, langue, delta, source = 'saisie') {
  const cur = db.rows.get(keyRow({ licence, extension, carte, variante, langue }))?.quantite || 0;
  setQty(licence, extension, carte, variante, langue, cur + delta, source);
}
/** Ajoute (ou retire) plusieurs cartes d'un coup : une seule sauvegarde. items : [{licence, extension, carte, variante, langue, delta}] */
export function addMany(items, source = 'saisie') {
  for (const i of items) putRow(i.licence, i.extension, i.carte, i.variante, i.langue, getQty(i.licence, i.extension, i.carte, i.variante, i.langue) + i.delta, source);
  if (items.length) written();
}
export function getQty(licence, extension, carte, variante, langue) {
  return db.rows.get(keyRow({ licence, extension, carte, variante, langue }))?.quantite || 0;
}

export async function setSuivie(licence, extension, patch) {
  const k = setKey(licence, extension);
  const cur = db.suivies.get(k) || { licence, extension, suivie: true, mode: DEFAULT_MODE[licence] || 'base' };
  const next = { ...cur, ...patch };
  db.suivies.set(k, next);
  saveCache();
  emit();
  const { error } = await sb.from('extensions_suivies').upsert({ user_id: auth.user.id, licence, extension,
    nom: next.nom ?? null, source: next.source ?? null, suivie: next.suivie, mode: next.mode, note: next.note ?? null },
  { onConflict: 'user_id,licence,extension' });
  if (error) throw error;
}

export async function setPrixManuel(licence, extension, carte, variante, prix) {
  const k = `${licence}/${extension}/${carte}/${variante}`;
  if (prix == null) {
    db.prixManuels.delete(k);
    const { error } = await sb.from('prix_manuels').delete().match({ licence, extension, carte, variante });
    if (error) throw error;
  } else {
    db.prixManuels.set(k, prix);
    const { error } = await sb.from('prix_manuels').upsert({ user_id: auth.user.id, licence, extension, carte, variante, prix },
      { onConflict: 'user_id,licence,extension,carte,variante' });
    if (error) throw error;
  }
  saveCache();
  emit();
}

// ---------------------------------------------------------------- decks
/** Table absente de la base (script SQL pas encore exécuté). */
export const noTable = (e) => e?.code === 'PGRST205' || e?.code === '42P01' || /schema cache|does not exist/i.test(e?.message || '');

let deckTimer = null;
/** Enregistre un deck : tout de suite ici, puis dans la base (à la reconnexion si je suis hors ligne). */
export function saveDeck(deck) {
  db.decks.set(deck.code, { ...deck, _dirty: true });
  saveCache();
  emit();
  clearTimeout(deckTimer);
  deckTimer = setTimeout(() => flushDecks().catch((e) => { db.error = e; emit(); }), 600);
}
async function flushDecks() {
  if (!auth.user || !navigator.onLine) return;
  for (const d of [...db.decks.values()].filter((x) => x._dirty)) {
    const { error } = await sb.from('decks').upsert({ user_id: auth.user.id, code: d.code, nom: d.nom, licence: d.licence, cartes: d.cartes },
      { onConflict: 'user_id,code' });
    if (error) throw error;
    // modifié pendant l'envoi : reste à renvoyer
    if (db.decks.get(d.code) === d) { const { _dirty, ...clean } = d; db.decks.set(d.code, clean); }
  }
  saveCache();
}
export async function deleteDeck(code) {
  const { error } = await sb.from('decks').delete().match({ code });
  if (error) throw error;
  db.decks.delete(code);
  saveCache();
  emit();
}
/** Decks qui contiennent une carte : [{deck, q}] */
export function decksWith(licence, ext, carte) {
  return [...db.decks.values()].filter((d) => d.licence === licence)
    .map((deck) => ({ deck, q: deck.cartes.filter((c) => c.ext === ext && c.carte === carte).reduce((a, c) => a + c.q, 0) })).filter((x) => x.q > 0);
}

/** Exemplaires réservés par mes decks dans une extension : Map(carte -> nombre, tous decks additionnés). */
function reservedIn(licence, ext) {
  const m = new Map();
  for (const d of db.decks.values()) {
    if (d.licence !== licence) continue;
    for (const c of d.cartes) if (c.ext === ext) m.set(c.carte, (m.get(c.carte) || 0) + c.q);
  }
  return m;
}

// ---------------------------------------------------------------- extensions « à moi »
export function isTracked(licence, id) { return !!db.suivies.get(setKey(licence, id))?.suivie; }
export function modeOf(licence, id) { return db.suivies.get(setKey(licence, id))?.mode || DEFAULT_MODE[licence] || 'base'; }

/** Extensions de ma collection : possédées, suivies, ou séries perso. Triées licence puis date. */
export async function mySets() {
  const idx = await loadIndex();
  const keys = new Set([...db.bySet.keys()]);
  for (const [k, s] of db.suivies) if (s.suivie) keys.add(k);
  for (const s of db.series.values()) keys.add(setKey(s.licence, s.code));
  const out = [];
  for (const k of keys) {
    const [licence, id] = k.split('/');
    const info = idx.byKey.get(k);
    const perso = db.series.get(id);
    out.push({
      key: k, licence, id,
      name: info?.name || perso?.nom || db.suivies.get(k)?.nom || id,
      nameEn: info?.nameEn || '',
      abbr: info?.abbr || '',
      abbrFr: info?.abbrFr || '',
      serie: info?.serie || (perso ? 'Séries personnelles' : ''),
      releaseDate: info?.releaseDate || '',
      perso: !!perso && !info,
      inCatalogue: !!info,
      tracked: isTracked(licence, id),
    });
  }
  const lo = { pokemon: 0, magic: 1, op: 2, riftbound: 3, swu: 4, wow: 5, topps: 6 };
  return out.sort((a, b) => (lo[a.licence] ?? 9) - (lo[b.licence] ?? 9) || (b.releaseDate || '').localeCompare(a.releaseDate || '') || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- données d'une extension
const setDataCache = new Map();
export function invalidateSetData() { setDataCache.clear(); }

/** {licence, id, name, cards, byId, prices, perso, hist(cardId) -> {licence, set, id}} */
export function getSetData(licence, id) {
  const k = setKey(licence, id);
  if (!setDataCache.has(k)) {
    const p = (async () => {
      const idx = await loadIndex();
      if (idx.byKey.has(k)) {
        const [set, prices] = await Promise.all([loadSet(licence, id), loadPrices(licence, id)]);
        return { licence, id, name: set.name, serie: set.serie, releaseDate: set.releaseDate, official: set.official, abbr: idx.byKey.get(k).abbr || '', cards: set.cards, byId: set.byId,
          prices, perso: false, origin: (cid) => ({ licence, set: id, id: cid }) };
      }
      const s = db.series.get(id);
      if (s) return buildPerso(s);
      // extension inconnue du catalogue (ex. Topps sans checklist) : cartes reconstituées depuis mes possessions
      const cards = [...(db.bySet.get(k)?.keys() || [])].sort(numCmp).map((cid) => ({ id: cid, num: cid.replace(/^.*-/, ''), name: cid, rarity: '',
        variants: [...new Set(db.bySet.get(k).get(cid).map((r) => r.variante))].map((v, i) => ({ k: v, label: v || 'Normale', main: i ? undefined : 1 })) }));
      return { licence, id, name: id, serie: '', cards, byId: new Map(cards.map((c) => [c.id, c])), prices: { p: {} }, perso: false,
        unknown: true, origin: () => null };
    })();
    p.catch(() => setDataCache.delete(k));
    setDataCache.set(k, p);
  }
  return setDataCache.get(k);
}

async function buildPerso(s) {
  const idx = await loadIndex();
  const origins = new Map();
  for (const c of s.cartes) {
    const ok = c.origine_extension && idx.byKey.has(setKey(s.licence, c.origine_extension));
    if (ok && !origins.has(c.origine_extension)) {
      origins.set(c.origine_extension, Promise.all([loadSet(s.licence, c.origine_extension), loadPrices(s.licence, c.origine_extension)]));
    }
  }
  const loaded = new Map();
  for (const [ext, p] of origins) loaded.set(ext, await p.catch(() => null));
  const prices = { p: {} };
  const originOf = new Map();
  const cards = s.cartes.slice().sort((a, b) => numCmp(a.numero, b.numero)).map((c) => {
    const [oset, oprices] = loaded.get(c.origine_extension) || [];
    const o = oset?.byId.get(c.origine_carte);
    if (o) {
      prices.p[c.carte] = oprices?.p?.[o.id] || {};
      originOf.set(c.carte, { licence: s.licence, set: c.origine_extension, id: o.id });
    }
    const variants = o ? o.variants.map((v) => ({ ...v, main: c.origine_variante ? (v.k === c.origine_variante ? 1 : undefined) : v.main }))
      : [{ k: c.origine_variante || 'normal', label: 'Normale', main: 1 }];
    if (!variants.some((v) => v.main)) variants[0].main = 1;
    return { id: c.carte, num: c.numero, name: c.nom || o?.name || c.carte, rarity: c.rarete || o?.rarity || '', img: o?.img, imgLang: o?.imgLang,
      originLabel: o ? `${oset.name} · n° ${o.num}` : (c.origine_carte || ''), variants };
  });
  return { licence: s.licence, id: s.code, name: s.nom, serie: 'Séries personnelles', releaseDate: '', cards,
    byId: new Map(cards.map((c) => [c.id, c])), prices, perso: true, origin: (cid) => originOf.get(cid) || null };
}

export function numCmp(a, b) {
  const na = parseInt(String(a).replace(/^\D+/, ''), 10), nb = parseInt(String(b).replace(/^\D+/, ''), 10);
  if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
  return String(a).localeCompare(String(b), 'fr', { numeric: true });
}

// ---------------------------------------------------------------- prix
export const mainVariant = (card) => card.variants.find((v) => v.main) || card.variants[0];

/** Prix de référence d'une variante (repli : variante principale, puis prix saisi à la main). */
export function priceOf(sd, card, vk) {
  const manual = db.prixManuels.get(`${sd.licence}/${sd.id}/${card.id}/${vk}`) ?? db.prixManuels.get(`${sd.licence}/${sd.id}/${card.id}/`);
  if (manual != null) return manual;
  const pc = sd.prices?.p?.[card.id];
  if (!pc) return 0;
  if (pc[vk]?.[0]) return pc[vk][0];
  const m = mainVariant(card);
  return (m && pc[m.k]?.[0]) || 0;
}
/** Détail [réf, tendance, moy1, moy7, moy30, plus bas] */
export function priceDetail(sd, card, vk) {
  return sd.prices?.p?.[card.id]?.[vk] || null;
}

// ---------------------------------------------------------------- complétion
/** Variantes prises en compte en mode master set. */
export function masterVariants(sd, card) {
  if (sd.licence !== 'pokemon') return card.variants.filter((v) => !v.num);
  const eligible = card.variants.filter((v) => !v.size && (v.type === 'reverse' ? true : !v.foil)
    && !(v.stamp || []).some((s) => !isSetwideStamp(sd, s)) && (!v.subtype || v.main));
  return eligible.length ? eligible : [mainVariant(card)];
}
function isSetwideStamp(sd, stamp) {
  if (!sd._setwide) {
    const count = new Map();
    for (const c of sd.cards) {
      const st = new Set(c.variants.flatMap((v) => v.stamp || []));
      for (const s of st) count.set(s, (count.get(s) || 0) + 1);
    }
    sd._setwide = new Set([...count].filter(([, n]) => n >= 0.8 * sd.cards.length).map(([s]) => s));
  }
  return sd._setwide.has(stamp);
}

export function ownedRows(sd, cardId) {
  return db.bySet.get(setKey(sd.licence, sd.id))?.get(cardId) || [];
}
export function cardQty(sd, cardId) { return ownedRows(sd, cardId).reduce((a, r) => a + r.quantite, 0); }

/** Unités à collectionner : une par carte (base) ou par carte × variante (master). */
export function units(sd, mode = modeOf(sd.licence, sd.id)) {
  const out = [];
  for (const card of sd.cards) {
    if (sd.licence === 'topps' && card.rarity && card.rarity !== 'Numérotée') continue;
    const rows = ownedRows(sd, card.id);
    if (mode === 'master') {
      for (const v of masterVariants(sd, card)) {
        const q = rows.filter((r) => r.variante === v.k).reduce((a, r) => a + r.quantite, 0);
        out.push({ card, v, q, price: priceOf(sd, card, v.k) });
      }
    } else {
      const v = mainVariant(card);
      out.push({ card, v, q: rows.reduce((a, r) => a + r.quantite, 0), price: priceOf(sd, card, v.k) });
    }
  }
  return out;
}

export function setValue(sd) {
  let value = 0;
  for (const [cid, rows] of db.bySet.get(setKey(sd.licence, sd.id)) || []) {
    const card = sd.byId.get(cid);
    if (!card) continue;
    for (const r of rows) value += r.quantite * priceOf(sd, card, r.variante);
  }
  return value;
}

export function setStats(sd) {
  const mode = modeOf(sd.licence, sd.id);
  const us = units(sd, mode);
  const own = us.filter((u) => u.q > 0).length;
  const miss = us.filter((u) => !u.q);
  const priced = miss.filter((u) => u.price > 0).map((u) => u.price).sort((a, b) => a - b);
  const need = Math.ceil(us.length * 0.1);
  const extra = surplus(sd, mode);
  const dbl = extra.reduce((a, x) => a + x.n, 0), dblv = extra.reduce((a, x) => a + x.n * x.price, 0);
  return {
    mode, total: us.length, own, pc: us.length ? (own / us.length) * 100 : 0,
    value: setValue(sd), miss, cost: priced.reduce((a, b) => a + b, 0), unpriced: miss.length - priced.length,
    ten: priced.length >= need && need ? priced.slice(0, need).reduce((a, b) => a + b, 0) : null,
    dbl, dblv, surplus: extra, units: us,
  };
}

// ---------------------------------------------------------------- doubles
/**
 * Exemplaires en trop : [{card, v, vk, langue, n, price}].
 * Master set : on garde un exemplaire de chaque version. Sinon une carte suffit : on garde l'exemplaire le plus cher,
 * les autres (autres versions et langues comprises) sont en trop.
 * Les exemplaires utilisés dans mes decks sont gardés aussi (les plus chers d'abord).
 */
export function surplus(sd, mode = modeOf(sd.licence, sd.id)) {
  const out = [];
  const langs = LANGS[sd.licence] || ['fr'];
  const rank = (l) => { const i = langs.indexOf(l); return i < 0 ? 99 : i; };
  const reserved = reservedIn(sd.licence, sd.id);
  for (const [cid, all] of db.bySet.get(setKey(sd.licence, sd.id)) || []) {
    const card = sd.byId.get(cid);
    if (!card) continue;
    const rows = all.filter((r) => r.quantite > 0).map((r) => ({ r, p: priceOf(sd, card, r.variante) }));
    let groups = [rows];
    if (mode === 'master') {
      const byV = new Map();
      for (const x of rows) byV.set(x.r.variante, [...(byV.get(x.r.variante) || []), x]);
      groups = [...byV.values()];
    }
    const extra = [];
    for (const g of groups) {
      if (g.reduce((a, x) => a + x.r.quantite, 0) < 2) continue;
      g.sort((a, b) => b.p - a.p || rank(a.r.langue) - rank(b.r.langue));
      g.forEach((x, i) => {
        const n = x.r.quantite - (i ? 0 : 1);
        if (n > 0) extra.push({ card, v: card.variants.find((v) => v.k === x.r.variante) || null, vk: x.r.variante, langue: x.r.langue, n, price: x.p });
      });
    }
    // réservés par mes decks : à retirer du surplus, au-delà de ce qui est déjà gardé
    const total = rows.reduce((a, x) => a + x.r.quantite, 0);
    let need = Math.min(reserved.get(cid) || 0, total) - (total - extra.reduce((a, x) => a + x.n, 0));
    if (need > 0) {
      for (const x of extra.sort((a, b) => b.price - a.price || rank(a.langue) - rank(b.langue))) {
        const k = Math.min(need, x.n);
        x.n -= k;
        need -= k;
        if (!need) break;
      }
    }
    out.push(...extra.filter((x) => x.n > 0));
  }
  return out;
}

// ---------------------------------------------------------------- cartes et versions spéciales
// Pokémon : hors série (numéro au-delà du total officiel, galeries TG / GG / SV…) ou rareté d'illustration ;
// Magic : traitements Booster Fun, parchemin, numérotées, affiches, promos ; Topps : hors cartes de base ;
// Star Wars Unlimited, One Piece, Riftbound : les versions autres que Normale et Foil (Hyperspace, Parallèle, Art alternatif…).
const PKM_PLAIN = new Set(['', 'Commune', 'Peu Commune', 'Rare', 'Holo Rare', 'Rare Holo', 'Double rare', 'Promo', 'Sans Rareté',
  'Holo Rare V', 'Holo Rare VMAX', 'Holo Rare VSTAR', 'Rare Holo LV.X', 'HIGH-TECH rare']);
const MTG_PLAIN = new Set(['starterdeck', 'thick']);
const BY_VERSION = new Set(['swu', 'op', 'riftbound']);

export function isSpecialCard(sd, c) {
  if (sd.licence === 'pokemon') {
    if (!PKM_PLAIN.has(c.rarity || '')) return true;
    if (/^\d+$/.test(c.num)) return sd.official > 0 && +c.num > sd.official;
    // numéro à lettres (TG01, GG12, SH3, 43a) dans une extension numérotée en chiffres
    sd._numeric ??= sd.cards.filter((x) => /^\d+$/.test(x.num)).length >= 0.6 * sd.cards.length;
    return sd._numeric;
  }
  if (sd.licence === 'magic') return (c.promo || []).some((t) => !MTG_PLAIN.has(t));
  if (sd.licence === 'topps') return !!c.rarity && c.rarity !== 'Numérotée';
  return false;
}
export function specialVersions(sd, c) {
  if (BY_VERSION.has(sd.licence)) return c.variants.filter((v) => v.k !== 'normal' && v.k !== 'foil');
  if (sd.licence === 'topps') return c.variants.filter((v) => !v.main);
  return [];
}
/** Tuiles « spéciales » d'une extension : {card, v} ; v = null quand c'est la carte entière qui est spéciale. */
export function specials(sd) {
  const out = [];
  for (const card of sd.cards) {
    if (isSpecialCard(sd, card)) out.push({ card, v: null });
    for (const v of specialVersions(sd, card)) out.push({ card, v });
  }
  return out;
}

// ---------------------------------------------------------------- historique
function dayList(lastIso, n) {
  const out = [];
  const d = new Date(`${lastIso}T12:00:00Z`);
  for (let i = n - 1; i >= 0; i--) {
    const x = new Date(d);
    x.setUTCDate(d.getUTCDate() - i);
    out.push(x.toISOString().slice(0, 10));
  }
  return out;
}

/** Prix de référence par jour pour une carte (repli variante principale), report du dernier connu. */
async function historyFor(origin, vk, mainK, months) {
  const series = new Map();
  for (const m of months) {
    const h = await loadHistoryMonth(origin.licence, origin.set, m).catch(() => new Map());
    for (const p of h.get(`${origin.id}|${vk}`) || h.get(`${origin.id}|${mainK}`) || []) series.set(p.d, p.v);
  }
  return series;
}

/**
 * Valeur de mes cartes jour par jour sur les extensions données.
 * Les quantités passées sont reconstituées à partir du journal des saisies (les imports comptent depuis toujours).
 */
export async function valueHistory(sets, nDays = 30) {
  const idx = await loadIndex();
  const days = dayList(idx.date, nDays);
  const months = [...new Set(days.map((d) => d.slice(0, 7)))];
  const mvByRow = new Map();
  for (const m of db.mouvements) {
    if (m.source === 'import') continue;
    const k = keyRow(m);
    if (!mvByRow.has(k)) mvByRow.set(k, []);
    mvByRow.get(k).push(m);
  }
  const totals = new Array(days.length).fill(0);
  const known = new Array(days.length).fill(false);
  for (const s of sets) {
    const sd = await getSetData(s.licence, s.id).catch(() => null);
    if (!sd) continue;
    const info = idx.byKey.get(setKey(s.licence, s.id));
    for (const [cid, rows] of db.bySet.get(setKey(s.licence, s.id)) || []) {
      const card = sd.byId.get(cid);
      const origin = card && sd.origin(cid);
      if (!origin) continue;
      const oinfo = idx.byKey.get(setKey(origin.licence, origin.set));
      const avail = months.filter((m) => (oinfo || info)?.months?.includes(m));
      for (const r of rows) {
        const hist = await historyFor(origin, r.variante, mainVariant(card)?.k, avail);
        const mv = mvByRow.get(keyRow(r)) || [];
        let last = 0;
        const firstKnown = [...hist.keys()].sort()[0];
        days.forEach((d, i) => {
          if (hist.has(d)) last = hist.get(d);
          else if (!last && firstKnown && d < firstKnown) return;
          if (!last) return;
          const after = mv.filter((m) => m.at.slice(0, 10) > d).reduce((a, m) => a + m.delta, 0);
          const q = Math.max(r.quantite - after, 0);
          totals[i] += q * last;
          known[i] = true;
        });
      }
    }
  }
  return days.map((d, i) => ({ d, v: totals[i], known: known[i] })).filter((p) => p.known);
}

/** Variation de prix d'une variante entre il y a n jours et aujourd'hui (null si inconnue). */
export async function priceMove(sd, card, vk, nDays = 7) {
  const idx = await loadIndex();
  const origin = sd.origin(card.id);
  if (!origin) return null;
  const days = dayList(idx.date, nDays + 1);
  const oinfo = idx.byKey.get(setKey(origin.licence, origin.set));
  const months = [...new Set(days.map((d) => d.slice(0, 7)))].filter((m) => oinfo?.months?.includes(m));
  const hist = await historyFor(origin, vk, mainVariant(card)?.k, months);
  const pts = [...hist.entries()].filter(([d]) => d >= days[0]).sort((a, b) => a[0].localeCompare(b[0]));
  if (pts.length < 2 || pts[0][0] === pts.at(-1)[0]) return null;
  const a = pts[0][1], b = pts.at(-1)[1];
  return a ? { from: a, to: b, pct: ((b - a) / a) * 100, since: pts[0][0] } : null;
}

/** Historique complet d'une carte (pour la fiche). */
export async function cardHistory(sd, card, vk) {
  const idx = await loadIndex();
  const origin = sd.origin(card.id);
  if (!origin) return [];
  const oinfo = idx.byKey.get(setKey(origin.licence, origin.set));
  const months = (oinfo?.months || []).slice(-12);
  const hist = await historyFor(origin, vk, mainVariant(card)?.k, months);
  return [...hist.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([d, v]) => ({ d, v }));
}
