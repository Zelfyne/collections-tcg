// Collections : tuiles par extension, classeur d'une extension (saisie rapide, ajout par numéros),
// et catalogue complet pour ouvrir une extension pas encore dans ma collection.
import { scope, scopeName, filter } from '../app.js';
import { loadIndex, LICENCES, searchCards, setCodes } from '../catalogue.js';
import { auth } from '../store.js';
import {
  getSetData, setStats, cardQty, ownedRows, priceOf, mainVariant, addQty, getQty, setQty, isTracked, modeOf, setSuivie, masterVariants,
  LANGS, LANG_LABEL, setKey, mySets, specials, db,
} from '../state.js';
import { esc, eur, html, thumb, toast, openSheet, plural, dateFr } from '../ui.js';
import { withData, bindCards, setHref, cardRow } from './common.js';
import { exportCards } from '../export.js';

// ---------------------------------------------------------------- liste des extensions
// Rangées par licence puis par bloc (série TCGdex : Méga-Évolution, Écarlate et Violet…), blocs repliables.
// La recherche filtre les extensions et cherche les cartes de ma collection par nom ou numéro.
const fold = (t) => String(t || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** Tous les mots de la recherche présents, dans n'importe quel ordre (« reign delta » trouve « Delta Reign »). */
const hasAll = (hay, q) => q.split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
let colQ = '';
const closedKey = 'ctcg-blocs-fermes';
const closedBlocs = () => { try { return new Set(JSON.parse(localStorage.getItem(closedKey) || '[]')); } catch (e) { return new Set(); } };

/** Prix d'une carte pour mes listes : la plus chère des versions que je possède (Hyperspace Foil, reverse…),
 *  sinon la version principale. */
function ownedPrice(sd, c) {
  let best = -1;
  for (const r of ownedRows(sd, c.id)) if (r.quantite > 0) best = Math.max(best, priceOf(sd, c, r.variante));
  return best >= 0 ? best : priceOf(sd, c, mainVariant(c).k);
}

/** Illustration à montrer : celle de la version donnée, sinon de ma version la plus chère quand les versions ont
 *  leur propre illustration (One Piece : parallèles, SP), sinon celle de la carte. */
function look(sd, c, k) {
  if (!c.variants.some((v) => v.img)) return c;
  if (!k) {
    let best = -1;
    for (const r of ownedRows(sd, c.id)) {
      const p = priceOf(sd, c, r.variante);
      if (r.quantite > 0 && p > best) { best = p; k = r.variante; }
    }
  }
  const img = c.variants.find((v) => v.k === k)?.img;
  return img ? { ...c, img } : c;
}

/** Cartes de tout le catalogue qui correspondent à la recherche (mes cartes déjà listées au-dessus : skipOwned). */
let hitSeq = 0;
async function drawCatalogueHits(box, query, { licence = 'all', skipOwned = false } = {}) {
  const my = ++hitSeq;
  if (fold(query.trim()).length < 3) { box.innerHTML = ''; return; }
  await new Promise((ok) => setTimeout(ok, 250)); // laisser finir la frappe
  if (my !== hitSeq) return;
  try {
    const { hits, total } = await searchCards(query, { licence, limit: 30 });
    const rows = (await Promise.all(hits.map(async (h) => {
      const sd = await getSetData(h.licence, h.set).catch(() => null);
      const c = sd?.byId.get(h.id);
      if (!c || (skipOwned && cardQty(sd, c.id) > 0)) return '';
      const p = ownedPrice(sd, c), qty = cardQty(sd, c.id);
      return cardRow(sd, c, `${esc(sd.name)} · n° ${esc(c.num)}${qty ? ` · ×${qty}` : ''}`, `<b class="num">${p ? esc(eur(p)) : ''}</b>`);
    }))).filter(Boolean);
    if (my !== hitSeq) return;
    box.innerHTML = rows.length ? `<p class="lbl" style="margin-top:14px">${skipOwned ? 'Dans le catalogue' : 'Cartes'} · ${total > hits.length ? `${hits.length} sur ${total}` : rows.length}</p>${rows.join('')}
      ${total > hits.length ? '<p class="note">Précisez la recherche (nom et numéro, par exemple « roucarnage 221 ») pour voir les autres.</p>' : ''}` : '';
  } catch (e) { console.warn('recherche catalogue', e); if (my === hitSeq) box.innerHTML = ''; }
}

function tileHtml({ s, sd, st }) {
  const best = sd.cards.filter((c) => cardQty(sd, c.id) > 0)
    .map((c) => ({ c, p: ownedPrice(sd, c) })).sort((a, b) => b.p - a.p).slice(0, 3);
  return `<a class="tile" href="${setHref(s)}" data-q="${esc(fold(`${s.name} ${s.nameEn || ''} ${sd.serie || s.serie} ${s.id} ${s.abbr} ${s.abbrFr}`))}"><b style="font-size:18px">${esc(s.name)}${s.abbr ? `<span class="code">${esc(s.abbr)}</span>` : ''}</b>${s.tracked ? (st.mode === 'master' ? '<span class="badge y">master set</span>' : '') : '<span class="badge">non suivie</span>'}
    <span class="cap" style="font-size:14px"><span>${st.own} / ${st.total} ${st.mode === 'master' ? 'versions' : 'cartes'} · ${Math.floor(st.pc)} %</span><b class="num">${st.value ? esc(eur(st.value)) : ''}</b></span>
    <span class="bar" style="display:block"><i style="width:${st.pc}%"></i></span>
    ${best.length ? `<span class="fan">${best.map((o) => `<span>${thumb(look(sd, o.c))}</span>`).join('')}</span>` : ''}</a>`;
}

export async function viewCollections() {
  const sets = await scope();
  const data = await withData(sets);
  const node = html('<section></section>');
  if (!data.length) {
    node.innerHTML = `<div class="card"><h2>Aucune extension</h2><p class="small">${auth.user
      ? 'Votre collection est vide pour ce filtre. Ouvrez une extension du catalogue pour y ajouter des cartes.'
      : 'Connectez-vous pour voir votre collection, ou parcourez le catalogue.'}</p>
      <a class="btn y block" href="#/catalogue">Parcourir le catalogue</a></div>`;
    return node;
  }
  // licence → bloc → extensions ; blocs du plus récent au plus ancien
  const byLic = new Map();
  for (const x of data) {
    if (!byLic.has(x.s.licence)) byLic.set(x.s.licence, new Map());
    const bloc = x.sd.serie || x.s.serie || 'Autres';
    const m = byLic.get(x.s.licence);
    if (!m.has(bloc)) m.set(bloc, []);
    m.get(bloc).push(x);
  }
  const closed = closedBlocs();
  const multiLic = byLic.size > 1;
  let body = '';
  for (const [lic, blocs] of byLic) {
    if (multiLic) body += `<h2 class="lic">${esc(LICENCES[lic] || lic)}</h2>`;
    const ordered = [...blocs].map(([name, list]) => ({ name, list, last: list.reduce((a, x) => ((x.sd.releaseDate || '') > a ? x.sd.releaseDate : a), '') }))
      .sort((a, b) => (a.name === 'Séries personnelles') - (b.name === 'Séries personnelles') || b.last.localeCompare(a.last));
    for (const b of ordered) {
      const k = `${lic}/${b.name}`;
      const value = b.list.reduce((a, x) => a + x.st.value, 0);
      b.list.sort((x, y) => (y.sd.releaseDate || '').localeCompare(x.sd.releaseDate || '') || x.s.name.localeCompare(y.s.name));
      body += `<details class="bloc" data-k="${esc(k)}" ${closed.has(k) ? '' : 'open'}>
        <summary><b>${esc(b.name)}</b><small>${plural(b.list.length, 'extension')}${value ? ` · ${esc(eur(value))}` : ''}</small></summary>
        ${b.list.map(tileHtml).join('')}</details>`;
    }
  }
  node.innerHTML = `<div class="tools"><input class="inp grow" id="cs" type="search" placeholder="Extension, carte, numéro…" value="${esc(colQ)}" aria-label="Rechercher dans ma collection"><button class="btn ghost" id="cx" type="button">Exporter</button></div>
    ${auth.user ? `<a class="btn ghost block" href="#/decks">Mes decks${db.decks.size ? ` (${db.decks.size})` : ''}</a>` : ''}
    <div id="cres"></div><div id="ccat"></div><div id="cblocs">${body}</div>
    <p class="note" style="text-align:center"><a href="#/catalogue">Parcourir tout le catalogue</a> pour ajouter une autre extension.</p>`;

  node.querySelector('#cx').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const { how, cards, copies } = await exportCards(data, filter.lic === 'all' && filter.ext === 'all' ? 'toutes' : await scopeName());
      if (how === 'telecharge') toast(`${plural(cards, 'carte')} (${plural(copies, 'exemplaire')}) : fichier dans les téléchargements`);
    } catch (err) { if (err?.name !== 'AbortError') toast(`Export impossible : ${err?.message || err}`); }
    b.disabled = false;
  });
  node.querySelectorAll('details.bloc').forEach((d) => d.addEventListener('toggle', () => {
    if (colQ.trim()) return; // ouverture forcée pendant une recherche : pas mémorisée
    const c = closedBlocs();
    if (d.open) c.delete(d.dataset.k); else c.add(d.dataset.k);
    localStorage.setItem(closedKey, JSON.stringify([...c]));
  }));

  const res = node.querySelector('#cres');
  const draw = () => {
    const q = fold(colQ.trim());
    const closedNow = closedBlocs();
    node.querySelectorAll('details.bloc').forEach((d) => {
      let any = false;
      d.querySelectorAll('.tile').forEach((t) => { const hit = !q || hasAll(t.dataset.q, q); t.hidden = !hit; any ||= hit; });
      d.hidden = !!q && !any;
      d.open = q ? any : !closedNow.has(d.dataset.k);
    });
    node.querySelectorAll('h2.lic').forEach((h) => {
      let n = h.nextElementSibling, any = false;
      while (n && n.matches('details')) { any ||= !n.hidden; n = n.nextElementSibling; }
      h.hidden = !any;
    });
    drawCatalogueHits(node.querySelector('#ccat'), colQ, { licence: filter.lic, skipOwned: true });
    if (q.length < 2) { res.innerHTML = ''; return; }
    // chaque mot : dans le nom, ou le numéro de la carte, ou le code de son extension (« obf 125 »)
    const words = q.split(/\s+/).filter(Boolean);
    const hits = [];
    for (const { s, sd } of data) {
      const codes = setCodes(s);
      for (const c of sd.cards) {
        const qty = cardQty(sd, c.id);
        if (!qty) continue;
        const name = fold(c.name), num = fold(c.num);
        if (words.every((w) => name.includes(w) || num === w || num.replace(/^0+/, '') === w.replace(/^0+/, '') || codes.includes(w))) hits.push({ sd, c, qty });
      }
    }
    hits.sort((a, b) => ownedPrice(b.sd, b.c) - ownedPrice(a.sd, a.c));
    res.innerHTML = hits.length ? `<p class="lbl">Cartes de ma collection · ${hits.length}</p>${hits.slice(0, 40).map(({ sd, c, qty }) => {
      const p = ownedPrice(sd, c);
      return cardRow(sd, c, `${esc(sd.name)} · n° ${esc(c.num)} · ×${qty}`, `<b class="num">${p ? esc(eur(p)) : ''}</b>`);
    }).join('')}${hits.length > 40 ? `<p class="note">… et ${hits.length - 40} autres : précisez la recherche.</p>` : ''}` : '';
  };
  node.querySelector('#cs').addEventListener('input', (e) => { colQ = e.target.value; draw(); });
  bindCards(res);
  bindCards(node.querySelector('#ccat'));
  draw();
  return node;
}

