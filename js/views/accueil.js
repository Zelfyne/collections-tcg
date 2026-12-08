// Accueil : valeur, courbe, avancement des extensions, top cartes, mouvements.
import { scope, scopeName } from '../app.js';
import { LICENCES } from '../catalogue.js';
import { db, valueHistory, priceMove, priceOf, getSetData, setKey } from '../state.js';
import { esc, eur, pct, ring, html, curve, dateFr, plural } from '../ui.js';
import { withData, cardRow, bindCards, setHref } from './common.js';

export async function viewAccueil() {
  const sets = await scope();
  if (!sets.length) return emptyHome();
  const data = await withData(sets);
  const name = await scopeName();
  const total = data.reduce((a, x) => a + x.st.value, 0);
  const allTopps = data.length && data.every((x) => x.sd.licence === 'topps') && !total;

  // cartes possédées (carte × variante), pour le top et les mouvements
  const owned = [];
  for (const { sd } of data) {
    for (const [cid, rows] of db.bySet.get(setKey(sd.licence, sd.id)) || []) {
      const card = sd.byId.get(cid);
      if (!card) continue;
      const byV = new Map();
      for (const r of rows) byV.set(r.variante, (byV.get(r.variante) || 0) + r.quantite);
      for (const [vk, q] of byV) owned.push({ sd, card, vk, q, p: priceOf(sd, card, vk) });
    }
  }
  const top = owned.filter((o) => o.p > 0).sort((a, b) => b.p - a.p).slice(0, 5);
  const label = (o) => o.card.variants.find((v) => v.k === o.vk)?.label || o.vk;

  const node = html(`<section>
    <div class="hero"><p class="lbl">Valeur · ${esc(name)}</p><p class="big num">${allTopps ? '—' : esc(eur(total))}</p>
      <p class="chg" id="chg"></p>
      <div class="fig" id="fig"><svg id="curve" role="img" aria-label="Évolution de la valeur"></svg></div>
      <p class="note" id="fignote"></p></div>
    <h2>${data.length > 1 ? 'Mes extensions' : 'Avancement'}</h2>
    ${data.map(({ s, st }) => `<a class="row" href="${setHref(s)}">${ring(st.pc)}<span class="t"><b>${esc(s.name)}${s.tracked ? '' : '<span class="badge">non suivie</span>'}</b>
      <small>${esc(LICENCES[s.licence] || s.licence)} · ${st.own} / ${st.total}${st.mode === 'master' ? ' (master set)' : ''}</small></span>
      <span class="num">${st.value ? esc(eur(st.value)) : '<small class="lbl">—</small>'}</span></a>`).join('')}
    ${top.length ? `<h2>Top cartes</h2>${top.map((o, n) => cardRow(o.sd, o.card, `${esc(o.sd.name)} · n° ${esc(o.card.num)} · ${esc(label(o))}${o.q > 1 ? ` · ×${o.q}` : ''}`,
      `<span class="num"><b>${esc(eur(o.p))}</b></span>`).replace('<b>', `<b>${n + 1}. `)).join('')}` : ''}
    <div id="moves"></div>
    <div id="journal"></div>
  </section>`);
  bindCards(node);

  // courbe + variation (asynchrone : lit l'historique des prix)
  (async () => {
    const pts = await valueHistory(sets, 30);
    const chg = node.querySelector('#chg');
    if (pts.length >= 2) {
      const i7 = Math.max(pts.length - 8, 0);
      const a = pts[i7].v, b = pts.at(-1).v;
      if (a) { chg.textContent = `${pct(((b - a) / a) * 100)} sur ${pts.length - 1 - i7 > 6 ? '7 jours' : plural(pts.length - 1 - i7, 'jour')}`; chg.className = `chg ${b >= a ? 'up' : 'down'}`; }
      curve(node.querySelector('#curve'), pts);
    } else {
      node.querySelector('#fig').hidden = true;
      node.querySelector('#fignote').textContent = 'La courbe se dessinera au fil des relevés de prix quotidiens (un point par jour).';
    }
  })();

  // mouvements de prix sur 7 jours (cartes possédées cotées au moins 1 €)
  (async () => {
    const cands = owned.filter((o) => o.p >= 1).slice(0, 400);
    const mv = (await Promise.all(cands.map(async (o) => ({ ...o, m: await priceMove(o.sd, o.card, o.vk, 7) })))).filter((o) => o.m && isFinite(o.m.pct) && o.m.pct);
    if (!mv.length) return;
    const ups = [...mv].sort((a, b) => b.m.pct - a.m.pct).filter((o) => o.m.pct > 0).slice(0, 3);
    const downs = [...mv].sort((a, b) => a.m.pct - b.m.pct).filter((o) => o.m.pct < 0).slice(0, 3);
    const r = (o) => cardRow(o.sd, o.card, esc(eur(o.p)), `<span class="num ${o.m.pct >= 0 ? 'up' : 'down'}">${esc(pct(o.m.pct))}</span>`);
    node.querySelector('#moves').innerHTML = `<h2>Mouvements sur 7 jours</h2><div class="cols">
      <div><p class="lbl">Plus fortes hausses</p>${ups.map(r).join('') || '<p class="note">Aucune</p>'}</div>
      <div><p class="lbl">Plus fortes baisses</p>${downs.map(r).join('') || '<p class="note">Aucune</p>'}</div></div>
      <p class="note">Cartes possédées cotées au moins 1 €.</p>`;
  })();

  // derniers mouvements de ma collection (journal Supabase)
  (async () => {
    const keys = new Set(sets.map((s) => s.key));
    const list = db.mouvements.filter((m) => keys.has(setKey(m.licence, m.extension)));
    if (!list.length) return;
    const lines = [];
    const imports = new Map();
    for (const m of list) {
      if (m.source === 'import') {
        const d = m.at.slice(0, 10);
        const g = imports.get(d) || { d, n: 0, at: m.at };
        g.n += m.delta;
        imports.set(d, g);
        if (!lines.includes(g)) lines.push(g);
      } else lines.push(m);
      if (lines.length >= 8) break;
    }
    const rows = await Promise.all(lines.map(async (m) => {
      if (m.n != null) return `<div class="row static"><span class="t"><b>Import CSV</b><small>${esc(dateFr(m.d))}</small></span><span class="num">${m.n >= 0 ? '+' : ''}${m.n}</span></div>`;
      const sd = await getSetData(m.licence, m.extension).catch(() => null);
      const card = sd?.byId.get(m.carte);
      if (!card) return `<div class="row static"><span class="t"><b>${esc(m.carte)}</b><small>${esc(dateFr(m.at))}</small></span><span class="num">${m.delta > 0 ? '+' : ''}${m.delta}</span></div>`;
      const v = card.variants.find((x) => x.k === m.variante)?.label || m.variante;
      return cardRow(sd, card, `${esc(sd.name)} · ${esc(v)} · ${esc(m.langue.toUpperCase())} · ${esc(dateFr(m.at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}`,
        `<span class="num ${m.delta > 0 ? 'up' : 'down'}"><b>${m.delta > 0 ? '+' : ''}${m.delta}</b></span>`);
    }));
    node.querySelector('#journal').innerHTML = `<h2>Derniers mouvements</h2>${rows.join('')}`;
  })();

  return node;
}

function emptyHome() {
  return html(`<section class="hero">
    <p class="lbl">Valeur</p><p class="big num">0 €</p>
    <div class="card"><h2>Votre collection est vide</h2>
    <p class="small">Importez votre fichier CSV, ou ouvrez une extension du catalogue
    et ajoutez vos cartes une à une ou par numéros.</p>
    <p><a class="btn y block" href="#/import">Importer un CSV</a></p>
    <p><a class="btn ghost block" href="#/catalogue">Parcourir le catalogue</a></p></div>
  </section>`);
}
