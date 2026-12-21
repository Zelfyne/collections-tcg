// Decks : listes de cartes à jouer, prises dans le catalogue. Ne change pas les quantités de la collection, mais réserve
// les exemplaires : ils ne comptent plus dans les doubles, et un autre deck signale qu'ils sont déjà pris.
import { render } from '../app.js';
import { LICENCES, searchCards } from '../catalogue.js';
import { db, getSetData, cardQty, saveDeck, deleteDeck, decksWith, numCmp } from '../state.js';
import { errFr } from '../store.js';
import { esc, html, thumb, plural, toast } from '../ui.js';
import { bindCards } from './common.js';

// ordre des rubriques ; HORS : cartes qui ne comptent pas dans le deck principal
const ORDER = ['Légende', 'Leader', 'Champ de bataille', 'Unité', 'Personnage', 'Sort', 'Événements', 'Équipement', 'Lieu', 'Rune'];
const HORS = new Set(['Légende', 'Leader', 'Champ de bataille', 'Rune']);
const PLURAL = { Unité: 'Unités', Sort: 'Sorts', Équipement: 'Équipements', Rune: 'Runes', 'Champ de bataille': 'Champs de bataille', Personnage: 'Personnages', Lieu: 'Lieux' };
const E = { edit: false, q: '' };

const slug = (t) => String(t).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'deck';
const catOf = (l) => l.card?.cat || 'Cartes';
const sum = (lines) => lines.reduce((a, l) => a + l.q, 0);
const mainCount = (lines) => sum(lines.filter((l) => !HORS.has(catOf(l))));

/** Lignes du deck avec la carte du catalogue et le nombre d'exemplaires que je possède. */
async function resolve(deck) {
  return Promise.all(deck.cartes.map(async (c) => {
    const sd = await getSetData(deck.licence, c.ext).catch(() => null);
    const card = sd?.byId.get(c.carte) || null;
    return { ...c, sd, card, name: c.nom || card?.name || c.carte, own: card ? cardQty(sd, card.id) : 0 };
  }));
}

export async function viewDecks(code) {
  const deck = code && db.decks.get(code);
  return deck ? viewDeck(deck) : viewList();
}

async function viewList() {
  if (!db.decksOk) {
    return html(`<section><div class="card"><h2>Decks</h2><p class="small">Il reste une étape : exécuter le script des decks dans Supabase (SQL Editor), puis rouvrir l'appli.</p></div></section>`);
  }
  const decks = await Promise.all([...db.decks.values()].sort((a, b) => a.nom.localeCompare(b.nom, 'fr')).map(async (d) => ({ d, lines: await resolve(d) })));
  const lics = Object.keys(LICENCES);
  const node = html(`<section>
    ${decks.map(({ d, lines }) => {
      const first = [...lines].sort((a, b) => (b.ch || 0) - (a.ch || 0) || (catOf(b) === 'Légende') - (catOf(a) === 'Légende')).filter((l) => l.card).slice(0, 3);
      return `<a class="tile" href="#/decks/${encodeURIComponent(d.code)}"><b style="font-size:18px">${esc(d.nom)}</b>
        <span class="cap" style="font-size:14px"><span>${esc(LICENCES[d.licence] || d.licence)} · ${plural(mainCount(lines), 'carte')}</span></span>
        ${first.length ? `<span class="fan">${first.map((l) => `<span>${thumb(l.card)}</span>`).join('')}</span>` : ''}</a>`;
    }).join('') || '<p class="empty">Aucun deck pour le moment.</p>'}
    <div class="card"><h2>Nouveau deck</h2>
      <label class="field-label" for="dn">Nom</label><input type="text" id="dn" maxlength="60" autocomplete="off">
      <label class="field-label" for="dlic">Jeu</label><select class="inp" id="dlic" style="width:100%">${lics.filter((l) => l !== 'topps').map((l) => `<option value="${l}" ${l === 'riftbound' ? 'selected' : ''}>${esc(LICENCES[l])}</option>`).join('')}</select>
      <button class="btn y block" id="dnew" style="margin-top:12px">Créer</button></div>
  </section>`);
  node.querySelector('#dnew').addEventListener('click', () => {
    const nom = node.querySelector('#dn').value.trim();
    if (!nom) return toast('Donnez un nom au deck');
    let code = slug(nom);
    for (let i = 2; db.decks.has(code); i++) code = `${slug(nom)}-${i}`;
    saveDeck({ code, nom, licence: node.querySelector('#dlic').value, cartes: [] });
    E.edit = true;
    E.q = '';
    location.hash = `#/decks/${encodeURIComponent(code)}`;
  });
  return node;
}

