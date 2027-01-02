// Files are kept in IndexedDB: localStorage holds only text and only about 5 MB.

export type StoreName = "running" | "outbox";

export function inStore<T>(name: StoreName, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("veya", 2);
    open.onupgradeneeded = () => {
      for (const [store, keyPath] of [["running", "recordId"], ["outbox", "id"]]) if (!open.result.objectStoreNames.contains(store)) open.result.createObjectStore(store, { keyPath });
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      db.onversionchange = () => db.close();
      const tx = db.transaction(name, mode);
      const request = work(tx.objectStore(name));
      tx.oncomplete = () => { db.close(); resolve(request.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}
