// Écran Compte : connexion par e-mail (lien ou code), déconnexion.
import { auth, errFr, sb } from '../store.js';
import { esc, html, int, toast } from '../ui.js';
import { LICENCES } from '../catalogue.js';
import { buildBackup, countByLicence } from '../backup.js';
import { saveFile, today } from '../files.js';

export async function viewCompte() {
  const node = auth.user ? await accountPanel() : loginPanel();
  node.append(updateCard());
  return node;
}

// ---------------------------------------------------------------- mise à jour de l'appli
function lastSave() {
  const d = localStorage.getItem('ctcg-sauvegarde');
  return d ? new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
}

function swVersion() {
  const ctl = navigator.serviceWorker?.controller;
  if (!ctl) return Promise.resolve(null);
  return new Promise((res) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => res(e.data);
    ctl.postMessage('version', [ch.port2]);
    setTimeout(() => res(null), 1500);
  });
}

/** Recharge en vidant la coquille de l'appli en cache (le catalogue et les images restent). */
async function hardReload() {
  for (const k of await caches.keys()) if (k.startsWith('shell-')) await caches.delete(k);
  location.reload();
}

function updateCard() {
  const node = html(`<div class="card">
    <h2>Application</h2>
    <p class="small" id="u-ver">Version installée : …</p>
    <button class="btn y block" id="u-check">Vérifier les mises à jour</button>
    <p class="small" id="u-msg" hidden></p>
    <button class="btn ghost block" id="u-force" style="margin-top:10px">Recharger l'appli</button>
    <p class="note">Vos cartes ne sont pas touchées : elles sont enregistrées dans votre compte.</p>
  </div>`);
  const msg = node.querySelector('#u-msg');
  const say = (t) => { msg.hidden = false; msg.textContent = t; };
  swVersion().then((v) => { node.querySelector('#u-ver').textContent = v ? `Version installée : ${v}` : 'Version installée : inconnue (mode sans cache)'; });
  node.querySelector('#u-force').addEventListener('click', hardReload);
  node.querySelector('#u-check').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    say('Vérification…');
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (!reg) { say('Mises à jour automatiques indisponibles ici : rechargement.'); setTimeout(hardReload, 800); return; }
      const before = await swVersion();
      await reg.update();
      const incoming = reg.installing || reg.waiting;
      if (!incoming) { say(`L'appli est à jour${before ? ` (${before})` : ''}.`); return; }
      say('Nouvelle version trouvée : installation…');
      const done = new Promise((res) => {
        navigator.serviceWorker.addEventListener('controllerchange', res, { once: true });
        setTimeout(res, 15000);
      });
      incoming.postMessage('skipWaiting');
      await done;
      say('Installée : rechargement…');
      location.reload();
    } catch (err) {
      say(`Vérification impossible (${err.message || err}). Essayez « Recharger l'appli ».`);
    } finally {
      btn.disabled = false;
    }
  });
  return node;
}

function loginPanel() {
  const saved = localStorage.getItem('ctcg-email') || '';
  const node = html(`<section>
    <div class="card">
      <h2>Connexion</h2>
      <p class="muted small">Vous recevez un e-mail contenant un lien de connexion et un code.
      Ouvrez le lien sur cet appareil, ou recopiez le code ci-dessous
      (indispensable dans l'appli installée sur iPhone, que le lien n'ouvre pas).</p>
      <form id="f-mail">
        <label class="field-label" for="email">Adresse e-mail</label>
        <input id="email" type="email" autocomplete="email" inputmode="email" required value="${esc(saved)}">
        <div style="margin-top:12px"><button class="btn primary block" type="submit">Recevoir l'e-mail</button></div>
      </form>
      <form id="f-code" hidden>
        <label class="field-label" for="code">Code reçu par e-mail</label>
        <input id="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,10}" maxlength="10" required>
        <div class="tools" style="margin-top:12px;padding:0">
          <button class="btn" type="button" id="b-back">Changer d'adresse</button>
          <button class="btn primary grow" type="submit">Valider</button>
        </div>
      </form>
      <p id="msg" class="small" hidden></p>
    </div>
  </section>`);
  const fMail = node.querySelector('#f-mail');
  const fCode = node.querySelector('#f-code');
  const msg = node.querySelector('#msg');
  const say = (t, bad = false) => { msg.hidden = !t; msg.textContent = t; msg.style.color = bad ? 'var(--bad)' : 'var(--ink-2)'; };

  fMail.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = node.querySelector('#email').value.trim();
    const btn = fMail.querySelector('button');
    btn.disabled = true;
    say('Envoi…');
    try {
      await auth.sendLink(email);
      localStorage.setItem('ctcg-email', email);
      fMail.hidden = true;
      fCode.hidden = false;
      say(`E-mail envoyé à ${email}. Ouvrez le lien, ou saisissez le code.`);
      node.querySelector('#code').focus();
    } catch (err) {
      say(errFr(err), true);
    } finally {
      btn.disabled = false;
    }
  });
  node.querySelector('#b-back').addEventListener('click', () => { fCode.hidden = true; fMail.hidden = false; say(''); });
  fCode.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = fCode.querySelector('button[type=submit]');
    btn.disabled = true;
    try {
      await auth.verifyCode(localStorage.getItem('ctcg-email') || node.querySelector('#email').value.trim(),
        node.querySelector('#code').value);
      toast('Connecté');
      location.hash = '#/accueil';
    } catch (err) {
      say(errFr(err), true);
    } finally {
      btn.disabled = false;
    }
  });
  return node;
}

