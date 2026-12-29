// Import CSV : lecture, rapprochement avec le catalogue, et écriture dans Supabase.
// Formats (UTF-8 avec BOM, séparateur « ; ») :
//   collection : licence;extension;serie_perso;card_id;numero;nom;rarete;version;langue;quantite;note
//   suivies    : licence;extension;nom;source;suivie;note
import { loadIndex } from './catalogue.js';
import { sb, auth } from './store.js';
import { getSetData, mainVariant, priceOf, DEFAULT_MODE, invalidateSetData, loadAll, flush, db, setKey } from './state.js';

// ---------------------------------------------------------------- CSV
export function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const sep = [';', '\t', ','].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  const head = (rows.shift() || []).map((h) => norm(h).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return { head, sep, rows: rows.map((r, i) => ({ line: i + 2, ...Object.fromEntries(head.map((h, j) => [h, (r[j] ?? '').trim()])) })) };
}

export function norm(s) {
  return String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}
const slug = (s) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';

export function detectKind(head) {
  if (head.includes('card_id') && head.includes('quantite')) return 'collection';
  if (head.includes('extension') && head.includes('suivie')) return 'suivies';
  return null;
}

const LIC = { pokemon: 'pokemon', 'pokémon': 'pokemon', pkm: 'pokemon', magic: 'magic', mtg: 'magic', topps: 'topps', wow: 'wow', warcraft: 'wow', 'world of warcraft': 'wow', swu: 'swu', 'star wars unlimited': 'swu', 'star wars': 'swu', op: 'op', 'one piece': 'op', onepiece: 'op', optcg: 'op', riftbound: 'riftbound', rb: 'riftbound', 'league of legends': 'riftbound', lol: 'riftbound' };
const licOf = (s) => LIC[norm(s)] || LIC[norm(s).split(/\s/)[0]] || null;

const LANG = { fr: 'fr', francais: 'fr', french: 'fr', en: 'en', anglais: 'en', english: 'en', jp: 'ja', ja: 'ja', japonais: 'ja',
  japanese: 'ja', de: 'de', allemand: 'de', it: 'it', italien: 'it', es: 'es', espagnol: 'es', pt: 'pt', ko: 'ko', zh: 'zh', cn: 'zh' };

// ---------------------------------------------------------------- versions → variantes du catalogue
const BALLS = { pokeball: ['pokeball', 'poke'], masterball: ['masterball', 'master'], copain: ['copain', 'friend'], sombre: ['sombre', 'dusk'],
  love: ['love'], rapide: ['rapide', 'quick'], rocket: ['rocket', 'team-rocket'], ultra: ['ultra'], super: ['super'], soin: ['soin', 'heal'] };
const flat = (s) => norm(s).replace(/[^a-z0-9]/g, '');

