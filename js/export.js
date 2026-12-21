// Export lisible de mes cartes (CSV) dans le filtre licence / extension : pour construire un deck, trier dans Excel…
import { LICENCES } from './catalogue.js';
import { LANG_LABEL, ownedRows, priceOf } from './state.js';
import { saveFile, today } from './files.js';

const cell = (v) => { const s = String(v ?? ''); return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

/** Une ligne par carte possédée, versions et langues regroupées ; données de jeu quand le catalogue les a (Riftbound). */
export function cardsCsv(data) {
  const rows = [];
  for (const { s, sd } of data) {
    for (const c of sd.cards) {
      const own = ownedRows(sd, c.id).filter((r) => r.quantite > 0);
      if (own.length) rows.push({ s, sd, c, own, n: own.reduce((a, r) => a + r.quantite, 0) });
    }
  }
  const has = (f) => rows.some(({ c }) => f(c));
  const cols = [
    ['Quantité', (r) => r.n], ['Nom', (r) => r.c.name],
    has((c) => c.nameEn) && ['Nom anglais', (r) => r.c.nameEn],
    new Set(rows.map((r) => r.sd.licence)).size > 1 && ['Jeu', (r) => LICENCES[r.sd.licence] || r.sd.licence],
    ['Extension', (r) => r.s.name], ['Numéro', (r) => r.c.num],
    has((c) => c.cat) && ['Type', (r) => r.c.cat],
    ...(has((c) => c.game) ? [['Domaine', (r) => (r.c.game?.dom || []).join(' / ')], ['Énergie', (r) => r.c.game?.en], ['Coût de puissance', (r) => r.c.game?.pow],
      ['Force', (r) => r.c.game?.might], ['Tags', (r) => (r.c.game?.tags || []).join(', ')]] : []),
    ['Rareté', (r) => r.c.rarity],
    ['Versions', (r) => r.own.map((o) => `${r.c.variants.find((v) => v.k === o.variante)?.label || o.variante} ${LANG_LABEL[o.langue] || o.langue} ×${o.quantite}`).join(', ')],
    ['Valeur (€)', (r) => r.own.reduce((a, o) => a + o.quantite * priceOf(r.sd, r.c, o.variante), 0).toFixed(2).replace('.', ',')],
    has((c) => c.game) && ['Texte', (r) => r.c.game?.txt],
  ].filter(Boolean);
  const lines = [cols.map(([h]) => h).join(';'), ...rows.map((r) => cols.map(([, f]) => cell(f(r))).join(';'))];
  return { csv: `\ufeff${lines.join('\r\n')}\r\n`, cards: rows.length, copies: rows.reduce((a, r) => a + r.n, 0) };
}

export async function exportCards(data, label) {
  const { csv, cards, copies } = cardsCsv(data);
  if (!cards) throw new Error('aucune carte possédée dans ce filtre');
  const name = `Mes cartes - ${label.replace(/[\\/:*?"<>|]/g, ' ').trim()} - ${today()}.csv`;
  return { how: await saveFile(csv, name, 'text/csv'), cards, copies };
}