async function viewDeck(deck) {
  const lines = await resolve(deck);
  const byCat = new Map();
  for (const l of lines) byCat.set(catOf(l), [...(byCat.get(catOf(l)) || []), l]);
  const rank = (c) => { const i = ORDER.indexOf(c); return i < 0 ? 99 : i; };
  const cats = [...byCat].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0], 'fr'));
  // les runes et énergies de base se saisissent rarement dans la collection : pas d'alerte pour elles
  const lack = (l) => (catOf(l) === 'Rune' ? 0 : Math.max(0, l.q - l.own));
  const missing = lines.reduce((a, l) => a + lack(l), 0);
  // exemplaires que j'ai, mais réservés par d'autres decks
  const others = (ext, carte) => decksWith(deck.licence, ext, carte).filter((x) => x.deck.code !== deck.code);
  const taken = (l) => (catOf(l) === 'Rune' ? 0
    : Math.max(0, Math.min(l.q, l.own) - Math.max(0, l.own - others(l.ext, l.carte).reduce((a, x) => a + x.q, 0))));
  const names = (ext, carte) => others(ext, carte).map((x) => x.deck.nom).join(', ');
  const nTaken = lines.reduce((a, l) => a + taken(l), 0);

  const row = (l) => {
    const key = `${deck.licence}/${l.ext}/${l.carte}`;
    const en = l.card && l.nom && l.nom !== l.card.name ? `${esc(l.card.name)}<br>` : '';
    return `<div class="step has deck"><a class="mini" role="button" tabindex="0" data-card="${esc(key)}" aria-label="${esc(l.name)}">${l.card ? thumb(l.card) : ''}</a>
      <span data-card="${esc(key)}">${esc(l.name)}${l.ch ? ' <em class="tag y">championne choisie</em>' : ''}<small>${en}${esc(l.sd?.name || l.ext)} · n° ${esc(l.card?.num || '?')}${lack(l) ? ` · <b class="down">il en manque ${lack(l)}</b>` : ''}${taken(l) ? ` · <b class="down">${taken(l)} déjà dans ${esc(names(l.ext, l.carte))}</b>` : ''}</small></span>
      ${E.edit ? `<button data-k="${esc(`${l.ext}/${l.carte}`)}" data-d="-1" aria-label="Retirer">−</button><output>${l.q}</output><button data-k="${esc(`${l.ext}/${l.carte}`)}" data-d="1" aria-label="Ajouter">+</button>` : `<output>×${l.q}</output>`}</div>`;
  };
  const node = html(`<section>
    <div class="hero" style="padding-bottom:0"><p class="lbl">Deck · ${esc(LICENCES[deck.licence] || deck.licence)}</p>
      <p class="big">${esc(deck.nom)}</p>
      <p class="chg">${plural(mainCount(lines), 'carte')}${lines.some((l) => HORS.has(catOf(l))) ? ' dans le deck principal' : ''}</p>
      ${lines.length ? `<p class="note">${missing ? `Il vous manque ${plural(missing, 'exemplaire')}.` : 'Vous avez toutes les cartes.'}${nTaken ? ` ${plural(nTaken, 'exemplaire')} déjà pris par un autre deck.` : ''}</p>` : ''}</div>
    <div class="tools"><button class="btn ${E.edit ? 'y' : 'ghost'} block" id="ded">${E.edit ? 'Terminé' : 'Modifier'}</button></div>
    ${E.edit ? `<input type="search" id="dq" placeholder="Ajouter une carte : nom et numéro…" value="${esc(E.q)}" aria-label="Ajouter une carte"><div id="dres"></div>` : ''}
    ${cats.map(([c, ls]) => `<h2>${esc(PLURAL[c] || c)} (${sum(ls)})</h2>${ls.sort((a, b) => (b.ch || 0) - (a.ch || 0) || b.q - a.q || a.ext.localeCompare(b.ext) || numCmp(a.card?.num, b.card?.num)).map(row).join('')}`).join('')
      || (E.edit ? '' : '<p class="empty">Deck vide : appuyez sur « Modifier » pour ajouter des cartes.</p>')}
    ${E.edit ? '<button class="btn danger block" id="ddel" style="margin-top:18px">Supprimer ce deck</button>' : ''}
    <p class="note">Un deck ne change pas les quantités de votre collection. Ses cartes sont réservées : elles ne comptent plus dans les doubles.</p>
  </section>`);
  bindCards(node);

  const change = (ext, carte, d) => {
    const cur = db.decks.get(deck.code) || deck;
    const has = cur.cartes.some((c) => c.ext === ext && c.carte === carte);
    const cartes = (has ? cur.cartes.map((c) => (c.ext === ext && c.carte === carte ? { ...c, q: c.q + d } : c)) : [...cur.cartes, { ext, carte, q: d }]).filter((c) => c.q > 0);
    saveDeck({ ...cur, cartes });
  };
  node.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'ded') { E.edit = !E.edit; E.q = ''; render(); }
    if (b.dataset.k) { const [ext, ...r] = b.dataset.k.split('/'); change(ext, r.join('/'), +b.dataset.d); }
    if (b.id === 'ddel' && confirm(`Supprimer le deck « ${deck.nom} » ? Votre collection ne change pas.`)) {
      try { await deleteDeck(deck.code); E.edit = false; location.hash = '#/decks'; } catch (err) { toast(`Échec : ${errFr(err)}`); }
    }
  });

  const dq = node.querySelector('#dq');
  if (dq) {
    let seq = 0;
    const find = async () => {
      const my = ++seq, box = node.querySelector('#dres');
      if (E.q.trim().length < 3) { box.innerHTML = ''; return; }
      const { hits, total } = await searchCards(E.q, { licence: deck.licence, limit: 15 }).catch(() => ({ hits: [], total: 0 }));
      const rows = await Promise.all(hits.map(async (h) => {
        const sd = await getSetData(h.licence, h.set).catch(() => null);
        const c = sd?.byId.get(h.id);
        return c ? `<div class="step deck"><a class="mini" role="button" tabindex="0" data-card="${esc(`${h.licence}/${h.set}/${h.id}`)}" aria-label="${esc(c.name)}">${thumb(c)}</a>
          <span>${esc(c.name)}<small>${esc(sd.name)} · n° ${esc(c.num)} · j'en ai ${cardQty(sd, c.id)}${others(h.set, c.id).map((x) => ` · ${x.q} dans ${esc(x.deck.nom)}`).join('')}</small></span><button data-k="${esc(`${h.set}/${h.id}`)}" data-d="1" aria-label="Ajouter au deck">+</button></div>` : '';
      }));
      if (my !== seq) return;
      box.innerHTML = rows.join('') + (total > hits.length ? '<p class="note">Précisez la recherche pour voir les autres.</p>' : '') || '<p class="note">Aucune carte trouvée.</p>';
    };
    let t = null;
    dq.addEventListener('input', () => { E.q = dq.value; clearTimeout(t); t = setTimeout(find, 250); });
    if (E.q) await find();
  }
  return node;
}
