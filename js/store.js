// Accès à Supabase : connexion par e-mail (lien ou code) et données de ma collection.
// Le client supabase-js est chargé en script classique (js/vendor/…) et expose window.supabase.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'ctcg-auth' },
});

let currentUser = null;
const listeners = new Set();

export const auth = {
  get user() { return currentUser; },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

  /** À appeler au démarrage : lit la session (y compris un lien de connexion dans l'URL). */
  async init() {
    const { data } = await sb.auth.getSession();
    currentUser = data.session?.user || null;
    sb.auth.onAuthStateChange((_event, session) => {
      const before = currentUser?.id;
      currentUser = session?.user || null;
      if (before !== currentUser?.id) listeners.forEach((fn) => fn(currentUser));
    });
    // Nettoie l'URL après un retour de lien magique (#access_token=… ou ?code=…)
    if (/access_token=|error_description=/.test(location.hash) || /[?&]code=/.test(location.search)) {
      history.replaceState(null, '', location.pathname + '#/accueil');
    }
    return currentUser;
  },

  /** Envoie un e-mail contenant un lien de connexion (et un code, si le modèle d'e-mail l'inclut). */
  async sendLink(email) {
    const redirect = location.origin + location.pathname;
    const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirect, shouldCreateUser: true } });
    if (error) throw error;
  },

  /** Connexion avec le code reçu par e-mail (utile dans l'appli installée sur iPhone). */
  async verifyCode(email, code) {
    const { data, error } = await sb.auth.verifyOtp({ email, token: code.trim(), type: 'email' });
    if (error) throw error;
    return data.user;
  },

  async signOut() {
    await sb.auth.signOut();
  },
};

/** Traduit les erreurs Supabase les plus courantes. */
export function errFr(e) {
  const m = String(e?.message || e || '');
  if (/rate limit|only request this after|security purposes/i.test(m)) return 'Trop de demandes rapprochées : patientez une minute avant de redemander un e-mail.';
  if (/expired|invalid/i.test(m) && /otp|token/i.test(m)) return 'Code invalide ou expiré. Redemandez un e-mail.';
  if (/signups not allowed/i.test(m)) return 'Les inscriptions sont fermées pour cette adresse.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Pas de connexion réseau.';
  if (/schema cache|does not exist/i.test(m)) return 'La base n’est pas encore initialisée (script SQL à exécuter).';
  return m || 'Erreur inconnue';
}
