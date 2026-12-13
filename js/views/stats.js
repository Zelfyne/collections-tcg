// Stats : valeur dans le temps, valeur par licence / extension, avancement par rareté, doubles.
import { scope, filter, render } from '../app.js';
import { LICENCES } from '../catalogue.js';
import { valueHistory } from '../state.js';
import { esc, eur, html, curve, plural } from '../ui.js';
import { withData, cardRow, bindCards } from './common.js';

const S = { range: 30, statSet: null };

export async function viewStats() {
  const sets = await scope();
  if (!sets.length) return html('<section><p class="empty">Aucune extension dans ce filtre.</p></section>');
  const data = await withData(sets);
  const byLic = filter.lic === 'all' && filter.ext === 'all';
  const groups = byLic
    ? Object.keys(LICENCES).map((l) => ({ nom: LICENCES[l], v: data.filter((x) => x.s.licence === l).reduce((a, x) => a + x.st.value, 0) })).filter((g) => g.v)
    : data.map((x) => ({ nom: x.s.name, v: x.st.value })).filter((g) => g.v);
  groups.sort((a, b) => b.v - a.v);
  const vmax = Math.max(...groups.map((g) => g.v), 1);

  const pick = data.find((x) => x.s.key === S.statSet) || data[0];
  const rar = new Map();
  for (const u of pick.st.units) {
    const r = u.card.rarity || '—';
    if (!rar.has(r)) rar.set(r, { n: 0, o: 0 });
    rar.get(r).n++;
    if (u.q) rar.get(r).o++;
  }
  const dbl = data.flatMap((x) => x.st.surplus.map((d) => ({ x, d, v: d.n * d.price }))).sort((a, b) => b.v - a.v).slice(0, 5);
  const nDbl = data.reduce((a, x) => a + x.st.dbl, 0), vDbl = data.reduce((a, x) => a + x.st.dblv, 0);
  const own = data.reduce((a, x) => a + x.st.own, 0), tot = data.reduce((a, x) => a + x.st.total, 0);
  const nCards = data.reduce((a, x) => a + x.st.units.reduce((b, u) => b + u.q, 0), 0);

  const node = html(`<section>
    <div id="vt"><h2>Valeur dans le temps</h2>
      <div class="seg" style="max-width:300px">${[[7, '7 j'], [30, '30 j'], [365, '1 an']].map(([k, l]) => `<button data-range="${k}" aria-pressed="${S.range === k}">${l}</button>`).join('')}</div>
      <div class="fig" style="height:200px"><svg id="curve2" role="img" aria-label="Valeur dans le temps"></svg></div>
      <p class="note" id="vtnote">Cotes Cardmarket relevées chaque nuit ; quantités passées reconstituées depuis le journal de mes saisies.</p></div>
    ${groups.length ? `<h2>Valeur par ${byLic ? 'licence' : 'extension'}</h2>${groups.map((g) => `<div class="hb"><span>${esc(g.nom)}</span><span class="bar b" style="display:block"><i style="width:${(g.v / vmax) * 100}%"></i></span><b class="num">${esc(eur(g.v))}</b></div>`).join('')}` : ''}
    <h2>En chiffres</h2>
    <div class="kv"><div><b>${nCards.toLocaleString('fr-FR')}</b><span>cartes possédées</span></div>
      <div><b>${own.toLocaleString('fr-FR')} / ${tot.toLocaleString('fr-FR')}</b><span>${data.some((x) => x.st.mode === 'master') ? 'versions' : 'cartes'} différentes</span></div>
      <div><b>${data.length}</b><span>extensions</span></div></div>
    <h2>Avancement par rareté</h2>
    ${data.length > 1 ? `<div class="chips">${data.map((x) => `<button class="chip" data-statset="${esc(x.s.key)}" aria-pressed="${x === pick}">${esc(x.s.name)}</button>`).join('')}</div>` : ''}
    ${[...rar].sort((a, b) => b[1].n - a[1].n).slice(0, 12).map(([r, v]) => `<div class="hb"><span>${esc(r)}</span><span class="bar" style="display:block"><i style="width:${(v.o / v.n) * 100}%"></i></span><span class="num">${v.o} / ${v.n}</span></div>`).join('')}
    <h2>Doubles</h2><p style="margin:0">${plural(nDbl, 'exemplaire')} en trop${vDbl > 0 ? `, soit <b class="nw">${esc(eur(vDbl))}</b>` : ''}.</p>
    ${dbl.map(({ x, d, v }) => cardRow(x.sd, d.v?.img ? { ...d.card, img: d.v.img } : d.card, `${esc(x.s.name)} · ${d.n} en trop${d.v && !(d.v.main && d.v.k === 'normal') ? ` · ${esc(d.v.label)}` : ''}`, `<b class="num">${v ? esc(eur(v)) : '—'}</b>`)).join('')}
    ${nDbl ? '<a class="btn ghost block" href="#/doubles" style="margin-top:12px">Voir tous mes doubles</a>' : ''}
  </section>`);
  bindCards(node);
  node.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (t?.dataset.range) { S.range = +t.dataset.range; render(); }
    if (t?.dataset.statset) { S.statSet = t.dataset.statset; render(); }
  });
  valueHistory(sets, S.range).then((pts) => {
    if (pts.length >= 2) curve(node.querySelector('#curve2'), pts);
    else {
      node.querySelector('.fig').hidden = true;
      node.querySelector('#vtnote').textContent = 'La courbe se dessinera au fil des relevés de prix quotidiens (un point par nuit).';
    }
  });
  return node;
}
