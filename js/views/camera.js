// Scanner : l'appareil photo filme une carte ou une page de classeur, le prix s'affiche sur chaque carte.
// Reconnaissance sur l'appareil (js/scan.js, dans un worker) ; aucune image n'est envoyée.
import { loadIndex, LICENCES } from '../catalogue.js';
import { auth } from '../store.js';
import { db, getSetData, mainVariant, priceOf, cardQty, setKey, addMany, LANGS, LANG_LABEL } from '../state.js';
import { esc, eur, html, plural, toast } from '../ui.js';
import { cardRow, bindCards } from './common.js';
import { prefLang } from './collections.js';

const DATA = new URL('../../data/', import.meta.url);
const RATIO = 88 / 63;
const FW = 480, FH = 640; // image analysée (même format que le cadre affiché : 3/4)
const GRIDS = { 1: [1, 1, '1 carte'], 4: [2, 2, 'Page de 4'], 9: [3, 3, 'Page de 9'], 12: [4, 3, 'Page de 12'] };

const S = {
  root: null, lic: null, grid: 9, on: false, stream: null, worker: null, ready: false, busy: false, frame: 0,
  hits: [], seen: new Map(), info: new Map(), dbs: new Map(), gen: 0,
};
try { Object.assign(S, JSON.parse(localStorage.getItem('ctcg-scan') || '{}')); } catch (e) { /* défaut */ }
if (!GRIDS[S.grid]) S.grid = 9;
const save = () => localStorage.setItem('ctcg-scan', JSON.stringify({ lic: S.lic, grid: S.grid }));
const q = (s) => S.root.querySelector(s);

/** Cases attendues dans l'image analysée. */
function cells() {
  const [nc, nr] = GRIDS[S.grid], gx = 1.09, gy = 1.06 * RATIO, m = S.grid === 1 ? 0.8 : 0.95;
  const w = Math.min((m * FW) / (1 + (nc - 1) * gx), (m * FH) / (RATIO + (nr - 1) * gy)), out = [];
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) out.push({ cx: FW / 2 + (c - (nc - 1) / 2) * gx * w, cy: FH / 2 + (r - (nr - 1) / 2) * gy * w, w });
  return out;
}

// ---------------------------------------------------------------- écran
/** Le même écran est réutilisé d'un rendu à l'autre, pour ne pas couper la caméra (fiche ouverte, synchro…). */
export async function viewCamera() {
  const idx = await loadIndex();
  const lics = Object.keys(LICENCES).filter((l) => idx.scan?.[l]?.n);
  if (!lics.length) return html('<p class="empty">Le scanner sera disponible après la prochaine mise à jour du catalogue.</p>');
  if (!lics.includes(S.lic)) S.lic = lics[0];
  if (S.root) { drawSeen(); autostart(); return S.root; }
  S.root = html(`<section class="scan">
    <div class="chips" role="group" aria-label="Jeu">${lics.map((l) => `<button class="chip" data-lic="${l}">${esc(LICENCES[l])}</button>`).join('')}</div>
    <div class="seg" role="group" aria-label="Nombre de cartes à l'image">${Object.entries(GRIDS).map(([k, g]) => `<button data-grid="${k}">${g[2]}</button>`).join('')}</div>
    <div class="stage" id="stage"><video playsinline muted autoplay></video><svg viewBox="0 0 ${FW} ${FH}" aria-hidden="true"></svg><div class="pills"></div>
      <div class="stmsg"><p id="smsg"></p><button class="btn y" id="sgo">Démarrer la caméra</button></div>
      <button class="btn light" id="light" aria-pressed="false" hidden>Lampe</button></div>
    <p class="note" id="stip" role="status"></p>
    <div class="scsum"><div><p class="lbl" id="sn"></p><p class="big" id="stot"></p></div><button class="btn ghost" id="sclr">Effacer</button></div>
    <div class="scall" id="sall"></div>
    <div id="slist"></div>
    <p class="note">La caméra ne distingue pas une carte brillante d'une carte normale : choisissez la version sous chaque carte avant de l'ajouter. Prix Cardmarket. Les images restent sur votre appareil.</p>
  </section>`);
  bindCards(S.root);
  S.root.addEventListener('change', onChoice);
  S.root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.lic && b.dataset.lic !== S.lic) { S.lic = b.dataset.lic; save(); drawControls(); clearHits(); if (S.on) loadDb(); }
    else if (b.dataset.grid && +b.dataset.grid !== S.grid) { S.grid = +b.dataset.grid; save(); drawControls(); clearHits(); }
    else if (b.id === 'sgo') start();
    else if (b.id === 'sclr') { S.seen.clear(); S.info.forEach((o) => { o.hide = 0; }); drawSeen(); drawHits(); }
    else if (b.id === 'saddall') addAll();
    else if (b.dataset.glang) { localStorage.setItem(`ctcg-lang-${S.lic}`, b.dataset.glang); S.seen.forEach((o) => { if (o.lic === S.lic) o.sel.lang = null; }); drawSeen(); }
    else if (b.dataset.a) onChoice(e);
    else if (b.id === 'light') toggleLight(b);
  });
  // retirer puis remettre la vidéo dans la page la met en pause
  q('video').addEventListener('pause', () => { if (S.on) setTimeout(() => S.on && q('video').play().catch(() => {}), 0); });
  drawControls();
  drawSeen();
  message('Placez vos cartes dans le cadre : le prix s’affiche dessus.', true);
  autostart();
  return S.root;
}