// ---------------------------------------------------------------- catalogue complet
let catQ = '';
const openLic = new Set(); // jeux dépliés
export async function viewCatalogue() {
  const idx = await loadIndex();
  const mine = new Set((await mySets()).map((s) => s.key));
  const node = html(`<section>
    <div class="tools"><input class="inp grow" id="cq" type="search" placeholder="Extension, carte, numéro…" value="${esc(catQ)}" aria-label="Rechercher une extension ou une carte"></div>
    <div id="ccards"></div><div id="cl"></div>
    <p class="note">Catalogue du ${esc(dateFr(idx.date))} · ${idx.sets.length} extensions · prix Cardmarket.</p></section>`);
  const draw = () => {
    const q = fold(catQ.trim());
    const list = idx.sets.filter((s) => !q || hasAll(fold(`${s.name} ${s.nameEn || ''} ${s.serie} ${s.id} ${s.abbr || ''} ${s.abbrFr || ''}`), q))
      .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));
    // jeu (repliable) > série, la plus récente d'abord (promos et divers à la fin) > extension
    const LAST = ['Deck', 'Decks', 'Promos', 'Coffrets et Secret Lair', 'Autres'];
    let out = '';
    for (const lic of Object.keys(LICENCES)) {
      const series = new Map();
      for (const s of list) if (s.licence === lic) { const k = s.serie || 'Autres'; if (!series.has(k)) series.set(k, []); series.get(k).push(s); }
      if (!series.size) continue;
      const groups = [...series].sort((x, y) => LAST.indexOf(x[0]) - LAST.indexOf(y[0]));
      const n = groups.reduce((t, [, l]) => t + l.length, 0);
      out += `<details class="bloc" data-lic="${lic}" ${q || openLic.has(lic) ? 'open' : ''}><summary><b>${esc(LICENCES[lic])}</b><small>${plural(n, 'extension')}</small></summary>`;
      for (const [serie, sets] of groups) {
        out += `<p class="lbl" style="margin-top:12px">${esc(serie)}</p>${sets.map((s) => `<a class="row" href="${setHref(s)}"><span class="t"><b>${esc(s.name)}${mine.has(`${s.licence}/${s.id}`) ? '<span class="badge y">dans ma collection</span>' : ''}</b>
        <small>${s.abbr ? `${esc(s.abbr)} · ` : ''}${s.abbr && s.abbr.toLowerCase() === s.id ? '' : `${esc(s.id)} · `}${s.nameEn ? `${esc(s.nameEn)} · ` : ''}${plural(s.cards, 'carte')}${s.releaseDate ? ` · ${esc(s.releaseDate.slice(0, 4))}` : ''}</small></span></a>`).join('')}`;
      }
      out += '</details>';
    }
    node.querySelector('#cl').innerHTML = out || (q.length < 3 ? '<p class="empty">Aucune extension</p>' : '');
    drawCatalogueHits(node.querySelector('#ccards'), catQ);
  };
  bindCards(node.querySelector('#ccards'));
  node.querySelector('#cl').addEventListener('toggle', (e) => { if (!catQ.trim()) openLic[e.target.open ? 'add' : 'delete'](e.target.dataset.lic); }, true);
  node.querySelector('#cq').addEventListener('input', (e) => { catQ = e.target.value; draw(); });
  draw();
  return node;
}

