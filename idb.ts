import type { VaultNode } from "@/lib/vault/types";

const DB_NAME = "maxvault";
const DB_VERSION = 1;

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function openVaultDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("Storage is not available in this browser."));
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("nodes")) {
          db.createObjectStore("nodes", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("blobs")) {
          db.createObjectStore("blobs");
        }
        if (!db.objectStoreNames.contains("kv")) {
          db.createObjectStore("kv");
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        reject(request.error);
      };
    });
  }
  return dbPromise;
}

export async function loadNodes(): Promise<VaultNode[]> {
  const db = await openVaultDb();
  const tx = db.transaction("nodes", "readonly");
  const rows = await requestToPromise(tx.objectStore("nodes").getAll());
  await transactionDone(tx);
  return rows as VaultNode[];
}

export async function saveNodes(nodes: VaultNode[]): Promise<void> {
  const db = await openVaultDb();
  const tx = db.transaction("nodes", "readwrite");
  const store = tx.objectStore("nodes");
  store.clear();
  for (const node of nodes) store.put(node);
  await transactionDone(tx);
}

export async function putBlob(id: string, data: ArrayBuffer): Promise<void> {
  const db = await openVaultDb();
  const tx = db.transaction("blobs", "readwrite");
  tx.objectStore("blobs").put(data, id);
  await transactionDone(tx);
}

export async function getBlob(id: string): Promise<ArrayBuffer | null> {
  const db = await openVaultDb();
  const tx = db.transaction("blobs", "readonly");
  const data = await requestToPromise(tx.objectStore("blobs").get(id));
  await transactionDone(tx);
  return (data as ArrayBuffer | undefined) ?? null;
}

export async function deleteBlobs(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await openVaultDb();
  const tx = db.transaction("blobs", "readwrite");
  const store = tx.objectStore("blobs");
  for (const id of ids) store.delete(id);
  await transactionDone(tx);
}

export async function kvGet<T>(key: string): Promise<T | null> {
  const db = await openVaultDb();
  const tx = db.transaction("kv", "readonly");
  const value = await requestToPromise(tx.objectStore("kv").get(key));
  await transactionDone(tx);
  return (value as T | undefined) ?? null;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const db = await openVaultDb();
  const tx = db.transaction("kv", "readwrite");
  tx.objectStore("kv").put(value, key);
  await transactionDone(tx);
}
