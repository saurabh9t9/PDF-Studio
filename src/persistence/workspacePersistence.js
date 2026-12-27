const DB_NAME = 'pdf-studio-workspace';
const DB_VERSION = 1;
const SNAPSHOT_STORE = 'snapshots';
const DOCUMENT_STORE = 'documents';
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
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(DOCUMENT_STORE, 'readwrite');
    const store = transaction.objectStore(DOCUMENT_STORE);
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
    transaction.oncomplete = () => {
      db.close();
      resolve();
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

export async function saveWorkspaceSnapshot(snapshot) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(SNAPSHOT_STORE, 'readwrite');
    transaction.objectStore(SNAPSHOT_STORE).put({ version: 1, ...snapshot }, CURRENT_KEY);
    transaction.oncomplete = () => {
      db.close();
      resolve();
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

export async function loadWorkspaceSnapshot() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([SNAPSHOT_STORE, DOCUMENT_STORE], 'readonly');
    const snapshotRequest = transaction.objectStore(SNAPSHOT_STORE).get(CURRENT_KEY);
    const documentsRequest = transaction.objectStore(DOCUMENT_STORE).getAll();
    transaction.oncomplete = () => {
      db.close();
      const snapshot = snapshotRequest.result;
      if (!snapshot) {
        resolve(null);
        return;
      }
      const allDocuments = documentsRequest.result || [];
      const referencedIds = new Set((snapshot.pages || []).map(page => page.sourceId));
      const documents = referencedIds.size
        ? allDocuments.filter(document => referencedIds.has(document.id))
        : allDocuments;
      resolve({ ...snapshot, documents });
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

export async function clearWorkspaceSnapshot() {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([SNAPSHOT_STORE, DOCUMENT_STORE], 'readwrite');
    transaction.objectStore(SNAPSHOT_STORE).clear();
    transaction.objectStore(DOCUMENT_STORE).clear();
    transaction.oncomplete = () => {
      db.close();
      resolve();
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