async function accountPanel() {
  const u = auth.user;
  const node = html(`<section>
    <div class="card">
      <div class="card-head"><h2>Compte</h2><span class="pill ok">connecté</span></div>
      <p class="small">${esc(u.email)}</p>
      <p id="db" class="muted small">Vérification de la base…</p>
      <button class="btn danger" id="b-out">Se déconnecter</button>
    </div>
    <div class="card">
      <h2>Import</h2>
      <p class="small">Importer ma collection ou mes extensions suivies depuis un fichier CSV, ou restaurer une sauvegarde.</p>
      <a class="btn y block" href="#/import">Importer un fichier</a>
    </div>
    <div class="card">
      <h2>Sauvegarde</h2>
      <p class="small">Télécharger toute ma collection dans un fichier : cartes, extensions suivies, séries personnelles, prix saisis à la main et decks.
      Le fichier se restaure depuis « Importer ».</p>
      <button class="btn y block" id="b-save">Télécharger ma sauvegarde</button>
      <p class="note" id="save-msg">${lastSave() ? `Dernière sauvegarde : ${esc(lastSave())}.` : 'Aucune sauvegarde faite depuis cet appareil.'}</p>
    </div>
  </section>`);
  node.querySelector('#b-save').addEventListener('click', async (e) => {
    const b = e.currentTarget, msg = node.querySelector('#save-msg');
    b.disabled = true;
    msg.textContent = 'Lecture de la collection…';
    try {
      const data = await buildBackup();
      const how = await saveFile(JSON.stringify(data), `collections-tcg-sauvegarde-${today()}.json`, 'application/json');
      localStorage.setItem('ctcg-sauvegarde', data.date);
      msg.textContent = `${how === 'partage' ? 'Sauvegarde transmise' : 'Sauvegarde enregistrée dans les téléchargements du téléphone'} : ${int(data.possessions.length)} lignes, ${int(data.possessions.reduce((a, r) => a + r.quantite, 0))} cartes (${countByLicence(data.possessions).map(([l, n]) => `${LICENCES[l] || l} ${int(n)}`).join(', ')}).`;
    } catch (err) {
      msg.textContent = err?.name === 'AbortError' ? 'Sauvegarde annulée.' : `Sauvegarde impossible : ${errFr(err)}`;
    }
    b.disabled = false;
  });
  node.querySelector('#b-out').addEventListener('click', async () => {
    await auth.signOut();
    toast('Déconnecté');
    location.hash = '#/accueil';
  });
  // Vérifie que le schéma SQL a été installé et compte les lignes
  (async () => {
    const db = node.querySelector('#db');
    try {
      const [p, s] = await Promise.all([
        sb.from('possessions').select('id', { count: 'exact', head: true }),
        sb.from('extensions_suivies').select('id', { count: 'exact', head: true }),
      ]);
      if (p.error) throw p.error;
      if (s.error) throw s.error;
      db.textContent = `Base prête : ${p.count ?? 0} ligne(s) de possession, ${s.count ?? 0} extension(s) suivie(s).`;
    } catch (err) {
      db.textContent = errFr(err);
      db.style.color = 'var(--bad)';
    }
  })();
  return node;
}
