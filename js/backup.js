// Sauvegarde complète de ma collection dans un fichier (JSON), et restauration depuis ce fichier.
// Le fichier reste sur l'appareil : possessions, extensions suivies, séries personnelles, prix saisis à la main, decks.
import { sb, auth } from './store.js';
import { flush, loadAll, invalidateSetData, noTable } from './state.js';

const APP = 'collections-tcg';
const TABLES = {
  possessions: 'licence,extension,carte,variante,langue,quantite,note',
  extensions_suivies: 'licence,extension,nom,source,suivie,mode,note',
  series_perso: 'code,nom,licence',
  series_perso_cartes: 'serie,carte,numero,nom,rarete,origine_extension,origine_carte,origine_variante',
  prix_manuels: 'licence,extension,carte,variante,prix',
  decks: 'code,nom,licence,cartes',
};

async function selectAll(table, columns) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select(columns).order('id', { ascending: true }).range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

/** Nombre de cartes par licence : [[licence, cartes], …], la plus fournie d'abord. */
export function countByLicence(possessions) {
  const n = new Map();
  for (const r of possessions) n.set(r.licence, (n.get(r.licence) || 0) + r.quantite);
  return [...n].sort((a, b) => b[1] - a[1]);
}

/** Lit toute ma collection dans la base (après envoi des saisies en attente). */
export async function buildBackup() {
  if (!auth.user) throw new Error('non connecté');
  if (!navigator.onLine) throw new Error('connexion nécessaire pour lire toute la collection');
  await flush();
  const out = { app: APP, version: 1, date: new Date().toISOString() };
  for (const [t, cols] of Object.entries(TABLES)) {
    // la table des decks peut ne pas exister encore dans la base
    out[t] = await selectAll(t, cols).catch((e) => { if (t === 'decks' && noTable(e)) return []; throw e; });
  }
  return out;
}

// ---------------------------------------------------------------- lecture d'un fichier de sauvegarde
const LIC = /^[a-z]{2,12}$/;
const str = (v, max = 300) => typeof v === 'string' && v.length <= max;
const opt = (v, max = 2000) => v == null || str(v, max);
const CHECK = {
  possessions: (r) => LIC.test(r.licence) && str(r.extension) && r.extension && str(r.carte) && r.carte && str(r.variante ?? '') && str(r.langue ?? 'fr', 8)
    && Number.isInteger(r.quantite) && r.quantite >= 0 && r.quantite < 10000 && opt(r.note),
  extensions_suivies: (r) => LIC.test(r.licence) && str(r.extension) && r.extension && opt(r.nom) && opt(r.source) && opt(r.note)
    && (r.suivie == null || typeof r.suivie === 'boolean') && (r.mode == null || r.mode === 'base' || r.mode === 'master'),
  series_perso: (r) => LIC.test(r.licence) && str(r.code) && r.code && str(r.nom) && r.nom,
  series_perso_cartes: (r) => str(r.serie) && r.serie && str(r.carte) && r.carte && str(r.numero) && opt(r.nom) && opt(r.rarete)
    && opt(r.origine_extension) && opt(r.origine_carte) && opt(r.origine_variante),
  prix_manuels: (r) => LIC.test(r.licence) && str(r.extension) && r.extension && str(r.carte) && r.carte && str(r.variante ?? '')
    && Number.isFinite(Number(r.prix)) && Number(r.prix) >= 0 && Number(r.prix) < 1e8,
  decks: (r) => LIC.test(r.licence) && str(r.code, 60) && r.code && str(r.nom) && r.nom && Array.isArray(r.cartes) && r.cartes.length <= 1000
    && r.cartes.every((c) => c && str(c.ext) && c.ext && str(c.carte) && c.carte && Number.isInteger(c.q) && c.q > 0 && c.q < 1000 && opt(c.nom)),
};
const pick = (r, cols) => Object.fromEntries(cols.split(',').map((c) => [c, r[c] ?? null]));

