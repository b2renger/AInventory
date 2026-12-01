import { Item } from '../types';

/**
 * The inventory, kept in this browser's IndexedDB.
 *
 * The bookmark manager used localStorage, which holds about 5 MB. Photos, even
 * resized, would fill that after a few dozen items, so items live in IndexedDB
 * instead. Settings and keys are small and stay in localStorage.
 */

const DB_NAME = 'ainventory';
const STORE = 'items';

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open the local database.'));
  });
  // A failed open must not be remembered, or every later call fails too.
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const request = work(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(request ? request.result : undefined);
        tx.onerror = () => reject(tx.error ?? new Error('Local database error.'));
        tx.onabort = () => reject(tx.error ?? new Error('Local database write was aborted (storage may be full).'));
      }),
  );
}

/** Every item, newest first. */
export async function loadItems(): Promise<Item[]> {
  const items = ((await run<Item[]>('readonly', (store) => store.getAll())) ?? []) as Item[];
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function saveItem(item: Item): Promise<void> {
  await run('readwrite', (store) => store.put(item));
}

export async function saveItems(items: Item[]): Promise<void> {
  await run('readwrite', (store) => {
    for (const item of items) store.put(item);
  });
}

export async function deleteItem(id: string): Promise<void> {
  await run('readwrite', (store) => store.delete(id));
}

export async function clearItems(): Promise<void> {
  await run('readwrite', (store) => store.clear());
}

/**
 * Asks the browser not to evict this site's data when the device runs low on
 * space. Browsers may say no; the app works either way.
 */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
