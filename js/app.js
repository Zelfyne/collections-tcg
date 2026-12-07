// Collections TCG — point d'entrée : navigation, filtre global, écrans.
import { loadIndex, loadSet, loadPrices, refPrice, imageUrl, setsFor, LICENCES } from './catalogue.js';
import { esc, eur, eur0, int, dateFr, toast } from './ui.js';
import { auth } from './store.js';
import { viewCompte } from './views/compte.js';

const view = document.getElementById('view');
const fLicence = document.getElementById('f-licence');
const fSet = document.getElementById('f-set');

// ---------------------------------------------------------------- filtre global
export const filter = {
  licence: localStorage.getItem('f-licence') || '',
  set: localStorage.getItem('f-set') || '', // "licence/id"
};

async function fillSetSelect() {
  const idx = await loadIndex();
  const sets = setsFor(idx, filter.licence).slice().reverse(); // plus récentes d'abord
  const groups = new Map();
  for (const s of sets) {
    const g = `${LICENCES[s.licence] || s.licence} — ${s.serie || 'Autres'}`;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(s);
  }
  fSet.innerHTML = '<option value="">Toutes extensions</option>' + [...groups].map(([g, list]) =>
    `<optgroup label="${esc(g)}">${list.map((s) =>
      `<option value="${esc(`${s.licence}/${s.id}`)}">${esc(s.name)}</option>`).join('')}</optgroup>`).join('');
  if (filter.set && !idx.byKey.has(filter.set)) filter.set = '';
  fSet.value = filter.set;
}

fLicence.value = filter.licence;
fLicence.addEventListener('change', async () => {
  filter.licence = fLicence.value;
  filter.set = '';
  localStorage.setItem('f-licence', filter.licence);
  localStorage.setItem('f-set', '');
  await fillSetSelect();
  render();
});
fSet.addEventListener('change', () => {
  filter.set = fSet.value;
  localStorage.setItem('f-set', filter.set);
  render();
});

// ---------------------------------------------------------------- routeur
const routes = {
  accueil: viewHome,
  collections: viewCollections,
  completer: viewTodo('Compléter', 'Coût pour finir, cartes à viser, budget d\'achat et export Excel.'),
  compte: viewCompte,
  stats: viewTodo('Stats', 'Répartition par rareté, par extension, évolution de la valeur.'),
};

function parseHash() {
  const [name, ...rest] = (location.hash.replace(/^#\/?/, '') || 'accueil').split('/');
  return { name: routes[name] ? name : 'accueil', args: rest.map(decodeURIComponent) };
}

let renderSeq = 0;
async function render() {
  const { name, args } = parseHash();
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === name));
  const seq = ++renderSeq;
  try {
    const node = await routes[name](...args);
    if (seq !== renderSeq) return; // une navigation plus récente a eu lieu
    view.replaceChildren(...(Array.isArray(node) ? node : [node]));
  } catch (e) {
    console.error(e);
    if (seq === renderSeq) view.innerHTML = `<div class="card"><b>Erreur</b><p class="muted small">${esc(e.message)}</p></div>`;
  }
}
window.addEventListener('hashchange', render);

function el(str) {
  const t = document.createElement('template');
  t.innerHTML = str.trim();
  return t.content.firstElementChild;
}

// ---------------------------------------------------------------- écrans (étape 1 : catalogue seul)
async function viewHome() {
  const idx = await loadIndex();
  const sets = setsFor(idx, filter.licence);
  const byLic = {};
  for (const s of sets) {
    byLic[s.licence] ??= { sets: 0, cards: 0, priced: 0 };
    byLic[s.licence].sets++;
    byLic[s.licence].cards += s.cards;
    byLic[s.licence].priced += s.priced;
  }
  return el(`<section>
    <div class="card">
      <div class="card-head"><h2>Catalogue</h2><span class="pill ok">à jour du ${esc(dateFr(idx.date))}</span></div>
      <table class="list">
        <thead><tr><th>Licence</th><th class="num">Extensions</th><th class="num">Cartes</th><th class="num">Avec prix</th></tr></thead>
        <tbody>${Object.entries(byLic).map(([l, v]) => `<tr><td>${esc(LICENCES[l] || l)}</td>
          <td class="num">${int(v.sets)}</td><td class="num">${int(v.cards)}</td><td class="num">${int(v.priced)}</td></tr>`).join('')}</tbody>
      </table>
      <p class="muted small">Prix Cardmarket du ${esc(dateFr((idx.priceGuides?.pokemon || '').slice(0, 10)))}.
      ${auth.user ? 'Valeur, courbe et derniers mouvements : étape 3.' : 'Votre collection apparaîtra ici après la <a href="#/compte">connexion</a>.'}</p>
    </div>
  </section>`);
}

