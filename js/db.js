// Eenvoudige IndexedDB-opslag voor QR-codes. Alles blijft op het apparaat.
(function () {
  'use strict';

  const DB_NAME = 'qrkluis';
  const DB_VERSION = 3;
  const TEMPLATES = 'templates';
  const HISTORY = 'history';
  const HISTORY_MAX = 500;
  const STORE = 'codes';
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: 'id' });
          store.createIndex('updatedAt', 'updatedAt');
        }
        if (!db.objectStoreNames.contains(HISTORY)) {
          db.createObjectStore(HISTORY, { keyPath: 'id' }).createIndex('scannedAt', 'scannedAt');
        }
        if (!db.objectStoreNames.contains(TEMPLATES)) {
          db.createObjectStore(TEMPLATES, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function tx(mode, fn, storeName) {
    return open().then((db) => new Promise((resolve, reject) => {
      const name = storeName || STORE;
      const t = db.transaction(name, mode);
      const store = t.objectStore(name);
      let result;
      let failure = null;
      Promise.resolve(fn(store)).then((r) => { result = r; }, (err) => {
        failure = err;
        try { t.abort(); } catch (e) { /* al afgerond */ }
      });
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(failure || t.error);
      t.onabort = () => reject(failure || t.error);
    }));
  }

  function reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function newId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  const DB = {
    all() {
      return tx('readonly', (s) => reqToPromise(s.getAll()))
        .then((items) => items.sort((a, b) => b.updatedAt - a.updatedAt));
    },
    get(id) {
      return tx('readonly', (s) => reqToPromise(s.get(id)));
    },
    add(data) {
      const now = Date.now();
      const item = {
        id: newId(),
        title: '',
        content: '',
        notes: '',
        kind: 'text',
        source: 'scanned',
        favorite: false,
        createdAt: now,
        ...data,
        updatedAt: now,
      };
      return tx('readwrite', (s) => reqToPromise(s.put(item))).then(() => item);
    },
    update(id, changes) {
      return tx('readwrite', (s) => reqToPromise(s.get(id)).then((item) => {
        if (!item) throw new Error('Niet gevonden');
        const updated = { ...item, ...changes, id, updatedAt: Date.now() };
        return reqToPromise(s.put(updated)).then(() => updated);
      }));
    },
    remove(id) {
      return tx('readwrite', (s) => reqToPromise(s.delete(id)));
    },
    importMany(items) {
      return tx('readwrite', (s) => Promise.all(items.map((i) => reqToPromise(s.put(i))))
        .then(() => items.length));
    },

    // Scangeschiedenis: elke scan wordt automatisch bewaard, los van de kluis.
    history() {
      return tx('readonly', (s) => reqToPromise(s.getAll()), HISTORY)
        .then((items) => items.sort((a, b) => b.scannedAt - a.scannedAt));
    },
    logScan(content, kind, format) {
      const entry = { id: newId(), content, kind, format: format || 'qr', scannedAt: Date.now() };
      return tx('readwrite', (s) => reqToPromise(s.put(entry)).then(() => reqToPromise(s.getAll())).then((all) => {
        if (all.length <= HISTORY_MAX) return;
        all.sort((a, b) => a.scannedAt - b.scannedAt);
        return Promise.all(all.slice(0, all.length - HISTORY_MAX).map((i) => reqToPromise(s.delete(i.id))));
      }), HISTORY).then(() => entry);
    },
    removeHistory(id) {
      return tx('readwrite', (s) => reqToPromise(s.delete(id)), HISTORY);
    },
    // Decoder-sjablonen: hoe een eigen datastructuur gesplitst en benoemd wordt.
    templates() {
      return tx('readonly', (s) => reqToPromise(s.getAll()), TEMPLATES)
        .then((items) => items.sort((a, b) => a.name.localeCompare(b.name, 'nl')));
    },
    saveTemplate(t) {
      const item = { ...t, id: t.id || newId(), updatedAt: Date.now() };
      return tx('readwrite', (s) => reqToPromise(s.put(item)), TEMPLATES).then(() => item);
    },
    removeTemplate(id) {
      return tx('readwrite', (s) => reqToPromise(s.delete(id)), TEMPLATES);
    },
    importTemplates(items) {
      return tx('readwrite', (s) => Promise.all(items.map((i) => reqToPromise(s.put(i)))), TEMPLATES);
    },
    clearHistory() {
      return tx('readwrite', (s) => reqToPromise(s.clear()), HISTORY);
    },
  };

  window.DB = DB;
})();
