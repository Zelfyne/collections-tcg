// Accueil : tableau de bord court. Valeur et courbe, indicateurs (entrées / sorties sur 7 jours,
// plus forte hausse et baisse de prix, complétion des extensions suivies), carrousels des cartes
// les plus chères par licence, derniers mouvements. La liste des extensions reste dans Collections.
import { scope, scopeName } from '../app.js';
import { LICENCES } from '../catalogue.js';
import { db, valueHistory, priceMove, priceOf, getSetData, setKey } from '../state.js';
import { esc, eur, pct, ring, html, curve, dateFr, plural, thumb, int } from '../ui.js';
import { withData, cardRow, bindCards } from './common.js';

const DAY = 86400000;

export async function viewAccueil() {
  const sets = await scope();
  if (!sets.length) return emptyHome();
  const data = await withData(sets);
  const name = await scopeName();
  const total = data.reduce((a, x) => a + x.st.value, 0);
  const allTopps = data.length && data.every((x) => x.sd.licence === 'topps') && !total;
  const sdByKey = new Map(data.map((x) => [setKey(x.sd.licence, x.sd.id), x.sd]));

  // cartes possédées (carte × version)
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

  // entrées / sorties des 7 derniers jours (saisies ; les imports CSV ne comptent pas)
  const since = Date.now() - 7 * DAY;
  const recent = db.mouvements.filter((m) => m.source !== 'import' && Date.parse(m.at) >= since && sdByKey.has(setKey(m.licence, m.extension)));
  const io = { in: 0, out: 0, vin: 0, vout: 0 };
  for (const m of recent) {
    const sd = sdByKey.get(setKey(m.licence, m.extension));
    const card = sd?.byId.get(m.carte);
    const v = card ? priceOf(sd, card, m.variante) * Math.abs(m.delta) : 0;
    if (m.delta > 0) { io.in += m.delta; io.vin += v; } else { io.out -= m.delta; io.vout += v; }
  }

  // complétion des extensions suivies
  const tracked = data.filter((x) => x.s.tracked);
  const comp = tracked.reduce((a, x) => ({ own: a.own + x.st.own, total: a.total + x.st.total }), { own: 0, total: 0 });
  const compPc = comp.total ? (comp.own / comp.total) * 100 : 0;

  const nDbl = data.reduce((a, x) => a + x.st.dbl, 0), vDbl = data.reduce((a, x) => a + x.st.dblv, 0);

  // carrousels : les cartes les plus chères, par licence
  const lics = Object.keys(LICENCES).filter((l) => owned.some((o) => o.sd.licence === l && o.p > 0));
  const carousel = (l) => {
    const list = owned.filter((o) => o.sd.licence === l && o.p > 0).sort((a, b) => b.p - a.p).slice(0, 12);
    return `<section class="car-wrap"><div class="car-head"><h2>Les plus chères${lics.length > 1 ? ` · ${esc(LICENCES[l])}` : ''}</h2></div>
      <div class="car">${list.map((o) => `<button class="car-it" data-card="${esc(`${o.sd.licence}/${o.sd.id}/${o.card.id}`)}">
        ${thumb(o.card)}<b class="num">${esc(eur(o.p))}</b><small>${esc(o.card.name)}${o.q > 1 ? ` ×${o.q}` : ''}</small></button>`).join('')}</div></section>`;
  };

  const node = html(`<section class="home">
    <div class="hero"><p class="lbl">Valeur · ${esc(name)}</p><p class="big num">${allTopps ? '—' : esc(eur(total))}</p>
      <p class="chg" id="chg"></p>
      <div class="fig" id="fig"><svg id="curve" role="img" aria-label="Évolution de la valeur"></svg></div>
      <p class="note" id="fignote"></p></div>

    <div class="kpis">
      <div class="kpi"><span class="k">Entrées · 7 j</span><b class="num up">+${int(io.in)}</b><small>${io.vin ? esc(eur(io.vin)) : plural(io.in, 'carte')}</small></div>
      <div class="kpi"><span class="k">Sorties · 7 j</span><b class="num ${io.out ? 'down' : ''}">−${int(io.out)}</b><small>${io.vout ? esc(eur(io.vout)) : plural(io.out, 'carte')}</small></div>
      <button class="kpi kc" id="k-up" disabled><span class="k">Hausse · 7 j</span><b class="num">…</b><small>&nbsp;</small></button>
      <button class="kpi kc" id="k-down" disabled><span class="k">Baisse · 7 j</span><b class="num">…</b><small>&nbsp;</small></button>
      <a class="kpi wide" href="#/completer">${ring(compPc, 46)}<span class="kt"><span class="k">Complétion des extensions suivies</span>
        ${tracked.length ? `<b class="num">${Math.floor(compPc)} %</b><small>${int(comp.own)} / ${int(comp.total)} · ${plural(tracked.length, 'extension suivie', 'extensions suivies')}</small>`
          : '<b>—</b><small>Aucune extension suivie : cochez « Suivie » dans une extension.</small>'}</span><span class="go">›</span></a>
      ${nDbl ? `<a class="kpi wide" href="#/doubles"><span class="kt"><span class="k">Doubles</span>
        <b class="num">${vDbl ? esc(eur(vDbl)) : plural(nDbl, 'exemplaire')}</b><small>${plural(nDbl, 'exemplaire')} en trop à vendre ou échanger</small></span><span class="go">›</span></a>` : ''}
    </div>

    ${lics.map(carousel).join('')}
    <div id="journal"></div>
  </section>`);
  bindCards(node);

  // courbe + variation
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
      node.querySelector('#fignote').textContent = 'La courbe se dessinera au fil des relevés de prix quotidiens.';
    }
  })();

  // plus forte hausse / baisse de prix (cartes possédées cotées au moins 1 €)
  (async () => {
    const cands = owned.filter((o) => o.p >= 1).sort((a, b) => b.p - a.p).slice(0, 400);
    const mv = (await Promise.all(cands.map(async (o) => ({ ...o, m: await priceMove(o.sd, o.card, o.vk, 7) }))))
      .filter((o) => o.m && isFinite(o.m.pct) && o.m.pct);
    const fill = (id, o, cls) => {
      const el = node.querySelector(id);
      if (!o) { el.querySelector('b').textContent = '—'; el.querySelector('small').textContent = 'Aucune variation'; return; }
      el.disabled = false;
      el.dataset.card = `${o.sd.licence}/${o.sd.id}/${o.card.id}`;
      el.classList.add('has');
      el.innerHTML = `<span class="k">${el.querySelector('.k').textContent}</span><span class="km">${thumb(o.card)}</span>
        <b class="num ${cls}">${esc(pct(o.m.pct))}</b><small>${esc(o.card.name)} · ${esc(eur(o.p))}</small>`;
    };
    const up = mv.filter((o) => o.m.pct > 0).sort((a, b) => b.m.pct - a.m.pct)[0];
    const down = mv.filter((o) => o.m.pct < 0).sort((a, b) => a.m.pct - b.m.pct)[0];
    fill('#k-up', up, 'up');
    fill('#k-down', down, 'down');
  })();

  // derniers mouvements de ma collection
  (async () => {
    const list = db.mouvements.filter((m) => sdByKey.has(setKey(m.licence, m.extension)));
    if (!list.length) return;
    const lines = [];
    const imports = new Map();
    for (const m of list) {
      if (m.source === 'import') {
        const d = m.at.slice(0, 10);
        const g = imports.get(d) || { d, n: 0 };
        g.n += m.delta;
        imports.set(d, g);
        if (!lines.includes(g)) lines.push(g);
      } else lines.push(m);
      if (lines.length >= 5) break;
    }
    const rows = await Promise.all(lines.map(async (m) => {
      if (m.n != null) return `<div class="row static"><span class="t"><b>Import CSV</b><small>${esc(dateFr(m.d))}</small></span><span class="num">${m.n >= 0 ? '+' : ''}${int(m.n)}</span></div>`;
      const sd = sdByKey.get(setKey(m.licence, m.extension)) || await getSetData(m.licence, m.extension).catch(() => null);
      const card = sd?.byId.get(m.carte);
      const sign = `<span class="num ${m.delta > 0 ? 'up' : 'down'}"><b>${m.delta > 0 ? '+' : ''}${m.delta}</b></span>`;
      if (!card) return `<div class="row static"><span class="t"><b>${esc(m.carte)}</b><small>${esc(dateFr(m.at))}</small></span>${sign}</div>`;
      const v = card.variants.find((x) => x.k === m.variante);
      return cardRow(sd, card, `${esc(sd.name)}${v && !v.main ? ` · ${esc(v.label)}` : ''} · ${esc(dateFr(m.at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))}`, sign);
    }));
    node.querySelector('#journal').innerHTML = `<h2>Dernières entrées et sorties</h2>${rows.join('')}`;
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