/** À l'arrivée sur l'écran, si l'autorisation est déjà donnée, la caméra démarre toute seule. */
let entered = false;
function autostart() {
  if (entered) return;
  entered = true;
  navigator.permissions?.query({ name: 'camera' }).then((p) => { if (p.state === 'granted' && here()) start(); }).catch(() => {});
}

const here = () => location.hash.startsWith('#/camera');

function drawControls() {
  S.root.querySelectorAll('[data-lic]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.lic === S.lic));
  S.root.querySelectorAll('[data-grid]').forEach((b) => b.setAttribute('aria-pressed', +b.dataset.grid === S.grid));
  const on = q('[data-lic][aria-pressed=true]'), row = q('.chips');
  requestAnimationFrame(() => { row.scrollLeft = on.offsetLeft - row.offsetLeft - (row.clientWidth - on.offsetWidth) / 2; });
  drawHits();
}

function message(text, button = false) {
  q('.stmsg').hidden = !text;
  q('#smsg').textContent = text || '';
  q('#sgo').hidden = !button;
}
const tip = (t) => { if (q('#stip').textContent !== t) q('#stip').textContent = t; };

// ---------------------------------------------------------------- caméra
async function start() {
  if (S.on) return;
  if (!navigator.mediaDevices?.getUserMedia) return message('Ce navigateur ne donne pas accès à la caméra.');
  S.on = true;
  const gen = ++S.gen;
  message('Ouverture de la caméra…');
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    if (gen !== S.gen || !here()) { st.getTracks().forEach((t) => t.stop()); return; }
    S.stream = st;
    const v = q('video');
    v.srcObject = st;
    await v.play().catch(() => {});
    const track = st.getVideoTracks()[0];
    q('#light').hidden = !track.getCapabilities?.().torch;
    q('#light').setAttribute('aria-pressed', 'false');
    await loadDb();
  } catch (e) {
    if (gen !== S.gen) return;
    stop();
    message(e.name === 'NotAllowedError' ? 'Accès à la caméra refusé. Autorisez-la pour ce site dans les réglages de Chrome (cadenas à gauche de l’adresse), puis réessayez.'
      : e.name === 'NotFoundError' ? 'Aucune caméra trouvée sur cet appareil.'
        : e.name === 'NotReadableError' ? 'La caméra est déjà utilisée par une autre application.' : `La caméra n'a pas pu démarrer : ${e.message}`, true);
  }
}

function stop() {
  S.gen++;
  S.on = false;
  S.stream?.getTracks().forEach((t) => t.stop());
  S.stream = null;
  if (S.root) { q('video').srcObject = null; q('#light').hidden = true; clearHits(); }
}

async function toggleLight(b) {
  const on = b.getAttribute('aria-pressed') !== 'true';
  try { await S.stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }); b.setAttribute('aria-pressed', on); } catch (e) { toast('La lampe ne répond pas'); }
}

let resume = false;
window.addEventListener('hashchange', () => { if (!here()) { stop(); entered = resume = false; S.worker?.terminate(); S.worker = null; S.ready = false; S.busy = false; if (S.root) message('Placez vos cartes dans le cadre : le prix s’affiche dessus.', true); } });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { resume = S.on; if (S.on) { stop(); message('Caméra en pause.', true); } } else if (resume && here()) { resume = false; start(); }
});