/** Trouve la variante du catalogue qui correspond au libellé de version du CSV ; null si inconnue. */
export function matchVariant(card, version, licence) {
  const vs = card.variants;
  const main = mainVariant(card);
  const v = norm(version);
  if (!v || ['standard', 'normale', 'normal', 'non holo', 'base'].includes(v)) {
    if (licence === 'magic' || licence === 'wow' || licence === 'swu' || licence === 'op' || licence === 'riftbound') return vs.find((x) => x.k === 'normal') || main;
    return main;
  }
  if (licence === 'magic' || licence === 'topps' || licence === 'wow' || licence === 'swu' || licence === 'op' || licence === 'riftbound') {
    const same = vs.find((x) => flat(x.label) === flat(v) || x.k === flat(v));
    if (same) return same;
    // One Piece : « AA », « alt art », « parallel » = première parallèle
    if (licence === 'op' && /^(aa|alt|parallel)/.test(v)) return vs.find((x) => x.type === 'parallel') || null;
    if (/foil|brillant/.test(v)) return vs.find((x) => x.k === (/grav|etch/.test(v) ? 'etched' : 'foil')) || vs.find((x) => x.k === 'etched' || x.k === 'foil') || null;
    return vs.find((x) => flat(x.label) === flat(v)) || null;
  }
  // Pokémon
  const exact = vs.find((x) => flat(x.label) === flat(v) || x.k === slug(v));
  if (exact) return exact;
  const plain = (x) => !x.foil && !(x.stamp || []).length && !x.size;
  const m = v.match(/^reverse\s*\(([^)]*)\)/) || v.match(/^reverse\s+(.+)$/);
  if (m) {
    const inner = flat(m[1]).replace(/ball$/, '');
    const syn = Object.values(BALLS).find((list) => list.some((w) => flat(w) === inner || inner.startsWith(flat(w)))) || [inner];
    return vs.find((x) => x.type === 'reverse' && x.foil && syn.some((w) => flat(x.foil).replace(/ball$/, '').startsWith(flat(w))))
      || vs.find((x) => x.type === 'reverse' && (x.stamp || []).some((s) => syn.some((w) => flat(s).includes(flat(w))))) || null;
  }
  if (/^reverse/.test(v)) {
    // reverse « classique » ; dans les extensions sans reverse simple (ex. Héros Transcendants), c'est le reverse Énergie
    const isBall = (x) => Object.values(BALLS).flat().some((w) => flat(x.foil || '').startsWith(flat(w)));
    return vs.find((x) => x.type === 'reverse' && plain(x)) || vs.find((x) => x.type === 'reverse' && !x.foil && !x.size)
      || vs.find((x) => x.type === 'reverse' && flat(x.foil || '') === 'energie' && !(x.stamp || []).length)
      || vs.find((x) => x.type === 'reverse' && x.foil && !isBall(x) && !(x.stamp || []).length && !x.size) || null;
  }
  if (/cosmos/.test(v)) return vs.find((x) => x.type !== 'reverse' && flat(x.foil || '') === 'cosmos' && !(x.stamp || []).length) || vs.find((x) => flat(x.foil || '') === 'cosmos') || null;
  if (/tampon|stamp/.test(v)) {
    let test;
    if (/30/.test(v)) {
      // 30 ans : tampon « 30th » ; à défaut, le tampon Pokémon Day (promos Pokémon Day des 30 ans)
      test = (s) => /30th|30/.test(flat(s));
      if (!vs.some((x) => (x.stamp || []).some(test))) test = (s) => /pokemonday|pokeday/.test(flat(s));
    }
    else if (/logo|extension|serie/.test(v)) test = (s) => /logo/.test(flat(s));
    else if (/edition|1re|1st/.test(v)) test = (s) => /edition/.test(flat(s));
    else { const inner = flat(v.replace(/tampon|stamp|[()]/g, '')); test = (s) => flat(s).includes(inner); }
    const hits = vs.filter((x) => (x.stamp || []).some(test));
    return hits.find((x) => !x.main && x.type !== 'reverse') || hits.find((x) => !x.main) || hits[0] || null;
  }
  if (/1re|1ere|premiere|1st/.test(v)) return vs.find((x) => (x.stamp || []).some((s) => /edition/.test(flat(s)))) || null;
  if (v === 'holo') return vs.find((x) => x.type === 'holo' && plain(x)) || (main.type === 'holo' ? main : null);
  return null;
}

// ---------------------------------------------------------------- analyse du fichier collection
const PERSO_NAMES = { cal2025: 'Calendrier des Fêtes 2025' };

/**
 * Rapproche chaque ligne du catalogue. Renvoie {ok:[…], issues:[…], perso:Map, stats}
 * ok : {line, licence, extension, carte, variante, langue, quantite, note, card, sd, price, label, offCatalogue?}
 */
