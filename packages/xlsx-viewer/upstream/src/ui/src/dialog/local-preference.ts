/** A device preference with a session fallback when browser storage is unavailable. */
export function localPreference<T>(key: string, read: (value: unknown) => T) {
	let fallback: { value: T } | undefined;
	return {
		get(): T {
			if (fallback) return fallback.value;
			let value: unknown;
			try {
				value = JSON.parse(globalThis.localStorage?.getItem(key) ?? 'null');
			} catch {
				// Use the default when storage is blocked or contains invalid JSON.
			}
			return read(value);
		},
		set(value: T): void {
			try {
				const storage = globalThis.localStorage;
				if (storage) {
					storage.setItem(key, JSON.stringify(value));
					fallback = undefined;
					return;
				}
			} catch {
				// Keep edits in memory when storage is blocked.
			}
			fallback = { value };
		},
	};
}