// ---------------------------------------------------------------- reconnaissance
async function loadDb() {
  const lic = S.lic, gen = S.gen;
  S.ready = false;
  try {
    const idx = await loadIndex(), info = idx.scan[lic];
    message(`Préparation de ${plural(info.n, 'illustration')} ${LICENCES[lic]}…`);
    const get = (ext) => fetch(new URL(`empreintes/${lic}.${ext}?v=${info.v}`, DATA)).then((r) => { if (!r.ok) throw new Error('données indisponibles, vérifiez la connexion'); return r; });
    if (!S.dbs.has(lic)) S.dbs.set(lic, Promise.all([get('json').then((r) => r.json()), get('bin').then((r) => r.arrayBuffer())]));
    const [meta, buf] = await S.dbs.get(lic);
    if (gen !== S.gen || lic !== S.lic) return;
    if (!S.worker) {
      S.worker = new Worker(new URL('../scan-worker.js', import.meta.url), { type: 'module' });
      S.worker.onmessage = onWorker;
      S.worker.onerror = () => { S.busy = false; message('La reconnaissance ne démarre pas sur ce navigateur. Mettez-le à jour puis réessayez.', true); stop(); };
      requestAnimationFrame(loop);
    }
    S.worker.postMessage({ type: 'db', meta, buf });
  } catch (e) {
    S.dbs.delete(lic);
    if (gen !== S.gen) return;
    stop();
    message(`Chargement impossible : ${e.message}`, true);
  }
}

function onWorker({ data: m }) {
  if (m.type === 'ready') { S.ready = true; S.busy = false; S.frame++; message(''); tip('Alignez les cartes sur les cases, bien à plat, sans reflet.'); }
  else if (m.type === 'error') { S.busy = false; stop(); message(m.message, true); }
  else if (m.type === 'hits') {
    S.busy = false;
    if (m.id !== S.frame || !S.on) return; // image d'avant un changement de jeu ou de grille
    S.hits = m.hits;
    m.hits.forEach((h) => h && note(h));
    countCopies();
    drawHits();
  }
}

const cv = document.createElement('canvas');
cv.width = FW; cv.height = FH;
const cx = cv.getContext('2d', { willReadFrequently: true });
function loop() {
  if (!S.worker) return;
  requestAnimationFrame(loop);
  const v = S.root && q('video');
  if (!S.on || !S.ready || S.busy || !v.videoWidth || v.readyState < 2 || document.body.classList.contains('open') || !stageVisible()) return;
  const sw = Math.min(v.videoWidth, (v.videoHeight * FW) / FH), sh = (sw * FH) / FW; // même recadrage que object-fit: cover
  cx.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, FW, FH);
  const { data } = cx.getImageData(0, 0, FW, FH);
  S.busy = true;
  S.worker.postMessage({ type: 'frame', id: S.frame, data: data.buffer, w: FW, h: FH, cells: cells() }, [data.buffer]);
}

/** Pendant qu'on règle la liste plus bas, la reconnaissance attend : rien ne bouge sous le doigt. */
function stageVisible() {
  const r = q('.stage').getBoundingClientRect();
  return r.bottom > 60 + r.height * 0.4;
}

function clearHits() {
  S.frame++;
  S.hits = [];
  S.worker?.postMessage({ type: 'reset' });
  drawHits();
}

// ---------------------------------------------------------------- cartes reconnues
const cid = (h) => `${S.lic}/${h.set}/${h.id}/${h.vk}`;
const mine = (h) => db.bySet.get(setKey(S.lic, h.set))?.has(h.id);

