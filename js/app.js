// Collections TCG — point d'entrée : navigation, filtre global licence / extension, synchronisation.
import { loadIndex, LICENCES } from './catalogue.js';
import { auth } from './store.js';
import { db, loadAll, mySets, onData, pendingCount, invalidateSetData, clearLocal, flush } from './state.js';
import { $, esc, toast, closeSheet, sheetOpen } from './ui.js';
import { viewCompte } from './views/compte.js';
import { viewAccueil } from './views/accueil.js';
import { viewCollections, viewSet, viewCatalogue } from './views/collections.js';
import { viewCompleter } from './views/completer.js';
import { viewStats } from './views/stats.js';
import { viewDoubles } from './views/doubles.js';
import { viewDecks } from './views/decks.js';
import { viewImport } from './views/import.js';
import { viewCamera } from './views/camera.js';

// ---------------------------------------------------------------- filtre global
export const filter = { lic: 'all', ext: 'all' }; // ext = "licence/id"
try { Object.assign(filter, JSON.parse(localStorage.getItem('ctcg-filtre') || '{}')); } catch (e) { /* défaut */ }
function saveFilter() { localStorage.setItem('ctcg-filtre', JSON.stringify(filter)); }

/** Extensions de ma collection retenues par le filtre. */
export async function scope() {
  return (await mySets()).filter((s) => (filter.lic === 'all' || s.licence === filter.lic) && (filter.ext === 'all' || s.key === filter.ext));
}
export async function scopeName() {
  if (filter.ext !== 'all') return (await mySets()).find((s) => s.key === filter.ext)?.name || filter.ext;
  if (filter.lic !== 'all') return LICENCES[filter.lic] || filter.lic;
  return 'toutes mes collections';
}
export function setFilter(lic, ext) {
  filter.lic = lic;
  filter.ext = ext;
  saveFilter();
}

async function drawFilter(hide) {
  const sets = await mySets();
  if (filter.ext !== 'all' && !sets.some((s) => s.key === filter.ext)) filter.ext = 'all';
  const lics = Object.keys(LICENCES).filter((l) => sets.some((s) => s.licence === l));
  if (filter.lic !== 'all' && !lics.includes(filter.lic)) filter.lic = 'all';
  $('#flt').hidden = hide || !sets.length;
  $('#flic').innerHTML = `<option value="all">Toutes licences</option>${lics.map((l) => `<option value="${l}" ${filter.lic === l ? 'selected' : ''}>${esc(LICENCES[l])}</option>`).join('')}`;
  const shown = lics.filter((l) => filter.lic === 'all' || l === filter.lic);
  $('#fext').innerHTML = `<option value="all">Toutes extensions</option>${shown.map((l) => (filter.lic === 'all' ? `<optgroup label="${esc(LICENCES[l])}">` : '')
    + sets.filter((s) => s.licence === l).map((s) => `<option value="${esc(s.key)}" ${filter.ext === s.key ? 'selected' : ''}>${esc(s.name)}${s.tracked ? '' : ' ·'}</option>`).join('')
    + (filter.lic === 'all' ? '</optgroup>' : '')).join('')}`;
  $('#flic').classList.toggle('on', filter.lic !== 'all');
  $('#fext').classList.toggle('on', filter.ext !== 'all');
}
$('#flic').addEventListener('change', (e) => { setFilter(e.target.value, 'all'); render(true); });
$('#fext').addEventListener('change', (e) => {
  const v = e.target.value;
  setFilter(v === 'all' ? filter.lic : (filter.lic === 'all' ? 'all' : v.split('/')[0]), v);
  render(true);
});

// ---------------------------------------------------------------- routeur
const TITLES = { accueil: 'Mes collections', collections: 'Collections', completer: 'Compléter', stats: 'Statistiques', compte: 'Compte', catalogue: 'Catalogue', import: 'Importer', doubles: 'Doubles', decks: 'Decks', camera: 'Scanner' };

