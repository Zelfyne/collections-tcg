// Doubles : exemplaires en trop de ma collection (dans le filtre), valeur, export Excel pour vendre ou échanger.
import { scope, scopeName, render } from '../app.js';
import { loadIndex, LICENCES } from '../catalogue.js';
import { db, LANGS, LANG_LABEL, numCmp } from '../state.js';
import { esc, eur, html, plural, int, toast } from '../ui.js';
import { withData, cardRow, bindCards } from './common.js';
import { loadXlsx, saveFile, today, XLSX_TYPE } from '../files.js';

const D = { sort: 'val', max: 100 };

export async function viewDoubles() {
  const sets = await scope();
  const data = await withData(sets);
  const list = data.flatMap((x) => x.st.surplus.map((d) => ({ ...d, x, total: d.n * d.price })));
  const n = list.reduce((a, d) => a + d.n, 0);
  const deckNote = [...db.decks.values()].some((d) => d.cartes.length) ? ' Les exemplaires utilisés dans mes decks sont gardés.' : '';
  if (!n) {
    return html(`<section><p class="empty">Aucun double dans ${esc(await scopeName())}.</p>
      <p class="note">Un double est un exemplaire en plus du premier. Dans une extension en master set, chaque version est comptée à part.${deckNote}</p></section>`);
  }
  const value = list.reduce((a, d) => a + d.total, 0);
  const order = new Map(data.map((x, i) => [x, i]));
  if (D.sort === 'val') list.sort((a, b) => b.total - a.total || b.n - a.n);
  else list.sort((a, b) => order.get(a.x) - order.get(b.x) || numCmp(a.card.num, b.card.num));
  const anyMaster = data.some((x) => x.st.mode === 'master'), anyBase = data.some((x) => x.st.mode !== 'master');

  const row = (d) => {
    const multiLang = (LANGS[d.x.sd.licence] || []).length > 1;
    const sub = [d.x.s.name, `n° ${d.v?.pn || d.card.num}`, d.v && !(d.v.main && d.v.k === 'normal') ? d.v.label : '', multiLang ? (LANG_LABEL[d.langue] || d.langue) : '']
      .filter(Boolean).map(esc).join(' · ');
    return cardRow(d.x.sd, d.v?.img ? { ...d.card, img: d.v.img } : d.card, sub,
      `<span class="dq"><b class="num">${d.total ? esc(eur(d.total)) : '—'}</b><small>×${d.n}${d.n > 1 && d.price ? ` · ${esc(eur(d.price))}` : ''}</small></span>`);
  };
  const node = html(`<section>
    <div class="hero" style="padding-bottom:0"><p class="lbl">Doubles · ${esc(await scopeName())}</p>
      <p class="big num">${value ? esc(eur(value)) : '—'}</p>
      <p class="chg">${plural(n, 'exemplaire')} en trop · ${plural(list.length, 'ligne')}</p></div>
    <div class="tools"><div class="seg">${[['val', 'Par valeur'], ['ext', 'Par extension']]
      .map(([k, l]) => `<button data-dsort="${k}" aria-pressed="${D.sort === k}">${l}</button>`).join('')}</div>
      <button class="btn y block" id="dx">Exporter la liste (Excel)</button></div>
    <div id="dl">${list.slice(0, D.max).map(row).join('')}</div>
    ${list.length > D.max ? `<button class="btn ghost block" id="dmore" style="margin-top:12px">Afficher la suite (${int(list.length - D.max)})</button>` : ''}
    <p class="note">${anyBase ? 'Une carte suffit : je garde l\'exemplaire le plus cher, les autres (autres versions et langues comprises) sont en trop.' : ''}
      ${anyMaster ? ' Extensions en master set : un exemplaire de chaque version est gardé.' : ''}${deckNote} Prix Cardmarket (tendance).</p>
  </section>`);
  bindCards(node);
  node.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (t?.dataset.dsort) { D.sort = t.dataset.dsort; D.max = 100; render(); }
    if (t?.id === 'dmore') { D.max += 300; render(); }
    if (t?.id === 'dx') exportDoubles(list, t);
  });
  return node;
}

async function exportDoubles(list, btn) {
  const name = `Doubles cartes - ${today()}.xlsx`;
  btn.disabled = true;
  try {
    const X = await loadXlsx();
    const idx = await loadIndex();
    const n = list.length;
    const F = { name: 'Arial', sz: 10 };
    const H = { font: { ...F, bold: true, color: { rgb: 'FFFFFF' } }, fill: { patternType: 'solid', fgColor: { rgb: '111111' } }, alignment: { vertical: 'center' } };
    const EUR = '#,##0.00 "€"';
    const r2 = (v) => Math.round(v * 100) / 100;
    const ws = X.utils.aoa_to_sheet([
      ['Jeu', 'Extension', 'N°', 'Carte', 'Version', 'Langue', 'Rareté', 'En trop', 'Prix unitaire', 'Total'],
      ...list.map((d) => [LICENCES[d.x.sd.licence] || d.x.sd.licence, d.x.s.name, d.v?.pn || d.card.num, d.card.name, d.v?.label || d.vk || 'Normale',
        LANG_LABEL[d.langue] || d.langue, d.card.rarity || '', d.n, r2(d.price), r2(d.total)]),
      ['Total', '', '', '', '', '', '', null, '', null],
    ]);
    ws[`H${n + 2}`] = { t: 'n', f: `SUM(H2:H${n + 1})`, v: list.reduce((a, d) => a + d.n, 0) };
    ws[`J${n + 2}`] = { t: 'n', f: `SUM(J2:J${n + 1})`, v: r2(list.reduce((a, d) => a + d.total, 0)) };
    for (const a of Object.keys(ws)) {
      if (a[0] === '!') continue;
      const r = X.utils.decode_cell(a).r;
      ws[a].s = r === 0 ? H : { font: { ...F, bold: r === n + 1 }, ...('IJ'.includes(a[0]) && r ? { numFmt: EUR } : {}) };
    }
    ws['!cols'] = [18, 28, 8, 32, 20, 8, 22, 9, 14, 12].map((wch) => ({ wch }));
    ws['!autofilter'] = { ref: `A1:J${n + 1}` };
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, ws, 'Doubles');
    wb.Props = { Title: `Doubles — cote Cardmarket du ${idx.date}`, Author: 'Collections TCG', CreatedDate: new Date() };
    const data = new Uint8Array(X.write(wb, { bookType: 'xlsx', type: 'array' }));
    if (await saveFile(data, name, XLSX_TYPE) === 'telecharge') toast('Fichier Excel téléchargé');
  } catch (e) {
    if (e?.name !== 'AbortError') toast(`Export impossible : ${e?.message || e}`);
  }
  btn.disabled = false;
}