export async function analyseCollection(rows, onProgress = () => {}) {
  const idx = await loadIndex();
  const issues = [];
  const ok = [];
  const perso = new Map(); // code -> {code, nom, licence, cartes: Map(carte -> {...})}
  const magicIndex = new Map(); // id carte -> set (toutes les extensions Magic du catalogue)
  const toppsIndex = new Map();
  const cardIndex = async (licence, target) => {
    if (target.size) return target;
    // le fonds Magic (weekly) est trop grand pour être parcouru : ses cartes se retrouvent par leur extension, plus bas
    for (const s of idx.sets.filter((x) => x.licence === licence && !x.weekly)) {
      const sd = await getSetData(licence, s.id).catch(() => null);
      if (sd) for (const c of sd.cards) if (!target.has(c.id.toLowerCase())) target.set(c.id.toLowerCase(), sd);
    }
    return target;
  };
  const issue = (r, kind, detail) => issues.push({ line: r.line, kind, detail, row: r });

  let n = 0;
  for (const r of rows) {
    if (++n % 100 === 0) onProgress(n, rows.length);
    const licence = licOf(r.licence);
    if (!licence) { issue(r, 'Licence inconnue', r.licence || '(vide)'); continue; }
    const qte = r.quantite === '' ? NaN : Number(String(r.quantite).replace(',', '.'));
    if (!Number.isInteger(qte) || qte < 0) { issue(r, 'Quantité invalide', r.quantite || '(vide)'); continue; }
    const rawLang = norm(r.langue);
    const langue = rawLang ? LANG[rawLang] : 'fr';
    if (!langue) { issue(r, 'Langue inconnue', r.langue); continue; }

    // retrouver l'extension et la carte du catalogue
    const cid = (r.card_id || '').trim();
    let sd = null, card = null;
    if (licence === 'magic' || licence === 'topps') {
      const ix = await cardIndex(licence, licence === 'magic' ? magicIndex : toppsIndex);
      sd = ix.get(cid.toLowerCase()) || null;
      card = sd?.byId.get(cid) || sd?.cards.find((c) => c.id.toLowerCase() === cid.toLowerCase()) || null;
    }
    if (!card) {
      const candidates = [r.extension, cid.replace(/-[^-]+$/, '')].filter(Boolean);
      for (const ext of candidates) {
        // One Piece : « OP-13 », « OP13 » ou « OP14-EB04 » pour op13 / op14
        const opId = licence === 'op' ? ext.toLowerCase().replace(/-/g, '').replace(/eb04$/, '') : null;
        // identifiant, alias, ou code imprimé sur les cartes (OBF, FLO) ; un même code peut désigner deux extensions (30C)
        const lx = ext.toLowerCase();
        const infos = idx.sets.filter((s) => s.licence === licence && (s.id === ext || s.id.toLowerCase() === lx || s.id === opId || (s.aliases || []).includes(ext)
          || (s.abbr || '').toLowerCase() === lx || (s.abbrFr || '').toLowerCase() === lx));
        for (const info of infos) {
          sd = await getSetData(licence, info.id).catch(() => null);
          if (!sd) continue;
          card = sd.byId.get(cid) || null;
          if (!card && r.numero) {
            const w = r.numero.toLowerCase();
            card = sd.cards.find((c) => c.num.toLowerCase() === w)
              || (/^\d+$/.test(w) ? sd.cards.find((c) => /^\d+$/.test(c.num) && +c.num === +w) : null) || null;
          }
          if (card) break;
        }
        if (card) break;
      }
    }

    const persoCode = (r.serie_perso || '').trim();
    if (!card && !persoCode) { issue(r, 'Carte introuvable', `${r.extension || '?'} · ${cid || r.numero || '?'}${r.nom ? ` (${r.nom})` : ''}`); continue; }

    let variant = card ? matchVariant(card, r.version, licence) : null;
    let offCatalogue = false;
    if (card && !variant) offCatalogue = true;

    if (persoCode) {
      // série personnelle : la carte pointe vers sa carte d'origine (image, prix)
      const code = slug(persoCode);
      if (!perso.has(code)) perso.set(code, { code, nom: PERSO_NAMES[code] || persoCode, licence, cartes: new Map() });
      const num = r.numero || card?.num || cid;
      let pid = `${code}-${slug(num)}`;
      const prev = perso.get(code).cartes.get(pid);
      if (prev && card && prev.origine_carte && prev.origine_carte !== card.id) pid = `${pid}-${slug(card.id)}`;
      perso.get(code).cartes.set(pid, {
        serie: code, carte: pid, numero: num, nom: r.nom || card?.name || cid, rarete: r.rarete || card?.rarity || null,
        origine_extension: sd?.id || null, origine_carte: card?.id || null, origine_variante: variant?.k || null,
      });
      if (!card) issue(r, 'Carte d\'origine introuvable (série perso importée sans image ni prix)', `${persoCode} · ${cid || r.numero}`);
      ok.push({ line: r.line, licence, extension: code, carte: pid, variante: variant?.k || slug(r.version || 'normal'), langue, quantite: qte,
        note: r.note || null, card, sd, price: card && variant ? priceOf(sd, card, variant.k) : 0, label: variant?.label || r.version || 'Normale',
        setName: perso.get(code).nom, perso: true, offCatalogue });
      continue;
    }

    if (offCatalogue) issue(r, 'Version non reconnue', `${r.version || '(vide)'} · ${card.id}`);
    ok.push({ line: r.line, licence, extension: sd.id, carte: card.id, variante: variant?.k || slug(r.version), langue, quantite: qte,
      note: r.note || null, card, sd, price: variant ? priceOf(sd, card, variant.k) : 0, label: variant?.label || r.version,
      setName: sd.name, offCatalogue });
  }

  // doublons (même carte × variante × langue) : quantités additionnées
  const merged = new Map();
  for (const o of ok) {
    const k = `${o.licence}|${o.extension}|${o.carte}|${o.variante}|${o.langue}`;
    if (merged.has(k)) {
      const m = merged.get(k);
      m.quantite += o.quantite;
      m.dup = (m.dup || 1) + 1;
      if (o.note) m.note = [m.note, o.note].filter(Boolean).join(' · ');
    } else merged.set(k, { ...o });
  }
  return { ok: [...merged.values()], issues, perso, read: rows.length, dups: ok.length - merged.size };
}

