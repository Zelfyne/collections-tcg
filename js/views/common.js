// Éléments partagés par les écrans.
import { getSetData, setStats } from '../state.js';
import { esc, thumb } from '../ui.js';
import { openCard } from './carte.js';

/** Charge catalogue + prix + statistiques pour une liste d'extensions. */
export async function withData(sets) {
  const out = await Promise.all(sets.map(async (s) => {
    const sd = await getSetData(s.licence, s.id).catch((e) => { console.warn(s.key, e); return null; });
    return sd ? { s, sd, st: setStats(sd) } : null;
  }));
  return out.filter(Boolean);
}

/** Ligne « vignette + nom + détail + montant », ouvre la fiche. */
export function cardRow(sd, card, sub, right) {
  return `<button class="row" data-card="${esc(`${sd.licence}/${sd.id}/${card.id}`)}"><span class="mini">${thumb(card)}</span>
    <span class="t"><b>${esc(card.name)}</b><small>${sub}</small></span>${right}</button>`;
}

/** Délégation : tout élément [data-card="lic/ext/id"] ouvre la fiche de la carte. */
export function bindCards(node, opts = {}) {
  node.addEventListener('click', (e) => {
    const t = e.target.closest('[data-card]');
    if (!t || !node.contains(t)) return;
    if (opts.intercept?.(t, e)) return;
    const [lic, ext, ...rest] = t.dataset.card.split('/');
    openCard(lic, ext, rest.join('/'), t.dataset.ver || null);
  });
  return node;
}

export const setHref = (s) => `#/collections/${encodeURIComponent(s.licence)}/${encodeURIComponent(s.id)}`;
