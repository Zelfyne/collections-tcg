// Fichiers produits par l'appli : classeur Excel, téléchargement ou partage (téléphone).
export function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  loadXlsx.p ??= new Promise((ok, ko) => {
    const sc = document.createElement('script');
    sc.src = new URL('./vendor/xlsx-js-style-1.2.0.js', import.meta.url).href;
    sc.onload = () => ok(window.XLSX);
    sc.onerror = () => { loadXlsx.p = null; ko(new Error('bibliothèque Excel indisponible hors ligne')); };
    document.head.appendChild(sc);
  });
  return loadXlsx.p;
}

export const today = () => new Date().toLocaleDateString('sv-SE');
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Enregistre un fichier : feuille de partage sur téléphone, téléchargement sinon. Renvoie 'partage' ou 'telecharge'. */
export async function saveFile(data, name, type) {
  const file = new File([data], name, { type });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: name });
      return 'partage';
    } catch (e) {
      // partage annulé par l'utilisateur : on s'arrête là ; partage refusé par le téléphone (type de fichier,
      // ou fichier trop long à préparer : « Permission denied ») : on télécharge le fichier à la place
      if (e?.name === 'AbortError') throw e;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  return 'telecharge';
}