async function viewCollections(licence, id) {
  if (!licence && filter.set) [licence, id] = filter.set.split('/');
  const idx = await loadIndex();
  if (!licence || !id) {
    const sets = setsFor(idx, filter.licence).slice().reverse();
    const node = el(`<section class="card set-list"><div class="card-head"><h2>Extensions</h2>
      <span class="muted small">${int(sets.length)}</span></div></section>`);
    for (const s of sets) {
      const sym = s.symbol ? (s.symbol.includes('tcgdex') ? `${s.symbol}.webp` : s.symbol) : '';
      const item = el(`<a class="set-item" href="#/collections/${encodeURIComponent(s.licence)}/${encodeURIComponent(s.id)}" style="color:inherit;text-decoration:none">
        ${sym ? `<img class="sym" loading="lazy" src="${esc(sym)}" alt="">` : '<span class="sym"></span>'}
        <div class="grow"><div class="name">${esc(s.name)}</div>
        <div class="muted small">${esc(LICENCES[s.licence])} · ${esc(s.serie)} · ${int(s.cards)} cartes</div></div>
        <span class="muted tiny nowrap">${esc((s.releaseDate || '').slice(0, 4))}</span></a>`);
      item.querySelector('img')?.addEventListener('error', (e) => { e.target.style.visibility = 'hidden'; });
      node.append(item);
    }
    return node;
  }
  const [set, prices] = await Promise.all([loadSet(licence, id), loadPrices(licence, id)]);
  const node = el(`<section>
    <div class="card"><div class="card-head"><h2>${esc(set.name)}</h2><a href="#/collections" class="small">Toutes</a></div>
    <div class="muted small">${esc(set.serie)} · ${int(set.cards.length)} cartes · sortie le ${esc(dateFr(set.releaseDate))}</div></div>
    <div class="grid"></div></section>`);
  const grid = node.querySelector('.grid');
  for (const c of set.cards) {
    const main = c.variants.find((v) => v.main) || c.variants[0];
    const price = main ? refPrice(prices, c.id, main.k) : 0;
    const tile = el(`<div class="tile" title="${esc(`${c.num} · ${c.name} · ${eur(price)}`)}">
      <div class="ph"><b>${esc(c.num)}</b><span>${esc(c.name)}</span></div>
      ${c.img ? `<img loading="lazy" decoding="async" src="${esc(imageUrl(c))}" alt="${esc(c.name)}">` : ''}
      <span class="num">${esc(c.num)}</span></div>`);
    tile.querySelector('img')?.addEventListener('error', (e) => e.target.remove());
    grid.append(tile);
  }
  return node;
}

function viewTodo(title, text) {
  return async () => el(`<section class="card"><h2>${esc(title)}</h2>
    <p class="muted">${esc(text)}</p><p class="muted small">Écran en construction (étape 3).</p></section>`);
}

// ---------------------------------------------------------------- hors ligne + service worker
function updateNet() { document.getElementById('net-status').hidden = navigator.onLine; }
window.addEventListener('online', updateNet);
window.addEventListener('offline', updateNet);
updateNet();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW', e));
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) toast('Application mise à jour — rechargez pour en profiter', 5000);
  });
}

document.getElementById('btn-account').addEventListener('click', () => { location.hash = '#/compte'; });
function updateAccountBtn() {
  const b = document.getElementById('btn-account');
  b.classList.toggle('signed-in', !!auth.user);
  b.title = auth.user ? `Compte (${auth.user.email})` : 'Se connecter';
}
auth.onChange(() => { updateAccountBtn(); render(); });

// ---------------------------------------------------------------- démarrage
(async () => {
  try {
    await auth.init();
  } catch (e) {
    console.warn('Supabase indisponible', e);
  }
  updateAccountBtn();
  try {
    await fillSetSelect();
  } catch (e) {
    console.error(e);
  }
  render();
})();

export { eur0 };
