// Écran Import : choix du fichier, aperçu (lignes reconnues / à vérifier), puis écriture.
import { auth, errFr } from '../store.js';
import { LICENCES } from '../catalogue.js';
import { LANG_LABEL } from '../state.js';
import { esc, eur, int, plural, html, toast } from '../ui.js';
import { parseCSV, detectKind, analyseCollection, analyseSuivies, writeCollection, writeSuivies } from '../import.js';
import { isBackup, analyseBackup, restoreBackup, countByLicence } from '../backup.js';

export async function viewImport() {
  const node = html(`<section>
    <div class="card">
      <h2>Importer un fichier</h2>
      <p class="note">Fichiers reconnus (CSV en UTF-8, séparateur « ; ») :</p>
      <ul class="note imp-help">
        <li><b>ma collection</b> : licence;extension;serie_perso;card_id;numero;nom;rarete;version;langue;quantite;note</li>
        <li><b>mes extensions suivies</b> : licence;extension;nom;source;suivie;note</li>
        <li><b>ma sauvegarde</b> : le fichier .json téléchargé depuis l'écran Compte</li>
      </ul>
      <p class="note">Rien n'est enregistré avant votre validation. Réimporter le même fichier ne crée pas de doublons :
      les quantités du fichier remplacent celles de l'appli.</p>
      <label class="btn y block" style="margin-top:12px">Choisir un fichier…
        <input id="imp-file" type="file" accept=".csv,.txt,.json,text/csv,text/plain,application/json" hidden></label>
    </div>
    <div id="imp-out"></div>
  </section>`);
  const out = node.querySelector('#imp-out');
  if (!auth.user) {
    out.innerHTML = '<div class="card"><p>Connectez-vous d\'abord.</p><a class="btn y block" href="#/compte">Se connecter</a></div>';
    node.querySelector('label.btn').hidden = true;
    return node;
  }
  const input = node.querySelector('#imp-file');
  input.addEventListener('change', async () => {
    const f = input.files[0];
    input.value = '';
    if (!f) return;
    out.innerHTML = `<div class="card"><p>Lecture de <b>${esc(f.name)}</b>…</p><p class="note" id="imp-prog"></p></div>`;
    try {
      const text = await readText(f);
      if (isBackup(text) || /\.json$/i.test(f.name)) {
        out.replaceChildren(previewBackup(f.name, analyseBackup(text)));
        return;
      }
      const csv = parseCSV(text);
      const kind = detectKind(csv.head);
      if (!kind) {
        out.innerHTML = `<div class="card"><b>Format non reconnu</b><p class="note">Colonnes trouvées : ${esc(csv.head.join(' ; ') || '(aucune)')}.
          Il faut au moins <i>card_id</i> et <i>quantite</i> (collection) ou <i>extension</i> et <i>suivie</i> (extensions suivies).</p></div>`;
        return;
      }
      if (kind === 'collection') {
        const prog = out.querySelector('#imp-prog');
        const a = await analyseCollection(csv.rows, (n, t) => { prog.textContent = `${n} / ${t} lignes analysées…`; });
        out.replaceChildren(previewCollection(f.name, a, csv.head));
      } else {
        out.replaceChildren(previewSuivies(f.name, await analyseSuivies(csv.rows), csv.head));
      }
    } catch (e) {
      console.error(e);
      out.innerHTML = `<div class="card"><b>Lecture impossible</b><p class="note">${esc(e.message || e)}</p></div>`;
    }
  });
  return node;
}

/** UTF-8 par défaut ; repli Windows-1252 si le fichier n'est pas de l'UTF-8 valide (export Excel). */
async function readText(file) {
  const buf = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('windows-1252').decode(buf); }
}

