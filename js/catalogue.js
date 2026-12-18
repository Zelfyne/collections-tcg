// Accès au catalogue public produit par GitHub Actions (data/).
// Les fichiers d'extension sont versionnés par empreinte (?v=…) : le service worker
// les garde en cache tant qu'ils ne changent pas, ce qui permet le hors-ligne.

const BASE = new URL('../data/', import.meta.url);

let indexPromise = null;
const setCache = new Map();     // "licence/id" -> Promise<set>
const priceCache = new Map();   // "licence/id" -> Promise<prices>
const historyCache = new Map(); // "licence/id/AAAA-MM" -> Promise<history>

export const LICENCES = {
  pokemon: 'Pokémon',
  magic: 'Magic',
  topps: 'Topps',
  wow: 'World of Warcraft',
  swu: 'Star Wars Unlimited',
  op: 'One Piece',
  riftbound: 'Riftbound',
};

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} sur ${url}`);
  return res.json();
}

export function loadIndex(force = false) {
  if (!indexPromise || force) {
    indexPromise = getJSON(new URL('index.json', BASE)).then((idx) => {
      idx.sets = idx.sets || [];
      idx.byKey = new Map(idx.sets.map((s) => [`${s.licence}/${s.id}`, s]));
      return idx;
    }).catch((e) => { indexPromise = null; throw e; });
  }
  return indexPromise;
}

export async function setInfo(licence, id) {
  const idx = await loadIndex();
  return idx.byKey.get(`${licence}/${id}`) || null;
}

/** Cartes d'une extension : {id, name, cards:[{id,num,name,rarity,img,variants:[{k,label,main?}]}]} */
export async function loadSet(licence, id) {
  const key = `${licence}/${id}`;
  if (!setCache.has(key)) {
    const p = (async () => {
      const info = await setInfo(licence, id);
      if (!info) throw new Error(`Extension inconnue : ${key}`);
      const set = await getJSON(new URL(`catalogue/${licence}/${encodeURIComponent(id)}.json?v=${info.v}`, BASE));
      set.byId = new Map(set.cards.map((c) => [c.id, c]));
      return set;
    })();
    p.catch(() => setCache.delete(key));
    setCache.set(key, p);
  }
  return setCache.get(key);
}

/** Prix du jour : {date, p:{cardId:{variantKey:[réf, tendance, moy1, moy7, moy30, plus bas]}}} */
export async function loadPrices(licence, id) {
  const key = `${licence}/${id}`;
  if (!priceCache.has(key)) {
    const p = (async () => {
      const info = await setInfo(licence, id);
      if (!info) return { date: null, p: {} };
      return getJSON(new URL(`prices/${licence}/${encodeURIComponent(id)}.json?v=${info.pv}`, BASE));
    })();
    p.catch(() => priceCache.delete(key));
    priceCache.set(key, p);
  }
  return priceCache.get(key);
}

/** Prix de référence (€) d'une variante ; 0 si absent. */
export function refPrice(prices, cardId, variantKey) {
  const p = prices?.p?.[cardId]?.[variantKey];
  return p ? p[0] : 0;
}

/** Historique d'un mois : Map(clé "carte|variante" -> [{d, v(€)}]) */
export async function loadHistoryMonth(licence, id, month) {
  const key = `${licence}/${id}/${month}`;
  if (!historyCache.has(key)) {
    const p = (async () => {
      const idx = await loadIndex();
      const info = idx.byKey.get(`${licence}/${id}`);
      // le mois en cours change chaque jour (empreinte des prix du jour) ; les mois passés sont figés
      const v = (idx.date || '').startsWith(month) ? (info?.pv || 'x') : 'final';
      const res = await fetch(new URL(`history/${licence}/${encodeURIComponent(id)}/${month}.jsonl?v=${v}`, BASE));
      if (!res.ok) return new Map();
      const out = new Map();
      let keys = [];
      for (const line of (await res.text()).split('\n')) {
        if (!line.trim()) continue;
        const o = JSON.parse(line);
        if (o.keys) { keys = o.keys; continue; }
        o.v.forEach((cents, i) => {
          if (!cents) return;
          const k = keys[i];
          if (!out.has(k)) out.set(k, []);
          out.get(k).push({ d: o.d, v: cents / 100 });
        });
      }
      return out;
    })();
    p.catch(() => historyCache.delete(key));
    historyCache.set(key, p);
  }
  return historyCache.get(key);
}

/** URL d'image : TCGdex attend un suffixe de qualité, Scryfall donne une URL complète. */
export function imageUrl(card, quality = 'low') {
  if (!card?.img) return '';
  if (card.img.includes('assets.tcgdex.net')) return `${card.img}/${quality === 'low' ? 'low' : 'high'}.webp`;
  // catalogue officiel Star Wars Unlimited : miniature de 200 px pour les grilles (l'image « card » pèse ~200 Ko)
  if (quality === 'low' && card.img.includes('cdn.starwarsunlimited.com')) return card.img.replace(/(\/|%2F)card_/, '$1xxsmall_');
  if (quality === 'low' && card.img.includes('cmsassets.rgpub.io')) return card.img.replace('&w=600', '&w=240');
  if (quality === 'low') return card.img.replace('/normal/', '/small/');
  return card.img;
}

export function setsFor(idx, licence) {
  return idx.sets.filter((s) => !licence || s.licence === licence);
}

// ---------------------------------------------------------------- recherche dans tout le catalogue
const searchCache = new Map(); // licence -> Promise<[{licence, set, id, num, name, hay, numKey}]>
const foldQ = (t) => String(t || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
const numKey = (n) => foldQ(n).replace(/[^a-z0-9]/g, '').replace(/^0+(?=\d)/, '');

/** Codes d'une extension, en minuscules : officiel (OBF) et français (FLO). */
export const setCodes = (s) => [s?.abbr, s?.abbrFr].filter(Boolean).map(foldQ);

function loadSearch(licence, v) {
  if (!searchCache.has(licence)) {
    const p = getJSON(new URL(`search/${licence}.json?v=${v}`, BASE)).then((sets) => {
      const out = [];
      for (const [set, rows] of Object.entries(sets)) {
        for (const [num, name, id, en] of rows) {
          out.push({ licence, set, id: id || `${set}-${num}`, num, name, hay: foldQ(`${name} ${en || ''}`), numKey: numKey(num) });
        }
      }
      return out;
    });
    p.catch(() => searchCache.delete(licence));
    searchCache.set(licence, p);
  }
  return searchCache.get(licence);
}

/**
 * Cartes du catalogue qui correspondent à la recherche, extensions récentes d'abord : {hits, total}.
 * Chaque mot doit se trouver dans le nom (français ou anglais) ou être le numéro de la carte ;
 * « 221/091 » : numéro 221 dans une extension de 91 cartes ; « SWSH225 » : numéro de promo.
 * Le code d'une extension vaut pour toutes ses cartes : « obf 125 ».
 * Une recherche faite seulement de chiffres est ignorée (trop de cartes portent le même numéro).
 */
export async function searchCards(query, { licence = 'all', limit = 20 } = {}) {
  const idx = await loadIndex();
  const words = foldQ(query).split(/\s+/).filter(Boolean);
  const none = { hits: [], total: 0 };
  if (!idx.search || !words.length || foldQ(query).trim().length < 3) return none;
  const toks = words.map((w) => {
    const m = w.match(/^([a-z]*\d+[a-z]*)\/0*(\d+)$/);
    if (m) return { num: numKey(m[1]), of: +m[2] };
    return /^\d+$/.test(w) ? { num: numKey(w) } : { text: w, num: numKey(w) };
  });
  if (toks.every((t) => !t.text && !t.of)) return none;
  const lics = Object.keys(idx.search).filter((l) => licence === 'all' || l === licence);
  const lists = await Promise.all(lics.map((l) => loadSearch(l, idx.search[l]).catch(() => [])));
  const all = [];
  for (const list of lists) {
    for (const c of list) {
      const codes = setCodes(idx.byKey.get(`${c.licence}/${c.set}`));
      const ok = toks.every((t) => (t.text && (c.hay.includes(t.text) || codes.includes(t.text))) || (t.num && c.numKey === t.num
        && (!t.of || idx.byKey.get(`${c.licence}/${c.set}`)?.official === t.of)));
      if (ok) all.push(codes.length && toks.some((t) => t.text && codes.includes(t.text)) ? { ...c, byCode: 1 } : c);
    }
  }
  const date = (c) => idx.byKey.get(`${c.licence}/${c.set}`)?.releaseDate || '';
  // les cartes de l'extension dont on a tapé le code d'abord (« flo 125 » : Flammes Obsidiennes avant Moumouflon)
  all.sort((a, b) => (b.byCode || 0) - (a.byCode || 0) || date(b).localeCompare(date(a)) || a.set.localeCompare(b.set) || a.numKey.localeCompare(b.numKey, 'fr', { numeric: true }));
  return { hits: all.slice(0, limit), total: all.length };
}