export const isBackup = (text) => /^\s*\{/.test(text) && text.includes(`"${APP}"`);

/** Vérifie le fichier : {date, data:{table:[lignes valides]}, bad:{table:n}, cards} ; lève une erreur s'il est illisible. */
export function analyseBackup(text) {
  let j;
  try { j = JSON.parse(text); } catch (e) { throw new Error('fichier de sauvegarde illisible (JSON invalide)'); }
  if (j?.app !== APP || !Array.isArray(j.possessions)) throw new Error('ce fichier n\'est pas une sauvegarde de Collections TCG');
  if (j.version !== 1) throw new Error('sauvegarde d\'une version plus récente de l\'appli : mettez l\'appli à jour');
  const data = {}, bad = {};
  for (const [t, cols] of Object.entries(TABLES)) {
    const rows = Array.isArray(j[t]) ? j[t] : [];
    data[t] = rows.filter((r) => r && typeof r === 'object' && CHECK[t](r)).map((r) => pick(r, cols));
    bad[t] = rows.length - data[t].length;
  }
  for (const r of data.possessions) { r.variante ??= ''; r.langue ||= 'fr'; }
  for (const r of data.prix_manuels) { r.variante ??= ''; r.prix = Number(r.prix); }
  for (const r of data.extensions_suivies) { r.suivie ??= true; r.mode ??= 'base'; }
  return { date: j.date || null, data, bad, cards: data.possessions.reduce((a, r) => a + r.quantite, 0) };
}

/** Écrit la sauvegarde dans la base. exact : ce qui n'est pas dans le fichier est retiré (cartes à 0, prix saisis effacés). */
export async function restoreBackup(a, { exact = false } = {}, onProgress = () => {}) {
  if (!auth.user) throw new Error('non connecté');
  const uid = auth.user.id;
  const d = a.data;
  await flush().catch(() => {});
  const up = async (table, rows, onConflict) => {
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await sb.from(table).upsert(rows.slice(i, i + 500).map((r) => ({ user_id: uid, ...r })), { onConflict });
      if (error) throw error;
    }
  };
  onProgress('séries personnelles');
  await up('series_perso', d.series_perso, 'user_id,code');
  await up('series_perso_cartes', d.series_perso_cartes, 'user_id,serie,carte');

  const key = (r) => `${r.licence}|${r.extension}|${r.carte}|${r.variante}|${r.langue}`;
  const lignes = d.possessions.slice();
  let current = null;
  if (exact) {
    current = { possessions: await selectAll('possessions', TABLES.possessions), prix: await selectAll('prix_manuels', TABLES.prix_manuels) };
    const inFile = new Set(lignes.map(key));
    for (const r of current.possessions) if (r.quantite > 0 && !inFile.has(key(r))) lignes.push({ ...r, quantite: 0, note: null });
  }
  for (let i = 0; i < lignes.length; i += 400) {
    onProgress(`cartes ${Math.min(i + 400, lignes.length)} / ${lignes.length}`);
    const { error } = await sb.rpc('ecrire_possessions', { lignes: lignes.slice(i, i + 400), mode: 'set', source: 'import' });
    if (error) throw error;
  }
  onProgress('extensions suivies et prix');
  await up('extensions_suivies', d.extensions_suivies, 'user_id,licence,extension');
  await up('prix_manuels', d.prix_manuels, 'user_id,licence,extension,carte,variante');
  if (d.decks.length) await up('decks', d.decks, 'user_id,code');
  if (exact) {
    const pk = (r) => `${r.licence}|${r.extension}|${r.carte}|${r.variante}`;
    const keep = new Set(d.prix_manuels.map(pk));
    for (const r of current.prix) {
      if (keep.has(pk(r))) continue;
      const { error } = await sb.from('prix_manuels').delete().match({ licence: r.licence, extension: r.extension, carte: r.carte, variante: r.variante });
      if (error) throw error;
    }
  }
  invalidateSetData();
  await loadAll();
  return lignes.length;
}
