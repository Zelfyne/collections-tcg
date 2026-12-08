// Petits utilitaires d'interface, sans dépendance.
import { imageUrl } from './catalogue.js';

export const $ = (s, root = document) => root.querySelector(s);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Prix en euros ; « — » si absent. Au-delà de 1 000 €, sans centimes. */
export const eur = (v) => (v == null || (typeof v === 'number' && !isFinite(v)) ? '—'
  : v.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: v >= 1000 ? 0 : 2 }));
export const eurOr = (v) => (v ? eur(v) : '—');
export const pct = (v) => (v > 0 ? '+' : '') + v.toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' %';
export const int = (v) => (v || 0).toLocaleString('fr-FR');
export const plural = (n, one, many = `${one}s`) => `${int(n)} ${n > 1 ? many : one}`;

export function dateFr(iso, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return d.toLocaleDateString('fr-FR', opts);
}

export function html(str) {
  const t = document.createElement('template');
  t.innerHTML = str.trim();
  return t.content.firstElementChild;
}

// ---------------------------------------------------------------- toast avec « Annuler »
let toastTimer = null;
let undoFn = null;
export function toast(msg, undo = null, ms = 4000) {
  const el = $('#toast');
  $('#tmsg').textContent = msg;
  undoFn = undo;
  $('#undo').hidden = !undo;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; undoFn = null; }, ms);
}
document.addEventListener('click', (e) => {
  if (e.target.id === 'undo') {
    const fn = undoFn;
    undoFn = null;
    $('#toast').hidden = true;
    fn?.();
  }
});

// ---------------------------------------------------------------- panneau qui monte
let onSheetClose = null;
export function openSheet(node, onClose = null) {
  const sh = $('#sheet');
  sh.replaceChildren(html('<div class="grab"></div>'), node);
  document.body.classList.add('open');
  onSheetClose = onClose;
  sh.scrollTop = 0;
}
export function closeSheet() {
  if (!document.body.classList.contains('open')) return;
  document.body.classList.remove('open');
  const fn = onSheetClose;
  onSheetClose = null;
  fn?.();
}
export const sheetOpen = () => document.body.classList.contains('open');
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
document.addEventListener('click', (e) => { if (e.target.id === 'veil' || e.target.closest('[data-close]')) closeSheet(); });

// ---------------------------------------------------------------- graphiques
export function ring(p, sz = 44) {
  const r = sz / 2 - 4, L = 2 * Math.PI * r;
  return `<svg class="ring" width="${sz}" height="${sz}" viewBox="0 0 ${sz} ${sz}" aria-hidden="true"><circle cx="${sz / 2}" cy="${sz / 2}" r="${r}" fill="none" stroke="var(--pocket)" stroke-width="6"/><circle cx="${sz / 2}" cy="${sz / 2}" r="${r}" fill="none" stroke="var(--y)" stroke-width="6" stroke-linecap="round" stroke-dasharray="${(L * Math.min(p, 100)) / 100} ${L}" transform="rotate(-90 ${sz / 2} ${sz / 2})"/><text x="50%" y="54%" text-anchor="middle" dominant-baseline="middle" style="font-size:11px;fill:var(--ink);stroke:none">${Math.floor(p)}%</text></svg>`;
}

