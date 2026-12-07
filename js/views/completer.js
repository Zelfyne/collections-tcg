// Compléter : coût pour finir, cartes à viser, budget d'achat (3 priorités), liste d'achat, export Excel.
import { scope, scopeName, render } from '../app.js';
import { loadIndex, LICENCES } from '../catalogue.js';
import { priceDetail, addQty, setQty, getQty } from '../state.js';
import { esc, eur, html, ring, thumb, toast, plural } from '../ui.js';
import { withData, bindCards } from './common.js';
import { prefLang } from './collections.js';

// ---------------------------------------------------------------- état (gardé sur l'appareil)
const B = { budget: 50, mode: 'nb', buy: new Map(), prop: null, buySet: null, showAll: false };
const LIST_MAX = 20;
try {
  const s = JSON.parse(localStorage.getItem('ctcg-achat') || '{}');
  B.budget = s.budget || 50;
  B.mode = s.mode || 'nb';
  B.buy = new Map(s.buy || []);
} catch (e) { /* défaut */ }
const save = () => localStorage.setItem('ctcg-achat', JSON.stringify({ budget: B.budget, mode: B.mode, buy: [...B.buy] }));

const MODES = {
  nb: ['Le plus de cartes', 'Les moins chères d\'abord : le plus de cartes possible pour le budget.'],
  deals: ['Bonnes affaires', 'D\'abord les cartes sous leur moyenne 30 jours ou qui finissent presque une rareté, puis les moins chères.'],
  finish: ['Finir des raretés', 'D\'abord les raretés que le budget permet de terminer en entier, puis les moins chères.'],
};

const ukey = (sd, u) => `${sd.licence}/${sd.id}/${u.card.id}/${u.v.k}`;

/** Unités manquantes cotées d'une extension, avec leurs signaux. */
function candidates(x) {
  const { sd, st } = x;
  const groups = new Map();
  for (const u of st.units) {
    const r = u.card.rarity || '—';
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(u);
  }
  return st.units.filter((u) => !u.q && u.price > 0).map((u) => {
    const g = groups.get(u.card.rarity || '—');
    const left = g.filter((y) => !y.q).length;
    const d = priceDetail(sd, u.card, u.v.k);
    const below = !!(d && d[1] && d[4] && d[1] < d[4] * 0.95);
    const near = g.length >= 5 && left <= 3;
    return { x, sd, u, k: ukey(sd, u), price: u.price, below, near, left, group: g, rarity: u.card.rarity || '—' };
  });
}

function tagsOf(c) {
  const out = [];
  if (c.below) out.push('<span class="tag">Sous sa moyenne 30 j</span>');
  if (c.near) out.push(`<span class="tag y">${c.left === 1 ? 'Dernière' : `Plus que ${c.left}`} · ${esc(c.rarity)}</span>`);
  return out.join('');
}

function propose(data) {
  const pool = data.flatMap(candidates);
  const pick = new Map();
  let left = B.budget;
  const take = (c, why) => {
    if (pick.has(c.k) || c.price > left + 1e-9) return false;
    pick.set(c.k, { ...c, why });
    left -= c.price;
    return true;
  };
  if (B.mode === 'deals') {
    pool.map((c) => ({ c, sc: c.below + c.near, why: [c.below && 'Sous sa moyenne 30 j', c.near && `${c.left === 1 ? 'Dernière' : `Plus que ${c.left}`} · ${c.rarity}`].filter(Boolean).join(' · ') }))
      .filter((y) => y.sc).sort((a, b) => b.sc - a.sc || a.c.price - b.c.price).forEach((y) => take(y.c, y.why));
  }
  if (B.mode === 'finish') {
    const grp = new Map();
    for (const c of pool) {
      const gk = `${c.sd.licence}/${c.sd.id}|${c.rarity}`;
      if (!grp.has(gk)) grp.set(gk, []);
      grp.get(gk).push(c);
    }
    [...grp.values()].filter((a) => a.length === a[0].group.filter((y) => !y.q).length) // toutes cotées
      .map((a) => ({ a, cost: a.reduce((t, c) => t + c.price, 0) })).sort((p, q) => p.cost - q.cost)
      .forEach(({ a, cost }) => { if (cost <= left + 1e-9) a.forEach((c) => take(c, `Termine la rareté ${c.rarity}`)); });
  }
  for (const c of [...pool].sort((a, b) => a.price - b.price)) {
    if (c.price > left + 1e-9) break;
    take(c, 'Petit prix');
  }
  B.buy = new Map([...pick].map(([k, c]) => [k, c.why]));
  const touched = [...new Set([...pick.values()].map((c) => c.x))];
  B.prop = {
    budget: B.budget, n: pick.size, total: B.budget - left,
    gains: touched.map((x) => {
      const add = [...pick.values()].filter((c) => c.x === x).length;
      return { nom: x.s.name, before: x.st.pc, after: ((x.st.own + add) / x.st.total) * 100 };
    }),
  };
  save();
}