/** Fiche et prix d'une carte reconnue (une seule fois par carte). */
function note(h) {
  const key = cid(h);
  if (S.info.has(key)) { const o = S.info.get(key); if (o.ok && !o.hide && !S.seen.has(o.key)) see(o); return; }
  S.info.set(key, {});
  const lic = S.lic;
  // même illustration dans plusieurs extensions : on préfère celle qui est déjà dans ma collection
  const same = [h, ...h.alt.filter((a) => a.set !== h.set || a.id !== h.id)];
  const pick = same.find(mine) || h;
  getSetData(lic, pick.set).then(async (sd) => {
    const card = sd.byId.get(pick.id);
    if (!card) return;
    const main = mainVariant(card);
    let v = card.variants.find((x) => x.k === pick.vk) || main;
    // carte qui n'est cotée qu'en brillante (sauf version qui a sa propre illustration)
    if (!(v.img && v !== main) && !direct(sd, card, v.k)) v = card.variants.find((x) => x !== v && !x.img && direct(sd, card, x.k)) || v;
    const eds = [{ sd, card, k: v.k }]; // extensions possibles pour cette illustration, la plus probable d'abord
    for (const a of same.filter((x) => x !== pick)) {
      const s2 = await getSetData(lic, a.set).catch(() => null), c2 = s2?.byId.get(a.id);
      if (c2 && !eds.some((x) => x.card === c2)) eds.push({ sd: s2, card: c2, k: c2.variants.some((x) => x.k === a.vk) ? a.vk : mainVariant(c2).k });
    }
    const info = { ok: true, key: `${lic}/${pick.set}/${pick.id}/${v.k}`, lic, eds, sel: null };
    S.info.set(key, info);
    see(info);
    drawHits();
  }).catch(() => S.info.delete(key));
}
function see(info) {
  info.sel = { e: 0, k: info.eds[0].k, lang: null, q: 1, auto: true };
  info.done = null;
  S.seen.set(info.key, info);
  drawSeen();
}

let drawn = '';
function drawHits() {
  if (!S.root) return;
  const list = cells(), P = [];
  let svg = '';
  list.forEach((c, i) => {
    const h = S.hits[i], p = h ? h.p : { ...c, r: 0 }, w = p.w, t = p.w * RATIO;
    svg += `<rect class="${h ? 'on' : ''}" x="${(p.cx - w / 2).toFixed(1)}" y="${(p.cy - t / 2).toFixed(1)}" width="${w.toFixed(1)}" height="${t.toFixed(1)}" rx="${(w * 0.05).toFixed(1)}" transform="rotate(${((p.r * 180) / Math.PI).toFixed(1)} ${p.cx.toFixed(1)} ${p.cy.toFixed(1)})"/>`;
    const o = h && S.info.get(cid(h));
    if (o?.ok) P.push({ i, o, ...chosen(o), x: (p.cx / FW) * 100, y: ((p.cy + t * 0.3) / FH) * 100 });
  });
  q('svg').innerHTML = svg;
  // étiquettes : recréées seulement si les cartes changent, sinon simplement déplacées (le toucher reste fiable)
  const sig = P.map((x) => `${x.i}:${x.o.key}:${x.ed.sd.id}:${x.k}:${x.price}`).join();
  const box = q('.pills');
  if (sig !== drawn) {
    drawn = sig;
    box.innerHTML = P.map(({ o, ed, k, price }) => `<button class="pill${price >= 10 ? ' hot' : ''}${S.grid > 4 ? ' sm' : ''}" data-card="${esc(`${o.lic}/${ed.sd.id}/${ed.card.id}`)}" data-ver="${esc(k)}" aria-label="${esc(`${ed.card.name}, ${price ? eur(price) : 'pas de prix'}`)}">${price ? esc(eur(price)) : '—'}${unsure(o) ? ' ?' : ''}</button>`).join('');
  }
  P.forEach((x, i) => { box.children[i].style.left = `${x.x.toFixed(2)}%`; box.children[i].style.top = `${x.y.toFixed(2)}%`; });
  if (S.on && S.ready) {
    const n = S.hits.filter(Boolean).length, sum = P.reduce((a, x) => a + x.price, 0);
    tip(n ? `${plural(n, 'carte reconnue', 'cartes reconnues')} à l'image${S.grid > 1 ? ` · ${eur(sum)}` : ''}` : 'Alignez les cartes sur les cases, bien à plat, sans reflet.');
  }
}

// ---------------------------------------------------------------- liste : version, langue, quantité, ajout à la collection
const direct = (sd, card, k) => sd.prices?.p?.[card.id]?.[k]?.[0] || db.prixManuels.get(`${sd.licence}/${sd.id}/${card.id}/${k}`) || 0;
/** Prix d'une version précise (sans se rabattre sur celui de la version principale). */
const priceV = (ed, k) => (direct(ed.sd, ed.card, k) || k === mainVariant(ed.card).k ? priceOf(ed.sd, ed.card, k) : 0);
/** Extension et version retenues pour une carte reconnue. */
function chosen(o) {
  const ed = o.eds[o.sel?.e || 0], k = o.sel?.k ?? ed.k;
  return { ed, k, price: priceV(ed, k) };
}
const unsure = (o) => o.eds.length > 1 && !o.sel?.sure; // même image dans plusieurs extensions, pas encore confirmée
const langOf = (o) => {
  const langs = LANGS[o.lic] || ['fr'], l = o.sel.lang || prefLang(o.lic);
  return langs.includes(l) ? l : langs[0];
};
const label = (ed, k) => ed.card.variants.find((v) => v.k === k)?.label || k;

