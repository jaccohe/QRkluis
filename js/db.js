// Eenvoudige IndexedDB-opslag voor QR-codes. Alles blijft op het apparaat.
(function () {
  'use strict';

  const DB_NAME = 'qrkluis';
  const DB_VERSION = 1;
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
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function tx(mode, fn) {
    return open().then((db) => new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const store = t.objectStore(STORE);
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
  };

  window.DB = DB;
})();
