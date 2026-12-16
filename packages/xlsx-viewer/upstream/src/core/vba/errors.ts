/**
 * The one error the VBA project model throws: a code a product can branch on and translate, and
 * an English message that says what was refused.
 */

/**
 * Why an operation was refused:
 * - `locked`: the project is locked for viewing or password protected, so it cannot be changed;
 * - `invalid-name`: a module name VBA does not accept (see `checkVbaModuleName`);
 * - `unknown-module`: no module has that name;
 * - `unsupported-module`: the operation does not apply to that kind of module (adding a form,
 *   removing or renaming a document module);
 * - `read-only-module`: the project marks the module read-only;
 * - `unencodable-text`: the code holds a character the project's code page cannot store;
 * - `invalid-code`: the code would change what the module is (an `Attribute VB_Name` line);
 * - `limit-exceeded`: the edit would pass a `VbaModelLimits` bound;
 * - `invalid-argument`: an argument of the wrong type or shape.
 */
export type VbaModelErrorCode =
	| 'locked'
	| 'invalid-name'
	| 'unknown-module'
	| 'unsupported-module'
	| 'read-only-module'
	| 'unencodable-text'
	| 'invalid-code'
	| 'limit-exceeded'
	| 'invalid-argument';

export class VbaModelError extends Error {
	override readonly name = 'VbaModelError';
	constructor(
		readonly code: VbaModelErrorCode,
		message: string,
	) {
		super(message);
	}
}