/** La même carte dans plusieurs pochettes à la fois : quantité proposée d'office, tant qu'on n'y a pas touché. */
function countCopies() {
  const n = new Map();
  for (const h of S.hits) { const o = h && S.info.get(cid(h)); if (o?.ok) n.set(o, (n.get(o) || 0) + 1); }
  // une carte enlevée de la liste peut y revenir une fois sortie de l'image
  S.info.forEach((o) => { if (o.hide) { if (n.has(o)) o.hide = Date.now(); else if (Date.now() - o.hide > 1500) o.hide = 0; } });
  let ch = false;
  n.forEach((c, o) => { if (S.seen.has(o.key) && o.sel.auto && !o.done && c > o.sel.q) { o.sel.q = c; ch = true; } });
  if (ch) drawSeen();
}

function onChoice(e) {
  const t = e.target.closest('[data-a]'), o = t && S.seen.get(t.closest('.sc')?.dataset.k);
  if (!o || (e.type === 'click') !== (t.tagName === 'BUTTON')) return;
  const s = o.sel, a = t.dataset.a;
  if (a === 'ver') s.k = t.dataset.v ?? t.value;
  else if (a === 'ed') { s.e = +t.value; s.k = o.eds[s.e].k; s.sure = true; }
  else if (a === 'lang') s.lang = t.value;
  else if (a === 'q') { s.q = Math.max(1, s.q + +t.dataset.v); s.auto = false; }
  else if (a === 'add') { add([o]); return; }
  else if (a === 'again') { o.done = null; s.q = 1; s.auto = false; }
  else if (a === 'del') { S.seen.delete(o.key); o.hide = Date.now(); }
  drawSeen();
  drawHits();
  // la ligne vient d'être redessinée : garder le clavier au même endroit
  const row = [...S.root.querySelectorAll('.sc')].find((x) => x.dataset.k === o.key);
  [...(row?.querySelectorAll('[data-a]') || [])].find((x) => x.dataset.a === a && x.dataset.v === t.dataset.v)?.focus({ preventScroll: true });
}

function add(list) {
  if (!auth.user || !list.length) return;
  const items = list.map((o) => {
    const { ed, k } = chosen(o);
    return { licence: o.lic, extension: ed.sd.id, carte: ed.card.id, variante: k, langue: langOf(o), delta: o.sel.q };
  });
  const by = new Map();
  list.forEach((o) => {
    const { ed, k } = chosen(o), l = label(ed, k);
    by.set(l, (by.get(l) || 0) + o.sel.q);
    o.done = `${o.sel.q} × ${l} ${LANG_LABEL[langOf(o)]}`;
  });
  addMany(items);
  drawSeen();
  const n = items.reduce((a, i) => a + i.delta, 0);
  toast(`${plural(n, 'carte ajoutée', 'cartes ajoutées')} : ${[...by].map(([l, c]) => `${c} ${l}`).join(', ')}`, () => {
    addMany(items.map((i) => ({ ...i, delta: -i.delta })));
    list.forEach((o) => { o.done = null; });
    drawSeen();
    toast('Ajout annulé');
  }, 8000);
}
const todo = () => [...S.seen.values()].filter((o) => !o.done);
const addAll = () => add(todo().filter((o) => !unsure(o)));