function issuesBlock(issues, head) {
  if (!issues.length) return '<p class="note">Toutes les lignes sont reconnues.</p>';
  const groups = new Map();
  for (const i of issues) {
    if (!groups.has(i.kind)) groups.set(i.kind, []);
    groups.get(i.kind).push(i);
  }
  return `<div class="imp-issues">${[...groups].map(([kind, list]) => `<details ${groups.size === 1 || list.length < 15 ? 'open' : ''}>
      <summary><b>${esc(kind)}</b> · ${plural(list.length, 'ligne')}</summary>
      <ul>${list.slice(0, 200).map((i) => `<li><span class="muted">l. ${i.line}</span> ${esc(i.detail)}</li>`).join('')}
      ${list.length > 200 ? `<li class="muted">… et ${int(list.length - 200)} autres (voir le fichier à télécharger)</li>` : ''}</ul></details>`).join('')}
    </div><button class="btn ghost" id="imp-dl" type="button">Télécharger ces lignes (CSV)</button>`;
}

function bindDownload(node, issues, head, name) {
  node.querySelector('#imp-dl')?.addEventListener('click', () => {
    const cols = [...head, 'probleme'];
    const q = (v) => (/[;"\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v);
    const lines = [cols.join(';'), ...issues.map((i) => cols.map((c) => q(c === 'probleme' ? `${i.kind} : ${i.detail}` : (i.row?.[c] ?? ''))).join(';'))];
    const blob = new Blob([`﻿${lines.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name.replace(/\.[^.]*$/, '') + '-a-verifier.csv';
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  });
}

function previewCollection(name, a, head) {
  const off = a.ok.filter((o) => o.offCatalogue);
  const sets = new Map();
  for (const o of a.ok) {
    const k = `${o.licence}/${o.extension}`;
    if (!sets.has(k)) sets.set(k, { licence: o.licence, name: o.setName, perso: o.perso, lines: 0, qty: 0, value: 0 });
    const s = sets.get(k);
    s.lines++;
    s.qty += o.quantite;
    s.value += (o.price || 0) * o.quantite;
  }
  const total = [...sets.values()].reduce((x, s) => x + s.value, 0);
  const qty = a.ok.reduce((x, o) => x + o.quantite, 0);
  const langs = new Map();
  for (const o of a.ok) langs.set(o.langue, (langs.get(o.langue) || 0) + o.quantite);
  const notIssued = a.issues.filter((i) => !/Version non reconnue|origine introuvable/.test(i.kind)).length;
  const byLic = Object.keys(LICENCES).map((l) => [l, [...sets.values()].filter((s) => s.licence === l)]).filter(([, l]) => l.length);

  const node = html(`<div>
    <div class="card">
      <div class="card-head"><h2>Aperçu</h2><span class="pill">${esc(name)}</span></div>
      <div class="kv">
        <div><b>${int(a.read)}</b><span>lignes lues</span></div>
        <div><b>${int(a.ok.length - off.length)}</b><span>reconnues</span></div>
        <div><b>${int(a.issues.length)}</b><span>à vérifier</span></div>
        <div><b>${int(qty)}</b><span>cartes</span></div>
        <div><b>${eur(total)}</b><span>valeur estimée</span></div>
      </div>
      ${a.dups ? `<p class="note">${plural(a.dups, 'ligne')} en double (même carte, version et langue) : quantités additionnées.</p>` : ''}
      <p class="note">Langues : ${[...langs].map(([l, n]) => `${esc(LANG_LABEL[l] || l)} ${int(n)}`).join(' · ')}</p>
      ${a.perso.size ? `<p class="note">${[...a.perso.values()].map((p) => `Série personnelle « ${esc(p.nom)} » : ${int(p.cartes.size)} cartes`).join('<br>')}</p>` : ''}
    </div>
    <div class="card">
      <h2>À vérifier</h2>
      ${issuesBlock(a.issues, head)}
      ${notIssued ? `<p class="note">Les ${plural(notIssued, 'ligne')} à carte, langue ou quantité non reconnue ne seront pas importées :
        corrigez-les dans le fichier puis réimportez-le.</p>` : ''}
      ${off.length ? `<label class="imp-opt"><input type="checkbox" id="imp-off" checked>
        Importer quand même ${off.length > 1 ? `les ${plural(off.length, 'carte')} dont la version n'est pas reconnue` : 'la carte dont la version n\'est pas reconnue'} (sans prix)</label>` : ''}
    </div>
    <div class="card">
      <h2>Par extension</h2>
      ${byLic.map(([l, list]) => `<h3 class="imp-lic">${esc(LICENCES[l])}</h3><table class="imp-tab"><tbody>
        ${list.sort((x, y) => y.value - x.value).map((s) => `<tr><td>${esc(s.name)}${s.perso ? ' <span class="pill">perso</span>' : ''}</td>
          <td class="n">${int(s.qty)}</td><td class="n">${eur(s.value)}</td></tr>`).join('')}</tbody></table>`).join('')}
    </div>
    <div class="card">
      <label class="imp-opt"><input type="checkbox" id="imp-purge">
        Remettre à 0 les cartes de l'appli absentes du fichier (${esc(byLic.map(([l]) => LICENCES[l]).join(', ') || '—')})</label>
      <p class="note">Sans cette case, les cartes déjà saisies dans l'appli et absentes du fichier sont conservées.</p>
      <button class="btn y block" id="imp-go" type="button">Importer</button>
      <p class="note" id="imp-msg"></p>
    </div>
  </div>`);
  bindDownload(node, a.issues, head, name);
  const go = node.querySelector('#imp-go');
  const offBox = node.querySelector('#imp-off');
  const count = () => a.ok.length - (offBox && !offBox.checked ? off.length : 0);
  const label = () => { go.textContent = `Importer ${plural(count(), 'ligne')}`; go.disabled = !count(); };
  offBox?.addEventListener('change', label);
  label();
  go.addEventListener('click', async () => {
    const purge = node.querySelector('#imp-purge').checked;
    if (purge && !confirm('Les cartes absentes du fichier seront remises à 0. Continuer ?')) return;
    const msg = node.querySelector('#imp-msg');
    go.disabled = true;
    msg.textContent = 'Envoi…';
    try {
      const n = await writeCollection(a, { includeOff: !!offBox?.checked, purge }, (d, t) => { msg.textContent = `Envoi : ${int(d)} / ${int(t)}…`; });
      node.replaceChildren(html(`<div class="card"><h2>Import terminé</h2>
        <p>${plural(n, 'ligne')} ${n > 1 ? 'enregistrées' : 'enregistrée'}.</p>
        <p class="note">Pensez à importer aussi vos extensions suivies pour activer le calcul de complétion.</p>
        <a class="btn y block" href="#/accueil">Voir ma collection</a></div>`));
      toast('Collection importée');
    } catch (e) {
      console.error(e);
      msg.textContent = `Échec : ${errFr(e)}. Rien n'est perdu : vous pouvez relancer l'import.`;
      go.disabled = false;
    }
  });
  return node;
}

function previewSuivies(name, a, head) {
  const node = html(`<div>
    <div class="card">
      <div class="card-head"><h2>Aperçu</h2><span class="pill">${esc(name)}</span></div>
      <div class="kv">
        <div><b>${int(a.read)}</b><span>lignes lues</span></div>
        <div><b>${int(a.ok.filter((o) => o.suivie).length)}</b><span>suivies</span></div>
        <div><b>${int(a.ok.filter((o) => !o.suivie).length)}</b><span>non suivies</span></div>
      </div>
      <table class="imp-tab"><tbody>${a.ok.map((o) => `<tr><td>${esc(o.nom)}
        <small class="muted">${esc(LICENCES[o.licence])} · ${esc(o.extension)}${o.known ? '' : ' · hors catalogue'}</small></td>
        <td class="n">${o.suivie ? `<span class="pill ok">suivie · ${o.mode === 'master' ? 'master set' : 'base'}</span>` : '<span class="pill">non</span>'}</td></tr>`).join('')}
      </tbody></table>
    </div>
    ${a.issues.length ? `<div class="card"><h2>À vérifier</h2>${issuesBlock(a.issues, head)}</div>` : ''}
    <div class="card">
      <p class="note">Le mode (base ou master set) d'une extension déjà suivie dans l'appli est conservé ; il se règle ensuite dans l'extension.</p>
      <button class="btn y block" id="imp-go" type="button" ${a.ok.length ? '' : 'disabled'}>Importer ${plural(a.ok.length, 'extension')}</button>
      <p class="note" id="imp-msg"></p>
    </div>
  </div>`);
  bindDownload(node, a.issues, head, name);
  const go = node.querySelector('#imp-go');
  go.addEventListener('click', async () => {
    const msg = node.querySelector('#imp-msg');
    go.disabled = true;
    msg.textContent = 'Envoi…';
    try {
      const n = await writeSuivies(a);
      node.replaceChildren(html(`<div class="card"><h2>Import terminé</h2><p>${plural(n, 'extension')} ${n > 1 ? 'enregistrées' : 'enregistrée'}.</p>
        <a class="btn y block" href="#/completer">Voir ce qu'il me manque</a></div>`));
      toast('Extensions suivies importées');
    } catch (e) {
      console.error(e);
      msg.textContent = `Échec : ${errFr(e)}`;
      go.disabled = false;
    }
  });
  return node;
}

function previewBackup(name, a) {
  const d = a.data;
  const bad = Object.values(a.bad).reduce((x, n) => x + n, 0);
  const node = html(`<div>
    <div class="card">
      <div class="card-head"><h2>Sauvegarde</h2><span class="pill">${esc(name)}</span></div>
      ${a.date ? `<p class="note">Faite le ${esc(new Date(a.date).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}.</p>` : ''}
      <div class="kv">
        <div><b>${int(a.cards)}</b><span>cartes</span></div>
        <div><b>${int(d.possessions.length)}</b><span>lignes</span></div>
        <div><b>${int(d.extensions_suivies.length)}</b><span>extensions</span></div>
        <div><b>${int(d.series_perso.length)}</b><span>séries perso</span></div>
        <div><b>${int(d.prix_manuels.length)}</b><span>prix saisis</span></div>
        ${d.decks.length ? `<div><b>${int(d.decks.length)}</b><span>deck${d.decks.length > 1 ? "s" : ""}</span></div>` : ''}
      </div>
      <p class="note">Cartes par licence : ${countByLicence(d.possessions).map(([l, n]) => `${esc(LICENCES[l] || l)} ${int(n)}`).join(' · ')}</p>
      ${bad ? `<p class="note">${plural(bad, 'ligne')} illisible${bad > 1 ? 's' : ''} dans le fichier : ${bad > 1 ? 'elles seront ignorées' : 'elle sera ignorée'}.</p>` : ''}
    </div>
    <div class="card">
      <label class="imp-opt"><input type="checkbox" id="imp-exact">
        Retirer de l'appli ce qui n'est pas dans la sauvegarde (retour exact à cette date)</label>
      <p class="note">Sans cette case, les quantités de la sauvegarde remplacent celles de l'appli et les cartes ajoutées depuis sont conservées.</p>
      <button class="btn y block" id="imp-go" type="button" ${d.possessions.length || d.extensions_suivies.length ? '' : 'disabled'}>Restaurer la sauvegarde</button>
      <p class="note" id="imp-msg"></p>
    </div>
  </div>`);
  const go = node.querySelector('#imp-go');
  go.addEventListener('click', async () => {
    const exact = node.querySelector('#imp-exact').checked;
    if (exact && !confirm('Les cartes et les prix saisis absents de la sauvegarde seront retirés de l\'appli. Continuer ?')) return;
    const msg = node.querySelector('#imp-msg');
    go.disabled = true;
    msg.textContent = 'Envoi…';
    try {
      const n = await restoreBackup(a, { exact }, (step) => { msg.textContent = `Envoi : ${step}…`; });
      node.replaceChildren(html(`<div class="card"><h2>Restauration terminée</h2>
        <p>${plural(n, 'ligne')} ${n > 1 ? 'enregistrées' : 'enregistrée'}.</p>
        <a class="btn y block" href="#/accueil">Voir ma collection</a></div>`));
      toast('Sauvegarde restaurée');
    } catch (e) {
      console.error(e);
      msg.textContent = `Échec : ${errFr(e)}. Rien n'est perdu : vous pouvez relancer la restauration.`;
      go.disabled = false;
    }
  });
  return node;
}
