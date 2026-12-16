// Typed load errors of `ooxml-core/xlsx/load`. Each has a stable `code` the UI can switch on (the
// classes are inlined into each subpath bundle, so compare `code` rather than `instanceof` when
// the error may come from another entry point).
export {
	DataIntegrityError,
	IncorrectPasswordError,
	PasswordRequiredError,
	isOoxmlCryptoError,
	type OoxmlCryptoErrorCode,
} from '../../crypto/errors';
export { WorkbookTooLargeError, isWorkbookTooLargeError } from '../read/limits';

export type UnsupportedWorkbookErrorCode = 'xlsb-unsupported';

/**
 * The file is a spreadsheet format this library recognises but does not open. No format is refused
 * today (.xlsb, once refused with `'xlsb-unsupported'`, is read); kept for compatibility.
 */
export class UnsupportedWorkbookError extends Error {
	public readonly code: UnsupportedWorkbookErrorCode;

	public constructor(code: UnsupportedWorkbookErrorCode, message: string) {
		super(message);
		this.name = 'UnsupportedWorkbookError';
		this.code = code;
	}
}
export type { XlsbErrorCode } from '../xlsb/records';
