import { recoveryStoreOf, type DocumentStorage } from 'ooxml-core/embedding';

export interface RecoveryEntry {
	name: string;
	savedAt: number;
	bytes: Uint8Array;
	requiresCopy?: boolean;
}

export interface RecoveryStore {
	get(name: string): Promise<RecoveryEntry | undefined>;
	put(entry: RecoveryEntry): Promise<void>;
	delete(name: string): Promise<void>;
	/** Compare and write in a single transaction where the backing store supports it. */
	replace?(name: string, expected?: RecoveryEntry, next?: RecoveryEntry): Promise<boolean>;
}

type RecoveryVersion = Pick<RecoveryEntry, 'bytes' | 'savedAt'>;

export function sameRecoveryVersion(
	current: RecoveryVersion | undefined,
	expected: RecoveryVersion | undefined,
): boolean {
	if (!current || !expected) return current === expected;
	return (
		current.savedAt === expected.savedAt &&
		current.bytes.byteLength === expected.bytes.byteLength &&
		current.bytes.every((value, index) => expected.bytes[index] === value)
	);
}

/** A filename alone cannot identify a recovery copy. Only overwrite or clear the version
 * this editor wrote or restored. Keep for later leaves an unrelated version untouched. */
export class RecoverySlot {
	#owned: RecoveryEntry | undefined;

	accept(entry: RecoveryEntry): void {
		this.#owned = entry;
	}

	async replace(store: RecoveryStore, name: string, next?: RecoveryEntry): Promise<boolean> {
		const expected = this.#owned;
		if ((!next && !expected) || (expected && name !== expected.name)) return false;
		if (next && expected?.requiresCopy) next = { ...next, requiresCopy: true };
		if (!(await replaceRecovery(store, name, expected, next))) return false;
		this.#owned = next;
		return true;
	}
}

export async function replaceRecovery(
	store: RecoveryStore,
	name: string,
	expected?: RecoveryEntry,
	next?: RecoveryEntry,
): Promise<boolean> {
	if (store.replace) return store.replace(name, expected, next);
	if (!sameRecoveryVersion(await store.get(name), expected)) return false;
	if (next) await store.put(next);
	else await store.delete(name);
	return true;
}

export function indexedDbRecoveryStore(
	databaseName: string,
	storeName: string,
	factory?: IDBFactory,
): RecoveryStore | undefined {
	let idb: IDBFactory | undefined;
	try {
		idb = factory ?? globalThis.indexedDB;
	} catch {
		return undefined;
	}
	if (!idb) return undefined;
	const storage = idb;
	let opened: Promise<IDBDatabase> | undefined;
	const database = (): Promise<IDBDatabase> => {
		opened ??= new Promise((resolve, reject) => {
			const request = storage.open(databaseName, 1);
			request.onupgradeneeded = () =>
				request.result.createObjectStore(storeName, { keyPath: 'name' });
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		return opened;
	};
	const run = async <T>(
		mode: IDBTransactionMode,
		work: (store: IDBObjectStore) => IDBRequest<T>,
	) => {
		const transaction = (await database()).transaction(storeName, mode);
		const request = work(transaction.objectStore(storeName));
		return new Promise<T>((resolve, reject) => {
			transaction.oncomplete = () => resolve(request.result);
			transaction.onabort = () => reject(transaction.error);
		});
	};
	return {
		get: async (name) => {
			const entry: unknown = await run('readonly', (store) => store.get(name));
			if (
				entry &&
				typeof entry === 'object' &&
				'bytes' in entry &&
				entry.bytes instanceof Uint8Array &&
				'savedAt' in entry &&
				typeof entry.savedAt === 'number' &&
				Number.isFinite(entry.savedAt)
			)
				return {
					name,
					bytes: entry.bytes,
					savedAt: entry.savedAt,
					...('requiresCopy' in entry && entry.requiresCopy === true ? { requiresCopy: true } : {}),
				};
			return undefined;
		},
		put: async (entry) => void (await run('readwrite', (store) => store.put(entry))),
		delete: async (name) => void (await run('readwrite', (store) => store.delete(name))),
		replace: async (name, expected, next) => {
			const transaction = (await database()).transaction(storeName, 'readwrite');
			const store = transaction.objectStore(storeName);
			const request = store.get(name);
			return new Promise<boolean>((resolve, reject) => {
				let accepted = false;
				request.onsuccess = () => {
					const current = request.result as RecoveryEntry | undefined;
					if (current && !(current.bytes instanceof Uint8Array)) return;
					if (!sameRecoveryVersion(current, expected)) return;
					if (next) store.put(next);
					else store.delete(name);
					accepted = true;
				};
				transaction.oncomplete = () => resolve(accepted);
				transaction.onabort = () => reject(transaction.error);
			});
		},
	};
}

export function storageRecoveryStore(
	storage: DocumentStorage | null | undefined,
): RecoveryStore | undefined {
	const recovery = recoveryStoreOf(storage);
	if (!recovery) return undefined;
	const toHost = (entry: RecoveryEntry) => ({
		id: entry.name,
		savedAt: entry.savedAt,
		bytes: entry.bytes,
		...(entry.requiresCopy ? { requiresCopy: true } : {}),
	});
	return {
		get: async (name) => {
			const entry = await recovery.readRecovery(name);
			return (
				entry && {
					name,
					savedAt: entry.savedAt,
					bytes: entry.bytes,
					...(entry.requiresCopy ? { requiresCopy: true } : {}),
				}
			);
		},
		put: (entry) => recovery.writeRecovery(toHost(entry)),
		delete: (name) => recovery.clearRecovery(name),
		...(recovery.replaceRecovery
			? {
					replace: (name: string, expected?: RecoveryEntry, next?: RecoveryEntry) =>
						recovery.replaceRecovery!(name, expected && toHost(expected), next && toHost(next)),
				}
			: {}),
	};
}
