// Calcul de la reconnaissance hors du fil principal : la vidéo reste fluide.
import { readDb, Tracker } from './scan.js';

let tracker = null;
self.onmessage = ({ data: m }) => {
  try {
    if (m.type === 'db') {
      const db = readDb(m.meta, m.buf);
      tracker = new Tracker(db);
      self.postMessage({ type: 'ready', n: db.n });
    } else if (m.type === 'reset') {
      if (tracker) tracker.cells = [];
    } else if (m.type === 'frame' && tracker) {
      const hits = tracker.step({ data: new Uint8ClampedArray(m.data), w: m.w, h: m.h }, m.cells);
      const { cards } = tracker.db;
      self.postMessage({ type: 'hits', id: m.id, hits: hits.map((h) => h && { ...cards[h.k][0], p: h.p, v: h.v, alt: [h.k, ...h.alt].flatMap((k) => cards[k]).slice(1) }) });
    }
  } catch (e) {
    self.postMessage({ type: 'error', message: e.message || String(e) });
  }
};