function rowHtml(o) {
  const { ed, k, price } = chosen(o), { sd, card } = ed, s = o.sel, v = card.variants.find((x) => x.k === k);
  const n = cardQty(sd, card.id), langs = LANGS[o.lic] || ['fr'], name = esc(card.name);
  const head = cardRow(sd, v?.img ? { ...card, img: v.img } : card, `${esc(sd.name)} · n° ${esc(v?.pn || card.num)}${n ? ` · j'en ai ${n}` : ''}`, `<b class="num">${price ? esc(eur(price)) : '—'}</b>`)
    .replace('<button class="row"', `<button class="row" data-ver="${esc(k)}"`);
  const top = `<div class="sch">${head}<button class="scd" data-a="del" aria-label="Enlever ${name} de la liste">×</button></div>`;
  if (o.done) return `${top}<div class="scok"><span>✓ ${esc(o.done)} dans ma collection</span><button class="btn ghost" data-a="again">En ajouter</button></div>`;
  const list = [...card.variants].sort((x, y) => !!y.main - !!x.main); // version principale d'abord
  const p = (x) => { const y = priceV(ed, x.k); return y ? eur(y) : '—'; };
  const vers = card.variants.length === 1 ? `<p class="note">Une seule version : ${esc(card.variants[0].label)}</p>`
    : card.variants.length <= 4 ? `<div class="seg" role="group" aria-label="Version de ${name}">${list.map((x) => `<button data-a="ver" data-v="${esc(x.k)}" aria-pressed="${x.k === k}">${esc(x.label)}<small>${esc(p(x))}</small></button>`).join('')}</div>`
      : `<select class="inp" data-a="ver" aria-label="Version de ${name}">${list.map((x) => `<option value="${esc(x.k)}"${x.k === k ? ' selected' : ''}>${esc(x.label)} · ${esc(p(x))}</option>`).join('')}</select>`;
  const eds = o.eds.length < 2 ? '' : `<label class="note">${unsure(o) ? 'Même image dans plusieurs extensions, vérifiez :' : 'Extension :'}
    <select class="inp" data-a="ed">${unsure(o) ? '<option value="" disabled selected>Choisir l’extension</option>' : ''}${o.eds.map((x, i) => `<option value="${i}"${i === s.e && !unsure(o) ? ' selected' : ''}>${esc(x.sd.name)} · n° ${esc(x.card.num)}</option>`).join('')}</select></label>`;
  return `${top}<div class="scx">${eds}${vers}${auth.user ? `<div class="scq">
    ${langs.length > 1 ? `<select class="inp" data-a="lang" aria-label="Langue de ${name}">${langs.map((l) => `<option value="${l}"${l === langOf(o) ? ' selected' : ''}>${LANG_LABEL[l]}</option>`).join('')}</select>` : ''}
    <div class="scn"><button data-a="q" data-v="-1" aria-label="Moins"${s.q > 1 ? '' : ' disabled'}>−</button><output>${s.q}</output><button data-a="q" data-v="1" aria-label="Plus">+</button></div>
    <button class="btn y" data-a="add">Ajouter</button></div>` : ''}</div>`;
}

const rows = new Map(); // clé → {el, src} : seules les lignes qui changent sont redessinées
function drawSeen() {
  if (!S.root) return;
  const l = [...S.seen.values()].reverse();
  q('.scsum').hidden = q('#sall').hidden = !l.length;
  q('#sn').textContent = plural(l.length, 'carte différente scannée', 'cartes différentes scannées');
  q('#stot').textContent = eur(l.reduce((a, o) => a + chosen(o).price * o.sel.q, 0));

  const left = todo(), ok = left.filter((o) => !unsure(o)), nb = ok.reduce((a, o) => a + o.sel.q, 0), ask = left.length - ok.length;
  const langs = LANGS[S.lic] || ['fr'], cur = langs.includes(prefLang(S.lic)) ? prefLang(S.lic) : langs[0];
  const bar = !auth.user ? '<a class="btn y block" href="#/compte">Se connecter pour les ajouter</a>'
    : `${langs.length > 1 ? `<div class="seg" role="group" aria-label="Langue des cartes">${langs.map((x) => `<button data-glang="${x}" aria-pressed="${x === cur}">${LANG_LABEL[x]}</button>`).join('')}</div>` : ''}
      <button class="btn y" id="saddall"${nb ? '' : ' disabled'}>${nb ? `Tout ajouter (${nb})` : ask ? 'Tout ajouter' : 'Tout est ajouté'}</button>
      ${ask ? `<p class="note">${plural(ask, 'carte')} à vérifier : ${ask > 1 ? 'leur image existe' : 'son image existe'} dans plusieurs extensions.</p>` : ''}`;
  if (rows.bar !== bar) q('#sall').innerHTML = rows.bar = bar;

  const box = q('#slist'), keep = new Set(l.map((o) => o.key));
  rows.forEach((r, k) => { if (!keep.has(k)) { r.el.remove(); rows.delete(k); } });
  let at = box.firstChild;
  for (const o of l) {
    const src = rowHtml(o);
    let r = rows.get(o.key);
    if (!r) { r = { el: document.createElement('div'), src: null }; r.el.className = 'sc'; r.el.dataset.k = o.key; rows.set(o.key, r); }
    if (r.src !== src) r.el.innerHTML = r.src = src;
    if (r.el === at) at = at.nextSibling; else box.insertBefore(r.el, at);
  }
}
