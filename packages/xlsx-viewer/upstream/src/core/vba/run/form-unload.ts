import { VbaHostError, type VbaHostObjects } from './host-objects';
import type { VbaRunner } from './runner';

// Only the host-created binding can receive a lifecycle operation. No public
// UserForm member or arbitrary host dispatch is involved. objectKey expires
// with the session and never crosses the Worker boundary.
const bindings = new WeakMap<
	object,
	{
		readonly module: string;
		readonly close: (runner: VbaRunner) => boolean;
	}
>();

export function registerFormUnload(
	objects: VbaHostObjects,
	id: string,
	module: string,
	close: (runner: VbaRunner) => boolean,
): () => void {
	const key = objects.objectKey(id);
	if (!key) throw new VbaHostError(424);
	bindings.set(key, { module, close });
	return () => bindings.delete(key);
}

export function unloadForm(
	objects: VbaHostObjects,
	runner: VbaRunner,
	module: string,
	id: string,
): boolean {
	const key = objects.objectKey(id);
	const binding = key && bindings.get(key);
	if (!binding || binding.module !== module) throw new VbaHostError(424);
	return binding.close(runner);
}
