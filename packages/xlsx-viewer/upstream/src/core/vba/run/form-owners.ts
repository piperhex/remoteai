import type { VbaLoadRequest } from './protocol';

/** Both ends derive the allowed objects from the project they loaded. Never
 * guess which document owns an id or name used by more than one binding. */
export function formOwners(request: VbaLoadRequest): ReadonlyMap<string, string> {
	const docs = new Map<string, string | null>();
	for (const m of request.modules) {
		const key = m.name.toLowerCase();
		docs.set(key, m.kind === 'document' && !docs.has(key) ? m.name : null);
	}
	const ids = new Set<string>();
	const names = new Set<string>();
	const duplicate = new Set<string>();
	for (const { module, object } of request.documentObjects) {
		const key = module.toLowerCase();
		if (names.has(key)) docs.set(key, null);
		names.add(key);
		if (object.id && ids.has(object.id)) duplicate.add(object.id);
		if (object.id) ids.add(object.id);
	}
	const forms = new Map<string, string>();
	for (const { module, object } of request.documentObjects) {
		const name = docs.get(module.toLowerCase());
		if (name && object.id && object.class === 'UserForm' && !duplicate.has(object.id))
			forms.set(name, object.id);
	}
	return forms;
}