/** Courbe de valeur : points [{d, v}] */
export function curve(svg, pts) {
  const draw = () => {
    const W = svg.clientWidth, H = svg.clientHeight;
    if (!W || !pts.length) { svg.innerHTML = ''; return; }
    const ys = pts.map((p) => p.v);
    const lo = Math.min(...ys) * 0.97, hi = Math.max(...ys) * 1.02, m = { l: 4, r: 78, t: 12, b: 22 };
    const n = Math.max(ys.length - 1, 1);
    const x = (i) => m.l + (ys.length === 1 ? (W - m.l - m.r) : (i / n) * (W - m.l - m.r));
    const y = (v) => m.t + (1 - (v - lo) / (hi - lo || 1)) * (H - m.t - m.b);
    const P = ys.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const lab = (d) => new Date(`${d}T12:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
    const last = ys.length - 1;
    svg.innerHTML = `${ys.length > 1 ? `<polygon points="${m.l},${H - m.b} ${P} ${x(last)},${H - m.b}" fill="var(--yl)" opacity=".7"/><polyline points="${P}" fill="none" stroke="var(--ink)" stroke-width="2.2"/>` : `<line x1="${m.l}" x2="${x(last)}" y1="${y(ys[0])}" y2="${y(ys[0])}" stroke="var(--line)" stroke-dasharray="4 4"/>`}
      <circle cx="${x(last)}" cy="${y(ys[last])}" r="4.5" fill="var(--y)" stroke="var(--ink)" stroke-width="2"/>
      <text x="${x(last) + 9}" y="${y(ys[last]) + 4}" style="fill:var(--ink);font-weight:700">${esc(eur(ys[last]))}</text>
      <text x="${m.l}" y="${H - 4}">${esc(lab(pts[0].d))}</text>${ys.length > 1 ? `<text x="${x(last)}" y="${H - 4}" text-anchor="end">${esc(lab(pts[last].d))}</text>` : ''}`;
  };
  svg._ro?.disconnect();
  const ro = new ResizeObserver(draw);
  ro.observe(svg);
  svg._ro = ro;
  draw();
}

export function sparkline(svg, pts) {
  const draw = () => {
    const W = svg.clientWidth, H = svg.clientHeight, h = pts.map((p) => p.v);
    if (!W || h.length < 2) return;
    const lo = Math.min(...h), hi = Math.max(...h);
    const P = h.map((v, k) => `${((k / (h.length - 1)) * (W - 4) + 2).toFixed(1)},${(4 + (1 - (v - lo) / (hi - lo || 1)) * (H - 8)).toFixed(1)}`).join(' ');
    svg.innerHTML = `<polyline points="${P}" fill="none" stroke="${h.at(-1) >= h[0] ? 'var(--up)' : 'var(--down)'}" stroke-width="2"/>`;
  };
  const ro = new ResizeObserver(draw);
  ro.observe(svg);
  draw();
}

/** Vignette d'une carte (image du catalogue, ou carte dessinée si pas d'image). */
export function thumb(card, quality = 'low') {
  if (card.fam != null && !card.img) return toppsThumb(card);
  const src = imageUrl(card, quality);
  return `<span class="im"><span class="ph"><b>${esc(card.num)}</b>${esc(card.name)}</span>${src ? `<img loading="lazy" decoding="async" alt="" src="${esc(src)}" onerror="this.remove()">` : ''}</span>`;
}

const PAL = ['#FFBC00', '#00B0FF', '#FFDE80', '#80D8FF', '#d4d4d4', '#111'];
/** Carte Topps dessinée (pas de visuel officiel) : bandeau coloré selon l'équipe. */
function toppsThumb(card) {
  let h = 0;
  for (const ch of card.fam || '') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const bg = PAL[h % PAL.length];
  return `<span class="im tp"><span class="band" style="background:${bg};color:${bg === '#111' ? '#fff' : '#111'}">${esc(card.num)}</span>
    <span class="who"><b>${esc(card.name)}</b><span>${esc(card.fam)}${card.det ? ` · ${esc(card.det)}` : ''}</span></span></span>`;
}

// ---------------------------------------------------------------- fermer le panneau en le glissant vers le bas
// Le geste démarre quand le panneau est en haut de son défilement (ou sur la poignée) : il suit le doigt,
// se ferme au-delà de ~90 px ou sur un geste rapide, sinon il revient en place.
(() => {
  const sh = $('#sheet');
  const veil = $('#veil');
  let y0 = 0, t0 = 0, dy = 0, armed = false, dragging = false;
  const reset = () => {
    sh.style.transition = '';
    veil.style.transition = '';
    requestAnimationFrame(() => { sh.style.transform = ''; veil.style.opacity = ''; });
  };
  sh.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || e.target.closest('input, select, textarea')) { armed = false; return; }
    armed = sh.scrollTop <= 0 || !!e.target.closest('.grab');
    dragging = false;
    y0 = e.touches[0].clientY;
    t0 = e.timeStamp;
    dy = 0;
  }, { passive: true });
  sh.addEventListener('touchmove', (e) => {
    if (!armed) return;
    dy = e.touches[0].clientY - y0;
    if (!dragging) {
      if (dy < 6) { if (dy < -6) armed = false; return; } // vers le haut : défilement normal
      dragging = true;
      sh.style.transition = 'none';
      veil.style.transition = 'none';
    }
    e.preventDefault();
    const d = Math.max(0, dy);
    sh.style.transform = `translateY(${d}px)`;
    veil.style.opacity = String(Math.max(0, 1 - d / (sh.offsetHeight || 600)));
  }, { passive: false });
  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    armed = false;
    const fast = dy > 30 && dy / Math.max(1, e.timeStamp - t0) > 0.5;
    if (dy > 90 || fast) {
      sh.style.transition = '';
      requestAnimationFrame(() => {
        sh.style.transform = '';
        closeSheet();
        setTimeout(() => { veil.style.opacity = ''; veil.style.transition = ''; }, 300);
      });
    } else reset();
  };
  sh.addEventListener('touchend', end);
  sh.addEventListener('touchcancel', end);
})();