/** Lignes de la liste d'achat (dans l'ordre extension puis numéro). */
function buyRows(all) {
  const byKey = new Map(all.map((c) => [c.k, c]));
  return [...B.buy].map(([k, why]) => {
    const c = byKey.get(k);
    if (!c) return null;
    return { k, c, set: c.sd.name, jeu: LICENCES[c.sd.licence], n: c.u.card.num, nom: c.u.card.name, r: c.rarity,
      version: c.u.v.label, p: c.price, why: why || 'Choix manuel' };
  }).filter(Boolean).sort((a, b) => a.set.localeCompare(b.set) || a.n.localeCompare(b.n, 'fr', { numeric: true }));
}

export async function viewCompleter() {
  const sets = (await scope()).filter((s) => s.tracked);
  if (!sets.length) {
    return html(`<section><div class="card"><h2>Aucune extension suivie</h2>
      <p class="small">Compléter travaille sur les extensions suivies${(await scope()).length ? ' de ce filtre' : ''}.
      Cochez « Suivie » en haut du classeur d'une extension, ou importez la liste des extensions suivies.</p>
      <a class="btn ghost block" href="#/collections">Mes collections</a></div></section>`);
  }
  const data = await withData(sets);
  const name = await scopeName();
  const all = data.flatMap(candidates);
  // une carte achetée entre-temps sort de la liste
  for (const k of [...B.buy.keys()]) if (!all.some((c) => c.k === k)) B.buy.delete(k);
  const sel = buyRows(all);
  const tot = sel.reduce((a, r) => a + r.p, 0), rest = B.budget - tot;
  const rows = data.slice().sort((a, b) => b.st.pc - a.st.pc);
  const pick = data.find((x) => x.s.key === B.buySet) || data[0];
  const cands = candidates(pick);
  const byR = new Map();
  for (const u of pick.st.units) {
    const r = u.card.rarity || '—';
    if (!byR.has(r)) byR.set(r, { r, n: 0, m: 0, cost: 0, unpriced: 0 });
    const g = byR.get(r);
    g.n++;
    if (!u.q) { g.m++; g.cost += u.price; if (!u.price) g.unpriced++; }
  }
  const rarities = [...byR.values()].filter((g) => g.m).sort((a, b) => a.cost - b.cost);
  const aim = cands.slice().sort((a, b) => (b.below + b.near) - (a.below + a.near) || a.price - b.price).slice(0, 25);
  const label = (c) => `n° ${esc(c.u.card.num)} · ${esc(c.rarity)}${pick.st.mode === 'master' || c.u.v.main !== 1 ? ` · ${esc(c.u.v.label)}` : ''}`;

  const node = html(`<section>
    <h2>Budget d'achat</h2><div class="panel">
      <label class="lbl" for="bud">Montant</label>
      <div class="tools" style="padding:4px 0 8px"><input class="inp" id="bud" type="number" inputmode="decimal" min="1" step="1" value="${B.budget}" style="width:7em"><span>€</span>
        ${[20, 50, 100, 200].map((v) => `<button class="chip" data-bud="${v}" aria-pressed="${B.budget === v}">${v} €</button>`).join('')}</div>
      <p class="note" style="margin:0 0 10px">Sur ${esc(name)} (extensions suivies) : changez la licence ou l'extension en haut.</p>
      <p class="lbl" style="margin:0 0 4px">Priorité</p>
      <div class="seg">${Object.entries(MODES).map(([k, [l]]) => `<button data-bmode="${k}" aria-pressed="${B.mode === k}">${l}</button>`).join('')}</div>
      <p class="note">${MODES[B.mode][1]}</p>
      <button class="btn y block" id="propose" style="margin-top:12px">Proposer une liste</button>
      ${B.prop ? `<div class="res"><p class="big num" style="font-size:34px">${plural(B.prop.n, 'carte')}</p>
        <p style="margin:0">pour <b class="nw">${esc(eur(B.prop.total))}</b> sur ${esc(eur(B.prop.budget))} · reste <b class="nw">${esc(eur(B.prop.budget - B.prop.total))}</b></p>
        ${B.prop.gains.map((g) => `<div class="hb"><span>${esc(g.nom)}</span><span class="bar" style="display:block"><i style="width:${g.after}%;background:var(--yl)"></i></span><span class="num">${Math.floor(g.before)} → <b>${Math.floor(g.after)} %</b></span></div>`).join('')}</div>` : ''}
    </div>
    ${sel.length ? `<h2>Ma liste d'achat <small class="lbl">· ${plural(sel.length, 'carte')}</small></h2>${(B.showAll ? sel : sel.slice(0, LIST_MAX)).map((r) => `<div class="row static"><input type="checkbox" class="ck" data-buy="${esc(r.k)}" checked aria-label="Retirer ${esc(r.nom)} de la liste">
      <button class="mini" data-card="${esc(`${r.c.sd.licence}/${r.c.sd.id}/${r.c.u.card.id}`)}">${thumb(r.c.u.card)}</button>
      <span class="t"><b>${esc(r.nom)}</b><small>${esc(r.set)} · n° ${esc(r.n)} · ${esc(r.r)}${r.c.u.v.main ? '' : ` · ${esc(r.version)}`}</small><span style="display:block">${r.why ? `<span class="tag">${esc(r.why)}</span>` : ''}</span></span>
      <b class="num">${esc(eur(r.p))}</b></div>`).join('')}
      ${sel.length > LIST_MAX ? `<button class="btn ghost block" id="showall">${B.showAll ? 'Réduire la liste' : `Afficher les ${sel.length - LIST_MAX} autres`}</button>` : ''}
      <div class="tools"><button class="btn ghost grow" id="bought">Marquer comme achetées</button><button class="btn ghost" id="clearbuy">Vider</button></div>` : ''}
    <h2>Au plus près de la fin</h2>${rows.map(({ s, st }) => `<div class="row static">${ring(st.pc)}<span class="t"><b>${esc(s.name)}</b>
      <small>${plural(st.miss.length, 'manquante')}${st.mode === 'master' ? ' (master set)' : ''} · finir : <span class="nw">${esc(eur(st.cost))}</span>${st.unpriced ? ` (+${st.unpriced} sans cote)` : ''}</small></span>
      <span class="num" style="text-align:right"><small class="lbl">+10 % pour</small><br><b>${st.ten != null ? esc(eur(st.ten)) : '—'}</b></span></div>`).join('')}
    <h2>Meilleurs prochains achats${data.length === 1 ? ` · ${esc(pick.s.name)}` : ''}</h2>
    ${data.length > 1 ? `<div class="chips">${data.map((x) => `<button class="chip" data-buyset="${esc(x.s.key)}" aria-pressed="${x === pick}">${esc(x.s.name)}</button>`).join('')}</div>` : ''}
    <p class="lbl" style="margin-top:8px">Finir une rareté</p>
    ${rarities.map((g) => `<div class="hb"><span>${esc(g.r)}</span><span class="lbl">${g.m} manquante${g.m > 1 ? 's' : ''} sur ${g.n}${g.unpriced ? ` (${g.unpriced} sans cote)` : ''}</span><b class="num">${esc(eur(g.cost))}</b></div>`).join('') || '<p class="note">Toutes les raretés sont complètes.</p>'}
    <p class="lbl" style="margin-top:16px">Cartes à viser</p>
    <p class="note" style="margin:0 0 4px">Signaux d'abord (prix sous la moyenne 30 jours, rareté presque complète), puis les moins chères.</p>
    ${aim.map((c) => `<div class="row static"><input type="checkbox" class="ck" data-buy="${esc(c.k)}" ${B.buy.has(c.k) ? 'checked' : ''} aria-label="Ajouter ${esc(c.u.card.name)} à la liste d'achat">
      <button class="mini" data-card="${esc(`${c.sd.licence}/${c.sd.id}/${c.u.card.id}`)}">${thumb(c.u.card)}</button>
      <span class="t"><b>${esc(c.u.card.name)}</b><small>${label(c)}</small><span style="display:block">${tagsOf(c)}</span></span><b class="num">${esc(eur(c.price))}</b></div>`).join('') || '<p class="empty">Rien ne manque ici (ou pas de cote).</p>'}
    <div class="buy" ${sel.length ? '' : 'hidden'}><span>${plural(sel.length, 'carte')} · <b class="nw">${esc(eur(tot))}</b><br>
      <small class="${rest < 0 ? 'down' : ''}" style="${rest < 0 ? '' : 'opacity:.75'}">${rest < 0 ? `dépasse le budget de ${esc(eur(-rest))}` : `reste ${esc(eur(rest))} sur ${esc(eur(B.budget))}`}</small></span>
      <button class="btn y" id="xlsx">Excel</button><button class="btn ghost" id="copy" style="color:inherit;border-color:currentColor">Copier</button></div>
  </section>`);

  bindCards(node);
  const rerender = () => render();
  node.addEventListener('click', async (e) => {
    const t = e.target.closest('button,input[type=checkbox]');
    if (!t) return;
    const ds = t.dataset;
    if (ds.bud) { B.budget = +ds.bud; B.prop = null; save(); return rerender(); }
    if (ds.bmode) { B.mode = ds.bmode; B.prop = null; save(); return rerender(); }
    if (ds.buyset) { B.buySet = ds.buyset; return rerender(); }
    if (ds.buy) { if (t.checked) B.buy.set(ds.buy, 'Choix manuel'); else B.buy.delete(ds.buy); save(); return rerender(); }
    if (t.id === 'propose') { propose(data); B.showAll = false; return rerender(); }
    if (t.id === 'showall') { B.showAll = !B.showAll; return rerender(); }
    if (t.id === 'clearbuy') { B.buy.clear(); B.prop = null; save(); return rerender(); }
    if (t.id === 'bought') {
      const done = sel.map((r) => {
        const lang = prefLang(r.c.sd.licence);
        const before = getQty(r.c.sd.licence, r.c.sd.id, r.c.u.card.id, r.c.u.v.k, lang);
        addQty(r.c.sd.licence, r.c.sd.id, r.c.u.card.id, r.c.u.v.k, lang, 1);
        return [r, lang, before];
      });
      const keep = new Map(B.buy);
      B.buy.clear(); B.prop = null; save();
      toast(`${plural(done.length, 'carte ajoutée', 'cartes ajoutées')} à la collection`, () => {
        for (const [r, lang, before] of done) setQty(r.c.sd.licence, r.c.sd.id, r.c.u.card.id, r.c.u.v.k, lang, before);
        B.buy = keep; save(); rerender();
      });
      return rerender();
    }
    if (t.id === 'xlsx') return exportXlsx(sel);
    if (t.id === 'copy') {
      const txt = ['Extension\tN°\tCarte\tVersion\tRareté\tPrix\tPourquoi',
        ...sel.map((r) => [r.set, r.n, r.nom, r.version, r.r, String(r.p).replace('.', ','), r.why].join('\t'))].join('\n');
      navigator.clipboard?.writeText(txt).then(() => toast('Liste copiée : à coller dans Excel'), () => toast('Copie refusée par le navigateur'));
    }
  });
  node.querySelector('#bud').addEventListener('change', (e) => {
    const v = parseFloat(String(e.target.value).replace(',', '.'));
    if (v > 0) { B.budget = Math.round(v * 100) / 100; B.prop = null; save(); rerender(); }
  });
  return node;
}

// ---------------------------------------------------------------- export Excel
function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  loadXlsx.p ??= new Promise((ok, ko) => {
    const sc = document.createElement('script');
    sc.src = new URL('../vendor/xlsx-js-style-1.2.0.js', import.meta.url).href;
    sc.onload = () => ok(window.XLSX);
    sc.onerror = () => { loadXlsx.p = null; ko(new Error('bibliothèque Excel indisponible hors ligne')); };
    document.head.appendChild(sc);
  });
  return loadXlsx.p;
}
const today = () => new Date().toLocaleDateString('sv-SE');

async function buildXlsx(rows) {
  const X = await loadXlsx();
  const idx = await loadIndex();
  const n = rows.length;
  const F = { name: 'Arial', sz: 10 };
  const H = { font: { ...F, bold: true, color: { rgb: 'FFFFFF' } }, fill: { patternType: 'solid', fgColor: { rgb: '111111' } }, alignment: { vertical: 'center' } };
  const EUR = '#,##0.00 "€"';
  const total = Math.round(rows.reduce((a, r) => a + r.p, 0) * 100) / 100;
  const ws = X.utils.aoa_to_sheet([
    ['Extension', 'Jeu', 'N°', 'Carte', 'Version', 'Rareté', 'Prix Cardmarket', 'Pourquoi', 'Acheté'],
    ...rows.map((r) => [r.set, r.jeu, r.n, r.nom, r.version, r.r, r.p, r.why, '']),
    ['Total', '', '', '', '', '', null, '', ''],
  ]);
  ws[`G${n + 2}`] = { t: 'n', f: `SUM(G2:G${n + 1})`, v: total };
  for (const a of Object.keys(ws)) {
    if (a[0] === '!') continue;
    const r = X.utils.decode_cell(a).r;
    ws[a].s = r === 0 ? H : { font: { ...F, bold: r === n + 1 }, ...(a[0] === 'G' && r ? { numFmt: EUR } : {}) };
  }
  ws['!cols'] = [26, 10, 8, 32, 18, 22, 15, 30, 9].map((wch) => ({ wch }));
  ws['!autofilter'] = { ref: `A1:I${n + 1}` };
  const g = B.prop?.gains || [];
  const ws2 = X.utils.aoa_to_sheet([
    ['Liste d\'achat', ''], ['Date', today()], ['Budget', B.budget], ['Total de la liste', total],
    ['Reste', Math.round((B.budget - total) * 100) / 100], ['Cartes', n], ['Priorité', MODES[B.mode][0]],
    ['Prix', `Cote Cardmarket (tendance) du ${idx.date}`], [], ['Extension', 'Avancement avant', 'Après achat'],
    ...g.map((x) => [x.nom, x.before / 100, x.after / 100]),
  ]);
  for (const a of Object.keys(ws2)) {
    if (a[0] === '!') continue;
    const { r, c } = X.utils.decode_cell(a);
    ws2[a].s = r === 0 ? { font: { ...F, sz: 14, bold: true } } : r === 9 ? H
      : { font: { ...F, bold: c === 0 }, ...(r >= 2 && r <= 4 && c === 1 ? { numFmt: EUR } : r >= 10 && c ? { numFmt: '0%' } : {}) };
  }
  ws2['!cols'] = [{ wch: 30 }, { wch: 34 }, { wch: 14 }];
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, 'Liste d\'achat');
  X.utils.book_append_sheet(wb, ws2, 'Synthèse');
  wb.Props = { Title: 'Liste d\'achat', Author: 'Collections TCG', CreatedDate: new Date() };
  return new Uint8Array(X.write(wb, { bookType: 'xlsx', type: 'array' }));
}

async function exportXlsx(rows) {
  const name = `Liste d'achat cartes - ${today()}.xlsx`;
  try {
    const data = await buildXlsx(rows);
    const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const file = new File([data], name, { type });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: name });
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type }));
    a.download = name;
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    toast('Fichier Excel téléchargé');
  } catch (e) {
    if (e?.name !== 'AbortError') toast(`Export impossible : ${e?.message || e}`);
  }
}