// ---------------------------------------------------------------- classeur d'une extension
const V = { filt: 'all', q: '', sort: 'num', quick: 'fiche', key: null }; // quick : fiche | add | sub
export const prefLang = (licence) => localStorage.getItem(`ctcg-lang-${licence}`) || LANGS[licence]?.[0] || 'fr';

export async function viewSet(licence, id) {
  const sd = await getSetData(licence, id);
  const k = setKey(licence, id);
  if (V.key !== k) Object.assign(V, { filt: 'all', q: '', key: k, ver: '' });
  // versions proposées dans la barre : les autres versions les plus fréquentes de l'extension (Reverse, Foil…)
  const verLabels = otherVersions(sd);
  if (V.ver && !verLabels.includes(V.ver)) V.ver = '';
  const variantFor = (c) => (V.ver ? c.variants.find((v) => v.label === V.ver) : mainVariant(c));
  const verQty = (c, vk) => ownedRows(sd, c.id).filter((r) => r.variante === vk).reduce((a, r) => a + r.quantite, 0);
  const st = setStats(sd);
  // « Spéciales » : cartes hors série / illustrations alternatives, ou versions Hyperspace, Parallèle, Art alternatif…
  const spec = specials(sd);
  const hasSpec = spec.length > 0 && !(spec.length === sd.cards.length && spec.every((t) => !t.v));
  const specOn = () => V.spec && hasSpec;
  const dblIds = new Set(st.surplus.map((d) => d.card.id));
  const tracked = isTracked(licence, id);
  const mode = modeOf(licence, id);
  const node = html(`<section>
    <div class="cap" id="sum" style="font-size:14px;margin-top:12px"><span></span><b class="num"></b></div>
    <div class="bar"><i id="sumbar"></i></div>
    ${auth.user || hasSpec ? `<div class="tools sws" style="padding-bottom:0">
      ${auth.user ? `<label class="sw"><input type="checkbox" id="trk" ${tracked ? 'checked' : ''}> Suivie</label>
      <label class="sw"><input type="checkbox" id="mode" ${mode === 'master' ? 'checked' : ''}> Master set</label>` : ''}
      ${hasSpec ? `<label class="sw"><input type="checkbox" id="spec" ${specOn() ? 'checked' : ''}> Spéciales</label>` : ''}</div>` : ''}
    <div class="tools"><div class="seg">${[['all', 'Toutes'], ['own', 'Possédées'], ['miss', 'Manquantes'], ['dbl', 'Doubles']]
      .map(([f, l]) => `<button data-filt="${f}" aria-pressed="${V.filt === f}">${l}</button>`).join('')}</div>
      <input class="inp grow" id="q" type="search" placeholder="Nom ou numéro" value="${esc(V.q)}" aria-label="Rechercher une carte">
      <select class="inp" id="sort" aria-label="Trier"><option value="num">N°</option><option value="prix" ${V.sort === 'prix' ? 'selected' : ''}>Prix</option></select></div>
    <div class="grid" id="grid"></div>
    ${auth.user ? `<div class="qbar" role="group" aria-label="Effet d'un appui sur une carte">
      ${verLabels.length ? `<select class="inp qver" id="qver" aria-label="Version saisie"><option value="">Version principale</option>
        ${verLabels.map((l) => `<option ${V.ver === l ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>` : ''}
      <div class="seg">${[['fiche', 'Fiche'], ['add', '+1'], ['sub', '−1']]
        .map(([m, l]) => `<button data-quick="${m}" aria-pressed="${V.quick === m}">${l}</button>`).join('')}</div>
      <button class="btn y" id="bulk" aria-label="Ajouter par numéros">+ N°</button></div>` : ''}
    <p class="note">${sd.licence === 'topps' ? 'Pas de visuel officiel ni de cote automatique pour Topps : prix à saisir dans la fiche de la carte.'
      : sd.perso ? 'Série personnelle : images et prix de la carte d\'origine.' : `Prix Cardmarket (tendance)${({ wow: ' · scans anglais de wowcards.info', op: ' · scans anglais de Limitless TCG', riftbound: ' · noms et images en anglais (galerie officielle)' })[sd.licence] || ''} · ${esc(sd.serie || '')}${sd.abbr ? ` · code ${esc(sd.abbr)}` : ''}${sd.releaseDate ? ` · sortie le ${esc(dateFr(sd.releaseDate))}` : ''}.`}
      ${tracked ? '' : ' Extension non suivie : hors calcul de complétion dans Compléter.'}</p>
  </section>`);

  const grid = node.querySelector('#grid');
  // bandeau du haut : avancement de l'extension, ou des seules spéciales quand la case est cochée
  const sum = (own, total, what, value) => {
    const pc = total ? (own / total) * 100 : 0;
    node.querySelector('#sum span').textContent = `${own} / ${total} ${what} · ${Math.floor(pc)} %`;
    node.querySelector('#sum b').textContent = value ? eur(value) : '';
    node.querySelector('#sumbar').style.width = `${pc}%`;
  };
  const drawGrid = () => {
    const q = fold(V.q.trim());
    const on = specOn();
    // une tuile par carte ; « Spéciales » : une tuile par carte spéciale et par version spéciale (t.v)
    const tiles = (on ? spec : sd.cards.map((card) => ({ card, v: null }))).map((t) => {
      const c = t.card;
      // avec une version choisie dans la barre, la grille montre cette version : possédée, manquante ou inexistante
      const v = t.v || variantFor(c);
      const byVer = !!t.v || !!V.ver;
      const n = byVer ? (v ? verQty(c, v.k) : 0) : cardQty(sd, c.id);
      // sans version choisie : prix de ma version la plus chère si je possède la carte, sinon de la version principale
      const p = byVer ? priceOf(sd, c, (v || mainVariant(c)).k) : ownedPrice(sd, c);
      return { c, v, tv: t.v, n, p };
    });
    if (on) {
      const own = tiles.filter((t) => t.n > 0);
      const val = own.reduce((a, t) => a + (t.tv ? t.n * t.p : ownedRows(sd, t.c.id).reduce((x, r) => x + r.quantite * priceOf(sd, t.c, r.variante), 0)), 0);
      sum(own.length, tiles.length, 'spéciales', val);
    } else sum(st.own, st.total, mode === 'master' ? 'versions' : 'cartes', st.value);
    let list = tiles.filter(({ c, tv, n }) => {
      if (V.filt === 'own' && !n) return false;
      // master set : « Manquantes » = au moins une version manquante
      if (V.filt === 'miss' && (!tv && mode === 'master' ? masterVariants(sd, c).every((x) => verQty(c, x.k) > 0) : n)) return false;
      if (V.filt === 'dbl' && (tv ? n < 2 : !dblIds.has(c.id))) return false;
      // numéros imprimés des versions (Hyperspace 353, Showcase 268…) compris
      const pns = (tv ? [tv] : c.variants).map((x) => x.pn).filter(Boolean);
      return !q || hasAll(fold(`${c.name} ${c.num} ${c.fam || ''} ${c.nameEn || ''} ${tv ? tv.label : ''}`), q) || c.num.replace(/^0+/, '') === q || pns.includes(q);
    });
    if (V.sort === 'prix') list = list.slice().sort((a, b) => b.p - a.p);
    grid.innerHTML = list.map(({ c, v, tv, n, p }) => {
      // master set : versions possédées / versions à avoir (pastille « 1/3 », verte quand tout y est)
      let mv = '';
      if (mode === 'master' && !V.ver && !tv) {
        const vs = masterVariants(sd, c);
        if (vs.length > 1) {
          const got = vs.filter((x) => verQty(c, x.k) > 0).length;
          mv = `<span class="mv ${got === vs.length ? 'ok' : ''}">${got}/${vs.length}</span>`;
        }
      }
      const num = tv?.pn || c.num;
      return `<button class="pk ${n ? '' : 'no'} ${v ? '' : 'nv'}" data-card="${esc(`${licence}/${id}/${c.id}`)}"${tv ? ` data-ver="${esc(tv.k)}"` : ''} aria-label="${esc(`${c.name} n° ${num}${tv ? ` ${tv.label}` : ''}`)}">${thumb(look(sd, c, tv ? tv.k : V.ver ? v?.k : null))}
        <span class="nb">${esc(num)}</span>${n > 1 ? `<span class="qty">×${n}</span>` : ''}${mv}
        <span class="cap"><span>${esc(num)}</span><b class="num">${p ? esc(eur(p)) : ''}</b></span>${tv ? `<small class="vt">${esc(tv.label)}</small>` : ''}</button>`;
    }).join('') || `<p class="empty">${on ? 'Aucune carte spéciale' : 'Aucune carte'}</p>`;
  };
  drawGrid();

  node.addEventListener('click', (e) => {
    const f = e.target.closest('[data-filt]');
    if (f) { V.filt = f.dataset.filt; node.querySelectorAll('[data-filt]').forEach((b) => b.setAttribute('aria-pressed', b === f)); drawGrid(); }
    const qb = e.target.closest('[data-quick]');
    if (qb) {
      V.quick = qb.dataset.quick;
      node.querySelectorAll('[data-quick]').forEach((b) => b.setAttribute('aria-pressed', b === qb));
      node.classList.toggle('qadd', V.quick === 'add');
      node.classList.toggle('qsub', V.quick === 'sub');
    }
  });
  node.querySelector('#q').addEventListener('input', (e) => { V.q = e.target.value; drawGrid(); });
  node.querySelector('#sort').addEventListener('change', (e) => { V.sort = e.target.value; drawGrid(); });
  node.querySelector('#spec')?.addEventListener('change', (e) => {
    V.spec = e.target.checked;
    e.target.blur();
    drawGrid();
  });
  node.classList.toggle('qadd', V.quick === 'add');
  node.classList.toggle('qsub', V.quick === 'sub');
  node.querySelector('#bulk')?.addEventListener('click', () => openBulk(sd, V.ver));
  node.querySelector('#qver')?.addEventListener('change', (e) => { V.ver = e.target.value; e.target.blur(); drawGrid(); });
  // (la vue se redessine via onData, qui attend que le focus quitte la case : on le retire tout de suite)
  node.querySelector('#trk')?.addEventListener('change', async (e) => {
    e.target.blur();
    try {
      await setSuivie(licence, id, { suivie: e.target.checked, nom: sd.name, source: sd.perso ? 'perso' : ({ pokemon: 'tcgdex', magic: 'scryfall', topps: 'topps', wow: 'cardmarket', swu: 'starwarsunlimited', op: 'onepiece', riftbound: 'playriftbound' })[licence] });
      toast(e.target.checked ? 'Extension suivie' : 'Extension retirée du suivi');
    } catch (err) { toast(`Échec : ${err.message}`); }
  });
  node.querySelector('#mode')?.addEventListener('change', async (e) => {
    e.target.blur();
    const master = e.target.checked;
    try {
      await setSuivie(licence, id, { mode: master ? 'master' : 'base', suivie: tracked });
      toast(master ? 'Master set : chaque version compte' : 'Une version par carte suffit');
    } catch (err) { toast(`Échec : ${err.message}`); }
  });

  // Saisie rapide : +1 sur la version principale dans la langue préférée ;
  // −1 sur cette même version si je l'ai, sinon sur un autre exemplaire de la carte.
  bindCards(node, {
    intercept: (t) => {
      if (V.quick === 'fiche' || !t.classList.contains('pk') || !auth.user) return false;
      const cid = t.dataset.card.split('/').slice(2).join('/');
      const card = sd.byId.get(cid);
      // tuile d'une version (« Spéciales ») : cette version ; sinon la version choisie dans la barre
      const fixed = t.dataset.ver ? card.variants.find((x) => x.k === t.dataset.ver) : null;
      const chosen = fixed || variantFor(card);
      const byVer = !!fixed || !!V.ver;
      if (!chosen) { toast(`Pas de version « ${V.ver} » pour ${card.name} n° ${card.num}`); return true; }
      let vk = chosen.k, lang = prefLang(licence);
      const flash = () => { t.classList.remove('flash'); void t.offsetWidth; t.classList.add('flash'); };
      const tag = byVer ? ` (${chosen.label})` : '';
      if (V.quick === 'add') {
        addQty(licence, id, cid, vk, lang, 1);
        flash();
        toast(`+1 ${card.name} n° ${card.num}${tag}`, () => addQty(licence, id, cid, vk, lang, -1));
        return true;
      }
      if (!(getQty(licence, id, cid, vk, lang) > 0)) {
        // version choisie : seulement cette version (autre langue) ; sinon n'importe quel exemplaire de la carte
        const rows = ownedRows(sd, cid).filter((r) => r.quantite > 0 && (!byVer || r.variante === vk))
          .sort((a, b) => (b.variante === vk) - (a.variante === vk) || (b.langue === lang) - (a.langue === lang));
        if (!rows.length) { toast(`Aucun exemplaire de ${card.name} n° ${card.num}${tag}`); return true; }
        ({ variante: vk, langue: lang } = rows[0]);
      }
      addQty(licence, id, cid, vk, lang, -1);
      flash();
      const v = card.variants.find((x) => x.k === vk);
      const detail = [v && !v.main ? v.label : '', lang !== prefLang(licence) ? (LANG_LABEL[lang] || lang) : ''].filter(Boolean).join(' · ');
      toast(`−1 ${card.name} n° ${card.num}${detail ? ` (${detail})` : ''}`, () => addQty(licence, id, cid, vk, lang, 1));
      return true;
    },
  });
  return { node, title: sd.name };
}

// ---------------------------------------------------------------- ajout par numéros
function otherVersions(sd) {
  const counts = new Map();
  for (const c of sd.cards) for (const v of c.variants) if (!v.main) counts.set(v.label, (counts.get(v.label) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([l]) => l);
}

function openBulk(sd, ver = '') {
  const others = otherVersions(sd);
  const langs = LANGS[sd.licence] || ['fr'];
  const node = html(`<div><h3 style="font-size:22px;margin:0 0 6px">Ajouter par numéros</h3>
    <p class="lbl">${esc(sd.name)} · séparer par des virgules ou des espaces, plages avec un tiret${sd.licence === 'topps' ? ', codes imprimés acceptés (LE3)' : ''}.</p>
    <textarea class="inp" id="nums" rows="3" style="width:100%;margin:12px 0" placeholder="${sd.licence === 'topps' ? '12, 45-48, LE3' : '12, 45-48, 101'}"></textarea>
    <div class="tools" style="padding:0"><select class="inp" id="bv" aria-label="Version"><option value="">Version principale</option>${others.map((l) => `<option ${l === ver ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
    ${langs.length > 1 ? `<select class="inp" id="bl" aria-label="Langue">${langs.map((l) => `<option value="${l}" ${l === prefLang(sd.licence) ? 'selected' : ''}>${LANG_LABEL[l] || l}</option>`).join('')}</select>` : ''}
    <button class="btn y grow" id="doBulk">Ajouter</button></div>
    <p class="note" id="bres"></p><button class="btn ghost block" data-close style="margin-top:14px">Fermer</button></div>`);
  node.querySelector('#doBulk').addEventListener('click', () => {
    const label = node.querySelector('#bv').value;
    const lang = node.querySelector('#bl')?.value || langs[0];
    const want = [];
    for (const tok of node.querySelector('#nums').value.split(/[\s,;]+/).filter(Boolean)) {
      // « 45-48 » est une plage ; en One Piece, « OP06-119 » ou « EB04-1 » est un numéro de carte
      const m = !(sd.licence === 'op' && /[a-z]/i.test(tok)) && tok.match(/^([A-Za-z]*)(\d+)-\1?(\d+)$/);
      if (m && +m[2] <= +m[3]) { for (let n = +m[2]; n <= +m[3] && n - m[2] < 500; n++) want.push(m[1] + n); } else want.push(tok);
    }
    const done = [], bad = [], noVar = [];
    for (const w of want) {
      const card = findByNum(sd, w);
      if (!card) { bad.push(w); continue; }
      // numéro d'une version (Hyperspace 353) : cette version, sauf si une autre est choisie dans le menu
      const pnv = card.variants.filter((x) => x.pn && +x.pn === +w);
      const byPn = pnv.find((x) => !x.cmf) || pnv[0];
      const v = label ? card.variants.find((x) => x.label === label) : byPn || mainVariant(card);
      if (!v) { noVar.push(w); continue; }
      done.push([card.id, v.k, getQty(sd.licence, sd.id, card.id, v.k, lang)]);
      addQty(sd.licence, sd.id, card.id, v.k, lang, 1);
    }
    node.querySelector('#bres').textContent = `${plural(done.length, 'carte ajoutée', 'cartes ajoutées')}`
      + (bad.length ? ` · introuvable : ${bad.join(', ')}` : '') + (noVar.length ? ` · sans cette version : ${noVar.join(', ')}` : '');
    if (done.length) {
      node.querySelector('#nums').value = [...bad, ...noVar].join(', ');
      toast(`${plural(done.length, 'carte ajoutée', 'cartes ajoutées')}`, () => {
        for (const [cid, vk, before] of done.reverse()) setQty(sd.licence, sd.id, cid, vk, lang, before);
      });
    }
  });
  openSheet(node);
  setTimeout(() => node.querySelector('#nums').focus(), 300);
}

function findByNum(sd, w) {
  const lw = w.toLowerCase();
  return sd.cards.find((c) => c.num.toLowerCase() === lw)
    || (/^\d+$/.test(w) ? sd.cards.find((c) => /^\d+$/.test(c.num) && +c.num === +w) : null)
    || sd.cards.find((c) => c.id.toLowerCase() === lw)
    || (/^\d+$/.test(w) ? sd.cards.find((c) => c.variants.some((v) => v.pn && +v.pn === +w)) : null)
    || codeNum(sd, w);
}

/** One Piece : « 1 » ou « eb04-1 » pour OP09-001 / EB04-001 (sans les zéros ; sans préfixe, celui de l'extension). */
function codeNum(sd, w) {
  const m = w.match(/^(?:([a-z]+\d+)-?)?0*(\d+)$/i);
  if (!m) return null;
  const pre = (m[1] || sd.id).toLowerCase();
  return sd.cards.find((c) => { const k = c.num.toLowerCase().match(/^([a-z]+\d+)-0*(\d+)$/); return k && k[1] === pre && +k[2] === +m[2]; }) || null;
}