function parseHash() {
  const [name, ...args] = (location.hash.replace(/^#\/?/, '') || 'accueil').split('/').map(decodeURIComponent);
  return { name: TITLES[name] ? name : 'accueil', args };
}

let seq = 0;
const scrollMemo = new Map();
export async function render(toTop = false) {
  const { name, args } = parseHash();
  const inSet = name === 'collections' && args.length >= 2;
  const tab = name === 'catalogue' || name === 'decks' ? 'collections' : name === 'import' ? 'compte' : name === 'doubles' ? 'stats' : name;
  document.querySelectorAll('.tab').forEach((a) => a.setAttribute('aria-current', a.dataset.tab === tab ? 'page' : 'false'));
  $('#back').hidden = !(inSet || ['catalogue', 'compte', 'import', 'doubles', 'decks', 'camera'].includes(name));
  const my = ++seq;
  const y = window.scrollY;
  try {
    await drawFilter(inSet || ['compte', 'catalogue', 'import', 'decks', 'camera'].includes(name));
    let title = TITLES[name];
    let node;
    if (!auth.user && !['compte', 'catalogue', 'collections', 'import', 'camera'].includes(name)) node = await welcome();
    else if (inSet) {
      const r = await viewSet(args[0], args[1]);
      title = r.title;
      node = r.node;
    } else {
      node = await ({ accueil: viewAccueil, collections: viewCollections, completer: viewCompleter, stats: viewStats,
        compte: viewCompte, catalogue: viewCatalogue, import: viewImport, doubles: viewDoubles, decks: viewDecks, camera: viewCamera })[name](...args);
    }
    if (my !== seq) return;
    $('#title').textContent = title;
    $('#view').replaceChildren(...(Array.isArray(node) ? node : [node]));
    window.scrollTo(0, toTop ? 0 : y);
  } catch (e) {
    console.error(e);
    if (my === seq) $('#view').innerHTML = `<div class="card"><b>Erreur</b><p class="note">${esc(e.message || e)}</p></div>`;
  }
}

let lastHash = location.hash;
window.addEventListener('hashchange', () => {
  scrollMemo.set(lastHash, window.scrollY);
  lastHash = location.hash;
  if (sheetOpen()) closeSheet();
  render(true).then(() => { if (scrollMemo.has(location.hash)) window.scrollTo(0, scrollMemo.get(location.hash)); });
});
let navCount = 0;
window.addEventListener('hashchange', () => { navCount++; });
$('#back').addEventListener('click', () => {
  if (navCount > 0) history.back();
  else location.hash = '#/collections';
});

async function welcome() {
  const idx = await loadIndex();
  const t = document.createElement('section');
  t.innerHTML = `<div class="hero"><p class="lbl">Bienvenue</p><p class="big">Mes cartes</p>
    <p>Connectez-vous pour retrouver votre collection sur tous vos appareils.</p>
    <p><a class="btn y block" href="#/compte">Se connecter</a></p>
    <p class="note">Catalogue à jour du ${esc(new Date(`${idx.date}T12:00`).toLocaleDateString('fr-FR'))} :
    ${idx.sets.length} extensions. <a href="#/catalogue">Parcourir</a></p></div>`;
  return t;
}

// ---------------------------------------------------------------- compte + synchro
$('#btn-scan').addEventListener('click', () => { location.hash = '#/camera'; });
$('#btn-account').addEventListener('click', () => { location.hash = '#/compte'; });
function updateHeader() {
  const b = $('#btn-account');
  b.classList.toggle('signed-in', !!auth.user);
  b.title = auth.user ? `Compte (${auth.user.email})` : 'Se connecter';
  const n = pendingCount();
  const sync = $('#sync');
  if (!navigator.onLine) { sync.hidden = false; sync.textContent = n ? `hors ligne · ${n} en attente` : 'hors ligne'; sync.className = 'sync off'; }
  else if (db.error && auth.user) { sync.hidden = false; sync.textContent = 'erreur de synchro'; sync.className = 'sync off'; sync.title = db.error.message || ''; }
  else if (n) { sync.hidden = false; sync.textContent = `${n} à envoyer…`; sync.className = 'sync'; }
  else sync.hidden = true;
}
window.addEventListener('online', updateHeader);
window.addEventListener('offline', updateHeader);

let dataTimer = null;
onData(() => {
  updateHeader();
  // pas de re-rendu pendant une saisie dans la fiche : la vue se met à jour à la fermeture
  clearTimeout(dataTimer);
  dataTimer = setTimeout(() => {
    // l'écran d'import garde son aperçu / son résultat
    if (!sheetOpen() && parseHash().name !== 'import' && !document.activeElement?.matches('input,textarea,select')) render();
  }, 50);
});

auth.onChange(async () => {
  clearLocal();
  invalidateSetData();
  updateHeader();
  await loadAll();
  render(true);
});

// ---------------------------------------------------------------- service worker
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      // l'appli installée n'est pas rechargée quand on y revient : on vérifie nous-mêmes (au plus toutes les 10 min)
      let last = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && Date.now() - last > 600000) { last = Date.now(); reg.update().catch(() => {}); }
      });
    })
    .catch((e) => console.warn('SW', e));
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (had) toast('Nouvelle version installée', () => location.reload(), 10000);
  });
  const undoBtn = $('#undo');
  new MutationObserver(() => { undoBtn.textContent = $('#tmsg').textContent.startsWith('Nouvelle version') ? 'Recharger' : 'Annuler'; })
    .observe($('#tmsg'), { childList: true, characterData: true, subtree: true });
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && auth.user) flush().catch(() => {});
});

// ---------------------------------------------------------------- démarrage
(async () => {
  try { await auth.init(); } catch (e) { console.warn('Supabase indisponible', e); }
  updateHeader();
  if (auth.user) loadAll().then(() => render());
  render(true);
})();