// ---------------------------------------------------------------- analyse du fichier extensions suivies
const YES = ['oui', 'o', 'yes', 'y', '1', 'true', 'vrai', 'x', 'suivie'];
export async function analyseSuivies(rows) {
  const idx = await loadIndex();
  const ok = [], issues = [];
  for (const r of rows) {
    const licence = licOf(r.licence);
    if (!licence) { issues.push({ line: r.line, kind: 'Licence inconnue', detail: r.licence || '(vide)' }); continue; }
    const ext = (r.extension || '').trim();
    if (!ext) { issues.push({ line: r.line, kind: 'Extension vide', detail: r.nom || '' }); continue; }
    const info = idx.sets.find((s) => s.licence === licence && (s.id === ext || (s.aliases || []).includes(ext)));
    const persoKnown = db.series.has(slug(ext));
    if (!info && !persoKnown) issues.push({ line: r.line, kind: 'Extension absente du catalogue (importée quand même)', detail: `${ext}${r.nom ? ` · ${r.nom}` : ''}` });
    const note = r.note || null;
    const mode = /master/i.test(`${r.mode || ''} ${note || ''}`) ? 'master' : (DEFAULT_MODE[licence] || 'base');
    ok.push({ line: r.line, licence, extension: info?.id || (persoKnown ? slug(ext) : ext), nom: r.nom || info?.name || ext,
      source: r.source || null, suivie: YES.includes(norm(r.suivie)), mode, note, known: !!info || persoKnown });
  }
  return { ok, issues, read: rows.length };
}

// ---------------------------------------------------------------- écriture
export async function writeCollection(analysis, { includeOff = false, purge = false } = {}, onProgress = () => {}) {
  if (!auth.user) throw new Error('non connecté');
  const uid = auth.user.id;
  // séries personnelles d'abord
  for (const p of analysis.perso.values()) {
    let { error } = await sb.from('series_perso').upsert({ user_id: uid, code: p.code, nom: p.nom, licence: p.licence }, { onConflict: 'user_id,code' });
    if (error) throw error;
    ({ error } = await sb.from('series_perso_cartes').upsert([...p.cartes.values()].map((c) => ({ user_id: uid, ...c })), { onConflict: 'user_id,serie,carte' }));
    if (error) throw error;
  }
  await flush().catch(() => {});
  const lignes = analysis.ok.filter((o) => includeOff || !o.offCatalogue)
    .map((o) => ({ licence: o.licence, extension: o.extension, carte: o.carte, variante: o.variante, langue: o.langue, quantite: o.quantite, note: o.note }));
  {
    // une ligne importée auparavant avec une version non reconnue est remplacée par la bonne variante
    const inFile = new Set(lignes.map((l) => `${l.licence}|${l.extension}|${l.carte}|${l.variante}|${l.langue}`));
    const cards = new Map(analysis.ok.filter((o) => o.card).map((o) => [`${o.licence}|${o.extension}|${o.carte}`, o.card]));
    for (const r of db.rows.values()) {
      const card = cards.get(`${r.licence}|${r.extension}|${r.carte}`);
      if (card && r.quantite > 0 && !card.variants.some((x) => x.k === r.variante)
        && !inFile.has(`${r.licence}|${r.extension}|${r.carte}|${r.variante}|${r.langue}`)) {
        lignes.push({ licence: r.licence, extension: r.extension, carte: r.carte, variante: r.variante, langue: r.langue, quantite: 0, note: null });
      }
    }
  }
  if (purge) {
    // remettre à zéro les cartes absentes du fichier, pour les licences qu'il contient
    const inFile = new Set(lignes.map((l) => `${l.licence}|${l.extension}|${l.carte}|${l.variante}|${l.langue}`));
    const lics = new Set(lignes.map((l) => l.licence));
    for (const r of db.rows.values()) {
      if (lics.has(r.licence) && r.quantite > 0 && !inFile.has(`${r.licence}|${r.extension}|${r.carte}|${r.variante}|${r.langue}`)) {
        lignes.push({ licence: r.licence, extension: r.extension, carte: r.carte, variante: r.variante, langue: r.langue, quantite: 0, note: null });
      }
    }
  }
  let done = 0;
  for (let i = 0; i < lignes.length; i += 400) {
    const { error } = await sb.rpc('ecrire_possessions', { lignes: lignes.slice(i, i + 400), mode: 'set', source: 'import' });
    if (error) throw error;
    done = Math.min(i + 400, lignes.length);
    onProgress(done, lignes.length);
  }
  invalidateSetData();
  await loadAll();
  return lignes.length;
}

export async function writeSuivies(analysis) {
  if (!auth.user) throw new Error('non connecté');
  const uid = auth.user.id;
  const rows = analysis.ok.map((o) => ({ user_id: uid, licence: o.licence, extension: o.extension, nom: o.nom, source: o.source,
    suivie: o.suivie, mode: db.suivies.get(setKey(o.licence, o.extension))?.mode || o.mode, note: o.note }));
  const { error } = await sb.from('extensions_suivies').upsert(rows, { onConflict: 'user_id,licence,extension' });
  if (error) throw error;
  await loadAll();
  return rows.length;
}
