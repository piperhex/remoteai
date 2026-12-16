/**
 * VBA's naming rules for modules ([MS-VBAL] 3.3.5): an identifier (a letter, then letters,
 * decimal digits and underscores) of at most 31 characters that is not a reserved word and does
 * not repeat, without regard to case, the name of another module, of the project or of a library
 * the project references ("Name conflicts with existing module, project, or object library").
 */

/** The reserved words of [MS-VBAL] 3.3.5.2, lower-cased. */
const RESERVED: ReadonlySet<string> = new Set(
	`call case close const declare defbool defbyte defcur defdate defdbl defdec defint deflng
	deflnglng deflngptr defobj defsng defstr defvar dim do else elseif end endif enum erase event
	exit for friend function get global gosub goto if implements input let lock loop lset next on
	open option print private public put raiseevent redim resume return rset seek select set static
	stop sub type unlock wend while with write any as byref byval each in new shared until withevents
	optional paramarray preserve spc tab then to addressof and eqv imp is like mod not or typeof xor
	array circle inputb lbound scale ubound boolean byte currency date decimal double integer long
	longlong longptr single string variant true false nothing empty null abs cbool cbyte ccur cdate
	cdbl cdec cint clng clnglng clngptr csng cstr cvar cverr debug doevents fix int len lenb me pset
	sgn attribute cdecl lineinput rem`.split(/\s+/),
);

const IDENTIFIER = /^\p{L}[\p{L}\p{Nd}_]*$/u;
export const MAX_MODULE_NAME_LENGTH = 31;

/** Why a module name is refused. */
export type VbaNameProblem =
	| 'empty'
	| 'too-long'
	| 'invalid-characters'
	| 'reserved'
	| 'duplicate'
	| 'conflicts-with-project'
	| 'conflicts-with-reference';

const MESSAGES: Record<VbaNameProblem, string> = {
	empty: 'A module needs a name.',
	'too-long': `A module name has at most ${MAX_MODULE_NAME_LENGTH} characters.`,
	'invalid-characters':
		'A module name starts with a letter and holds only letters, digits and underscores.',
	reserved: 'A module cannot be named after a VBA keyword.',
	duplicate: 'Name conflicts with existing module, project, or object library.',
	'conflicts-with-project': 'Name conflicts with existing module, project, or object library.',
	'conflicts-with-reference': 'Name conflicts with existing module, project, or object library.',
};

/** The English message a product shows for a name problem (translate by its code). */
export const vbaNameProblemMessage = (problem: VbaNameProblem): string => MESSAGES[problem];

/** Whether `name` is a VBA reserved word, in any case. */
export const isVbaReservedWord = (name: string): boolean => RESERVED.has(name.toLowerCase());

/** The names a new module name must not repeat (compared without case). */
export interface VbaNameScope {
	/** The project's name. */
	readonly project?: string;
	/** The names of the project's modules, the module being renamed excluded. */
	readonly modules?: Iterable<string>;
	/** The names of the libraries and projects it references. */
	readonly references?: Iterable<string>;
}

/** The first problem with `name` as a module name, or undefined when VBA accepts it. */
export function checkVbaModuleName(
	name: string,
	scope: VbaNameScope = {},
): VbaNameProblem | undefined {
	if (name.length === 0) return 'empty';
	if (name.length > MAX_MODULE_NAME_LENGTH) return 'too-long';
	if (!IDENTIFIER.test(name)) return 'invalid-characters';
	if (isVbaReservedWord(name)) return 'reserved';
	const key = name.toLowerCase();
	for (const other of scope.modules ?? []) if (other.toLowerCase() === key) return 'duplicate';
	if (scope.project !== undefined && scope.project.toLowerCase() === key)
		return 'conflicts-with-project';
	for (const other of scope.references ?? [])
		if (other.toLowerCase() === key) return 'conflicts-with-reference';
	return undefined;
}

/**
 * The name the VBA editor gives a new module of `kind`: `Module1`, `Class1`, ... with the first
 * number no module (or the project or a reference) takes.
 */
export function nextVbaModuleName(stem: 'Module' | 'Class', scope: VbaNameScope): string {
	const taken = new Set(
		[...(scope.modules ?? []), ...(scope.references ?? []), scope.project ?? ''].map((name) =>
			name.toLowerCase(),
		),
	);
	// At most `taken.size + 1` candidates can be tried before one is free.
	for (let n = 1; n <= taken.size + 1; n++) {
		const name = `${stem}${n}`;
		if (!taken.has(name.toLowerCase())) return name;
	}
	return `${stem}${taken.size + 2}`;
}
