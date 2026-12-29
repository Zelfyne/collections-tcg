// Fiche carte : image, prix (tendance, moyennes, plus bas), mini-courbe, exemplaires variantes × langues.
import { auth } from '../store.js';
import {
  getSetData, priceOf, priceDetail, mainVariant, getQty, addQty, cardHistory, ownedRows, setPrixManuel, db, decksWith,
  LANGS, LANG_LABEL,
} from '../state.js';
import { esc, eur, eurOr, pct, html, thumb, openSheet, sparkline, toast } from '../ui.js';

let lang = null;
const kvHtml = (kv) => kv.map(([l, v]) => `<div><b>${esc(eur(v))}</b><span>${esc(l)}</span></div>`).join('');

/** show : version à afficher d'emblée (illustration et prix), quand la fiche s'ouvre depuis la tuile d'une version. */
export async function openCard(licence, ext, cardId, show = null) {
  const sd = await getSetData(licence, ext);
  const card = sd.byId.get(cardId);
  if (!card) return toast('Carte introuvable');
  const langs = LANGS[licence] || ['fr'];
  const owned = ownedRows(sd, card.id);
  lang = localStorage.getItem(`ctcg-lang-${licence}`); // dernière langue choisie pour ce jeu
  if (!langs.includes(lang)) lang = langs[0];
  // si je ne possède la carte que dans une autre langue, ouvrir sur celle-là
  if (owned.length && !owned.some((r) => r.langue === lang)) lang = owned[0].langue;
  const extraLangs = [...new Set(owned.map((r) => r.langue))].filter((l) => !langs.includes(l));
  const allLangs = [...langs, ...extraLangs];

  const main = mainVariant(card);
  const foil = licence === 'magic' ? card.variants.find((v) => v.k === 'foil' && v !== main) : null;
  // prix détaillés d'une version (la principale, ou celle dont l'illustration est affichée)
  const detail = (k) => {
    const d = priceDetail(sd, card, k) || (sd.perso ? sd.prices.p[card.id]?.[k] : null);
    const [ref, trend, avg1, avg7, avg30, low] = d || [];
    const kv = [
      ['Tendance', trend], ['Moy. 7 j', avg7], ['Moy. 30 j', avg30], ['Moy. 1 j', avg1], ['Plus bas', low],
      k === main.k && foil && ['Foil', priceOf(sd, card, 'foil')],
    ].filter((x) => x && x[1]);
    if (!kv.length && ref) kv.push(['Référence', ref]);
    return { ref, trend, avg30, kv };
  };
  const { ref, trend, avg30, kv } = detail(main.k);
  // illustrations propres à chaque version (One Piece : parallèles, SP) : la fiche s'ouvre sur la plus chère que je possède
  const vimg = card.variants.some((v) => v.img);
  const imgOf = (k) => card.variants.find((v) => v.k === k)?.img || card.img;
  const own = vimg ? owned.filter((r) => card.variants.some((v) => v.k === r.variante)).sort((a, b) => priceOf(sd, card, b.variante) - priceOf(sd, card, a.variante)) : [];
  let shown = (show && card.variants.some((v) => v.k === show) ? show : null) || own[0]?.variante || main.k;
  const manual = db.prixManuels.get(`${licence}/${ext}/${card.id}/${main.k}`) ?? db.prixManuels.get(`${licence}/${ext}/${card.id}/`);

  const inDecks = decksWith(licence, ext, card.id);

  const node = html(`<div>
    <div class="fc"><div id="fcim">${thumb({ ...card, img: imgOf(shown) }, 'high')}</div><div>
      <h3>${esc(card.name)}</h3>
      <p class="lbl">${esc(sd.name)}${sd.abbr ? ` (${esc(sd.abbr)})` : ''} · n° ${esc(card.num)}<br>${esc(card.rarity)}${card.det ? ` · ${esc(card.det)}` : ''}${card.fam && card.fam !== card.name ? ` · ${esc(card.fam)}` : ''}</p>
      ${card.nameEn ? `<p class="note">${esc(card.nameEn)}</p>` : ''}
      ${card.imgLang ? `<p class="note">Illustration en ${esc({ en: 'anglais', de: 'allemand', it: 'italien', es: 'espagnol', pt: 'portugais' }[card.imgLang] || card.imgLang)} (pas d'image française)</p>` : ''}
      ${card.originLabel ? `<p class="note">Carte d'origine : ${esc(card.originLabel)}</p>` : ''}
      ${trend && avg30 && trend < avg30 * 0.95 ? '<span class="tag">Sous sa moyenne 30 j</span>' : ''}
      ${card.promo?.length ? `<p class="note">${esc(card.promo.join(', '))}</p>` : ''}
      <div class="fig" style="height:90px" id="sparkfig" hidden><svg id="spark"></svg></div><p class="note" id="sparknote"></p>
    </div></div>
    ${licence === 'topps' || (!kv.length && auth.user)
      ? `<label class="lbl" for="mp" style="display:block;margin-top:14px">Prix estimé (saisi à la main)</label>
         <div class="tools" style="padding-top:4px"><input class="inp" id="mp" inputmode="decimal" placeholder="ex. 2,50" style="width:10em" value="${manual != null ? esc(String(manual).replace('.', ',')) : ''}"><span>€</span></div>`
      : `<p class="lbl" id="kvv" style="margin:14px 0 -6px" hidden></p><div class="kv" id="kv">${kvHtml(kv)}</div>`}
    <h2 style="margin-top:16px">Mes exemplaires</h2>
    ${allLangs.length > 1 ? `<div class="chips" style="padding-top:0">${allLangs.map((l) => `<button class="chip" data-lang="${l}" aria-pressed="${l === lang}">${LANG_LABEL[l] || l.toUpperCase()}</button>`).join('')}</div>` : ''}
    <div id="steps"></div>
    <p class="note" id="tot"></p>
    ${inDecks.length ? `<p class="note">Dans mes decks : ${inDecks.map(({ deck, q }) => `<a href="#/decks/${encodeURIComponent(deck.code)}">${esc(deck.nom)}</a> ×${q}`).join(', ')}<span id="free"></span></p>` : ''}
    ${auth.user ? '' : '<p class="note">Connectez-vous pour enregistrer vos exemplaires.</p>'}
    <button class="btn ghost block" data-close style="margin-top:14px">Fermer</button></div>`);

  // prix de la version affichée (sa ligne de versions est en gras)
  const showPrices = () => {
    const kvEl = node.querySelector('#kv');
    if (!kvEl) return;
    const d = detail(shown);
    kvEl.innerHTML = kvHtml(d.kv.length ? d.kv : []) || '<p class="note">Pas de prix pour cette version.</p>';
    const lab = node.querySelector('#kvv');
    lab.hidden = shown === main.k;
    lab.textContent = `Prix de la version ${card.variants.find((v) => v.k === shown)?.label || ''}`;
  };
  if (shown !== main.k) showPrices();

  const drawSteps = () => {
    node.querySelector('#steps').innerHTML = card.variants.map((v) => {
      const q = getQty(licence, ext, card.id, v.k, lang);
      const p = priceOf(sd, card, v.k);
      const lab = vimg ? `<a class="vl${v.k === shown ? ' on' : ''}" data-show="${esc(v.k)}" role="button" tabindex="0">${esc(v.label)}</a>` : esc(v.label);
      return `<div class="step ${q ? 'has' : ''}"><span>${lab}<small>${v.pn ? `n° ${esc(v.pn)} · ` : ''}${p ? esc(eur(p)) : '—'}${v.main ? ' · principale' : ''}</small></span>
        <button data-v="${esc(v.k)}" data-d="-1" aria-label="Retirer" ${auth.user && q ? '' : 'disabled'}>−</button><output>${q}</output>
        <button data-v="${esc(v.k)}" data-d="1" aria-label="Ajouter" ${auth.user ? '' : 'disabled'}>+</button></div>`;
    }).join('');
    // variantes possédées hors catalogue (import d'une version inconnue)
    const unknown = ownedRows(sd, card.id).filter((r) => r.langue === lang && !card.variants.some((v) => v.k === r.variante));
    node.querySelector('#steps').innerHTML += unknown.map((r) => `<div class="step has"><span>${esc(r.variante || '(sans version)')}<small>version hors catalogue</small></span>
      <button data-v="${esc(r.variante)}" data-d="-1" aria-label="Retirer">−</button><output>${r.quantite}</output><button data-v="${esc(r.variante)}" data-d="1" aria-label="Ajouter">+</button></div>`).join('');
    const rows = ownedRows(sd, card.id);
    const n = rows.reduce((a, r) => a + r.quantite, 0);
    const val = rows.reduce((a, r) => a + r.quantite * priceOf(sd, card, r.variante), 0);
    node.querySelector('#tot').textContent = n
      ? `${n} exemplaire${n > 1 ? 's' : ''} en tout : ${rows.map((r) => `${card.variants.find((v) => v.k === r.variante)?.label || r.variante} ${(LANG_LABEL[r.langue] || r.langue).toUpperCase()} ×${r.quantite}`).join(', ')} · valeur ${eur(val)}`
      : 'Pas encore dans ma collection.';
    const free = node.querySelector('#free');
    if (free) {
      const left = n - inDecks.reduce((a, d) => a + d.q, 0);
      free.textContent = left > 0 ? ` · ${left} libre${left > 1 ? 's' : ''}` : left < 0 ? ` · il en manque ${-left}` : ' · aucun libre';
    }
  };
  drawSteps();

  node.addEventListener('click', (e) => {
    const sh = e.target.closest('[data-show]');
    if (sh) {
      shown = sh.dataset.show;
      node.querySelector('#fcim').innerHTML = thumb({ ...card, img: imgOf(shown) }, 'high');
      showPrices();
      drawSteps();
      return;
    }
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.lang) {
      lang = b.dataset.lang;
      localStorage.setItem(`ctcg-lang-${licence}`, lang);
      node.querySelectorAll('[data-lang]').forEach((x) => x.setAttribute('aria-pressed', x === b));
      drawSteps();
    } else if (b.dataset.v != null && b.dataset.d) {
      addQty(licence, ext, card.id, b.dataset.v, lang, +b.dataset.d);
      drawSteps();
    }
  });
  node.querySelector('#mp')?.addEventListener('change', async (e) => {
    const v = parseFloat(e.target.value.replace(',', '.'));
    try {
      await setPrixManuel(licence, ext, card.id, main.k, isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null);
      toast('Prix enregistré');
    } catch (err) { toast(`Échec : ${err.message}`); }
  });

  const { render } = await import('../app.js');
  openSheet(node, () => render());

  // mini-courbe de prix (variante principale)
  cardHistory(sd, card, main.k).then((h) => {
    if (h.length > 2) {
      node.querySelector('#sparkfig').hidden = false;
      sparkline(node.querySelector('#spark'), h);
      const a = h[0].v, b = h.at(-1).v;
      node.querySelector('#sparknote').textContent = `${pct(((b - a) / a) * 100)} depuis le ${new Date(`${h[0].d}T12:00`).toLocaleDateString('fr-FR')}`;
    } else if (ref) {
      node.querySelector('#sparknote').textContent = `Prix de référence ${eurOr(ref)} · historique en cours de constitution.`;
    }
  }).catch(() => {});
}
