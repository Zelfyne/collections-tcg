// Scanner : l'appareil photo filme une carte ou une page de classeur, le prix s'affiche sur chaque carte.
// Reconnaissance sur l'appareil (js/scan.js, dans un worker) ; aucune image n'est envoyée.
import { loadIndex, LICENCES } from '../catalogue.js';
import { db, getSetData, mainVariant, priceOf, cardQty, setKey } from '../state.js';
import { esc, eur, html, plural, toast } from '../ui.js';
import { cardRow, bindCards } from './common.js';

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
    <div id="slist"></div>
    <p class="note">Le prix affiché est celui de la version normale, mis à jour chaque nuit d'après Cardmarket. La caméra ne distingue pas une carte brillante d'une carte normale : touchez la carte pour voir toutes les versions. Les images restent sur votre appareil.</p>
  </section>`);
  bindCards(S.root);
  S.root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.lic && b.dataset.lic !== S.lic) { S.lic = b.dataset.lic; save(); drawControls(); clearHits(); if (S.on) loadDb(); }
    else if (b.dataset.grid && +b.dataset.grid !== S.grid) { S.grid = +b.dataset.grid; save(); drawControls(); clearHits(); }
    else if (b.id === 'sgo') start();
    else if (b.id === 'sclr') { S.seen.clear(); drawSeen(); }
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
  if (!S.on || !S.ready || S.busy || !v.videoWidth || v.readyState < 2 || document.body.classList.contains('open')) return;
  const sw = Math.min(v.videoWidth, (v.videoHeight * FW) / FH), sh = (sw * FH) / FW; // même recadrage que object-fit: cover
  cx.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, FW, FH);
  const { data } = cx.getImageData(0, 0, FW, FH);
  S.busy = true;
  S.worker.postMessage({ type: 'frame', id: S.frame, data: data.buffer, w: FW, h: FH, cells: cells() }, [data.buffer]);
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
  if (S.info.has(key)) { if (S.info.get(key).ok && !S.seen.has(S.info.get(key).key)) see(S.info.get(key)); return; }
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
    const alone = !!v.img && v !== main; // version qui a sa propre illustration
    const others = alone ? [] : card.variants.filter((x) => x !== v && !x.img && sd.prices?.p?.[card.id]?.[x.k]?.[0]);
    // carte qui n'existe (ou n'est cotée) qu'en brillante
    if (!alone && !sd.prices?.p?.[card.id]?.[v.k]?.[0] && others.length) v = others.shift();
    const alts = [];
    for (const a of same.filter((x) => x !== pick)) {
      const s2 = await getSetData(lic, a.set).catch(() => null), c2 = s2?.byId.get(a.id);
      if (c2 && !alts.some((x) => x.card === c2)) alts.push({ sd: s2, card: c2, p: priceOf(s2, c2, a.vk || mainVariant(c2).k) });
    }
    const info = { ok: true, key: `${lic}/${pick.set}/${pick.id}/${v.k}`, lic, sd, card, v, p: priceOf(sd, card, v.k), others, alts: alts.slice(0, 3) };
    S.info.set(key, info);
    see(info);
    drawHits();
  }).catch(() => S.info.delete(key));
}
function see(info) {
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
    if (o?.ok) P.push({ i, o, x: (p.cx / FW) * 100, y: ((p.cy + t * 0.3) / FH) * 100 });
  });
  q('svg').innerHTML = svg;
  // étiquettes : recréées seulement si les cartes changent, sinon simplement déplacées (le toucher reste fiable)
  const sig = P.map((x) => `${x.i}:${x.o.key}`).join();
  const box = q('.pills');
  if (sig !== drawn) {
    drawn = sig;
    box.innerHTML = P.map(({ o }) => `<button class="pill${o.p >= 10 ? ' hot' : ''}${S.grid > 4 ? ' sm' : ''}" data-card="${esc(`${o.lic}/${o.sd.id}/${o.card.id}`)}" data-ver="${esc(o.v.k)}" aria-label="${esc(`${o.card.name}, ${o.p ? eur(o.p) : 'pas de prix'}`)}">${o.p ? esc(eur(o.p)) : '—'}${o.alts.length ? ' ?' : ''}</button>`).join('');
  }
  P.forEach((x, i) => { box.children[i].style.left = `${x.x.toFixed(2)}%`; box.children[i].style.top = `${x.y.toFixed(2)}%`; });
  if (S.on && S.ready) {
    const n = S.hits.filter(Boolean).length, sum = P.reduce((a, x) => a + x.o.p, 0);
    tip(n ? `${plural(n, 'carte reconnue', 'cartes reconnues')} à l'image${S.grid > 1 ? ` · ${eur(sum)}` : ''}` : 'Alignez les cartes sur les cases, bien à plat, sans reflet.');
  }
}

function drawSeen() {
  if (!S.root) return;
  const l = [...S.seen.values()].reverse();
  q('.scsum').hidden = !l.length;
  q('#sn').textContent = `${plural(l.length, 'carte différente scannée', 'cartes différentes scannées')}`;
  q('#stot').textContent = eur(l.reduce((a, o) => a + o.p, 0));
  q('#slist').innerHTML = l.map((o) => {
    const n = cardQty(o.sd, o.card.id);
    const more = [`${esc(o.sd.name)} · n° ${esc(o.v.pn || o.card.num)}${o.v.main ? '' : ` · ${esc(o.v.label)}`}${n ? ` · j'en ai ${n}` : ''}`];
    if (o.others.length) more.push(o.others.slice(0, 3).map((x) => `${esc(x.label)} ${esc(eur(priceOf(o.sd, o.card, x.k)))}`).join(' · '));
    if (o.alts.length) more.push(`Même image : ${o.alts.map((a) => `${esc(a.sd.name)} n° ${esc(a.card.num)}${a.p ? ` (${esc(eur(a.p))})` : ''}`).join(', ')}`);
    return cardRow(o.sd, o.v.img ? { ...o.card, img: o.v.img } : o.card, more.join('<br>'), `<b class="num">${o.p ? esc(eur(o.p)) : '—'}</b>`);
  }).join('');
}
