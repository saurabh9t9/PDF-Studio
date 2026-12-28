const DB_NAME = 'pdf-studio-workspace';
const DB_VERSION = 2;
const SNAPSHOT_STORE = 'snapshots';
const DOCUMENT_STORE = 'documents';
const WORKS_STORE = 'works';
const CURRENT_KEY = 'current';

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is not available in this environment.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
        db.createObjectStore(SNAPSHOT_STORE);
      }
      if (!db.objectStoreNames.contains(DOCUMENT_STORE)) {
        db.createObjectStore(DOCUMENT_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(WORKS_STORE)) {
        db.createObjectStore(WORKS_STORE, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function toUint8Array(value) {
  if (!value) return undefined;
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  return new Uint8Array(value);
}

function runTx(db, storeNames, mode, fn) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeNames, mode);
    let result;
    try {
      result = fn(transaction);
    } catch (err) {
      db.close();
      reject(err);
      return;
    }
    transaction.oncomplete = () => {
      db.close();
      resolve(typeof result === 'function' ? result() : result);
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
    transaction.onabort = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

export function changedDocumentSources(documents, persistedSources = new Map()) {
  if (!Array.isArray(documents)) return [];
  return documents.filter(document => {
    const previous = persistedSources.get(document.id);
    if (!previous) return true;
    return previous.bytes !== document.bytes || previous.originalDocxBytes !== document.originalDocxBytes;
  });
}

export async function saveDocumentSources(documents) {
  if (!Array.isArray(documents) || !documents.length) return;
  const db = await openDatabase();
  return runTx(db, DOCUMENT_STORE, 'readwrite', tx => {
    const store = tx.objectStore(DOCUMENT_STORE);
    for (const document of documents) {
      const record = {
        id: document.id,
        name: document.name,
        bytes: toUint8Array(document.bytes)
      };
      if (document.originalDocxBytes) {
        record.originalDocxBytes = toUint8Array(document.originalDocxBytes);
      }
      store.put(record);
    }
  });
}

export async function saveWorkspaceSnapshot(snapshot) {
  const db = await openDatabase();
  return runTx(db, SNAPSHOT_STORE, 'readwrite', tx => {
    tx.objectStore(SNAPSHOT_STORE).put({ version: 1, ...snapshot }, CURRENT_KEY);
  });
}

export async function loadWorkspaceSnapshot() {
  const db = await openDatabase();
  return runTx(db, [SNAPSHOT_STORE, DOCUMENT_STORE], 'readonly', tx => {
    const snapshotRequest = tx.objectStore(SNAPSHOT_STORE).get(CURRENT_KEY);
    const documentsRequest = tx.objectStore(DOCUMENT_STORE).getAll();
    return () => {
      const snapshot = snapshotRequest.result;
      if (!snapshot) return null;
      const allDocuments = documentsRequest.result || [];
      const referencedIds = new Set((snapshot.pages || []).map(page => page.sourceId));
      const documents = referencedIds.size
        ? allDocuments.filter(document => referencedIds.has(document.id))
        : allDocuments;
      return { ...snapshot, documents };
    };
  });
}

export async function clearWorkspaceSnapshot() {
  const db = await openDatabase();
  return runTx(db, [SNAPSHOT_STORE, DOCUMENT_STORE], 'readwrite', tx => {
    tx.objectStore(SNAPSHOT_STORE).clear();
    tx.objectStore(DOCUMENT_STORE).clear();
  });
}

// ==================== Works & Drafts Library ====================
function toWorkSummary(record) {
  if (!record) return null;
  return {
    id: record.id,
    title: record.title || 'Untitled work',
    status: record.status === 'saved' ? 'saved' : 'draft',
    mode: record.mode === 'edit' ? 'edit' : 'organize',
    pageCount: Number(record.pageCount) || 0,
    fileCount: Number(record.fileCount) || 0,
    createdAt: Number(record.createdAt) || Date.now(),
    updatedAt: Number(record.updatedAt) || Date.now()
  };
}

export async function saveWorkEntry(entry) {
  if (!entry || !entry.id) throw new Error('Work entry requires an id.');
  const now = Date.now();
  const docs = Array.isArray(entry.documents)
    ? entry.documents.map(doc => {
        const rec = {
          id: doc.id,
          name: doc.name,
          revision: doc.revision || 0,
          bytes: toUint8Array(doc.bytes)
        };
        if (doc.originalDocxBytes) {
          rec.originalDocxBytes = toUint8Array(doc.originalDocxBytes);
        }
        return rec;
      })
    : [];

  const db = await openDatabase();
  return runTx(db, WORKS_STORE, 'readwrite', tx => {
    const store = tx.objectStore(WORKS_STORE);
    const getReq = store.get(entry.id);
    getReq.onsuccess = () => {
      const existing = getReq.result;
      const nextStatus = entry.status || existing?.status || 'draft';
      const record = {
        id: entry.id,
        title: (entry.title || existing?.title || 'Untitled work').trim() || 'Untitled work',
        status: nextStatus === 'saved' ? 'saved' : 'draft',
        mode: entry.mode === 'edit' ? 'edit' : 'organize',
        pageCount: Number(entry.pageCount ?? entry.snapshot?.pages?.length ?? 0),
        fileCount: Number(entry.fileCount ?? docs.length),
        createdAt: existing?.createdAt || entry.createdAt || now,
        updatedAt: now,
        snapshot: entry.snapshot || existing?.snapshot || null,
        documents: docs.length ? docs : (existing?.documents || [])
      };
      store.put(record);
    };
    return () => toWorkSummary({
      id: entry.id,
      title: entry.title || 'Untitled work',
      status: entry.status || 'draft',
      mode: entry.mode || 'organize',
      pageCount: Number(entry.pageCount ?? entry.snapshot?.pages?.length ?? 0),
      fileCount: Number(entry.fileCount ?? docs.length),
      createdAt: entry.createdAt || now,
      updatedAt: now
    });
  });
}

export async function listWorkSummaries() {
  const db = await openDatabase();
  return runTx(db, WORKS_STORE, 'readonly', tx => {
    const req = tx.objectStore(WORKS_STORE).getAll();
    return () => (req.result || [])
      .map(toWorkSummary)
      .filter(Boolean)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  });
}

export async function loadWorkEntry(id) {
  if (!id) return null;
  const db = await openDatabase();
  return runTx(db, WORKS_STORE, 'readonly', tx => {
    const req = tx.objectStore(WORKS_STORE).get(id);
    return () => req.result || null;
  });
}

export async function renameWorkEntry(id, nextTitle) {
  if (!id) return null;
  const cleanTitle = String(nextTitle || '').trim();
  if (!cleanTitle) return null;
  const db = await openDatabase();
  return runTx(db, WORKS_STORE, 'readwrite', tx => {
    const store = tx.objectStore(WORKS_STORE);
    const req = store.get(id);
    let updated = null;
    req.onsuccess = () => {
      const existing = req.result;
      if (!existing) return;
      existing.title = cleanTitle;
      existing.updatedAt = Date.now();
      store.put(existing);
      updated = toWorkSummary(existing);
    };
    return () => updated;
  });
}

export async function setWorkStatus(id, status) {
  if (!id) return null;
  const nextStatus = status === 'saved' ? 'saved' : 'draft';
  const db = await openDatabase();
  return runTx(db, WORKS_STORE, 'readwrite', tx => {
    const store = tx.objectStore(WORKS_STORE);
    const req = store.get(id);
    let updated = null;
    req.onsuccess = () => {
      const existing = req.result;
      if (!existing) return;
      existing.status = nextStatus;
      existing.updatedAt = Date.now();
      store.put(existing);
      updated = toWorkSummary(existing);
    };
    return () => updated;
  });
}

export async function deleteWorkEntry(id) {
  if (!id) return;
  const db = await openDatabase();
  return runTx(db, WORKS_STORE, 'readwrite', tx => {
    tx.objectStore(WORKS_STORE).delete(id);
  });
}

export async function clearAllLocalData() {
  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openDatabase();
      await runTx(db, [SNAPSHOT_STORE, DOCUMENT_STORE, WORKS_STORE], 'readwrite', tx => {
        tx.objectStore(SNAPSHOT_STORE).clear();
        tx.objectStore(DOCUMENT_STORE).clear();
        tx.objectStore(WORKS_STORE).clear();
      });
    } catch {
      // Fallback: attempt deleting database outright
      await new Promise(resolve => {
        try {
          const req = indexedDB.deleteDatabase(DB_NAME);
          req.onsuccess = () => resolve();
          req.onerror = () => resolve();
          req.onblocked = () => resolve();
        } catch {
          resolve();
        }
      });
    }
  }
  try {
    const keys = [
      'pdf-studio-favorites-v1',
      'pdf-studio-recents-v1',
      'pdf-studio-pipeline-presets-v1',
      'pdf-studio-theme'
    ];
    for (const k of keys) window.localStorage.removeItem(k);
  } catch {
    // Ignore storage access errors
  }
}
