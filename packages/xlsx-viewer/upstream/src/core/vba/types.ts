/**
 * The plain types of the VBA project model. They name nothing of the codec or the language
 * library, so a product (and its declarations) depends on this area alone.
 */
import type { VbaModuleAttribute } from './source';

/** The Office application a project belongs to: its document modules and Macros dialog rules. */
export type VbaHostProduct = 'excel' | 'word' | 'powerpoint' | 'visio';

/** What a module is, as the VBA editor's Project Explorer groups it. */
export type VbaModuleKind = 'standard' | 'class' | 'document' | 'form';

/** One module of a project. */
export interface VbaModuleInfo {
	readonly name: string;
	readonly kind: VbaModuleKind;
	/** Editor text, without header attributes or Excel's hidden Sub attributes. */
	readonly code: string;
	/** The hidden header attributes, in order (`VB_Name`, `VB_Base`, `VB_PredeclaredId`, ...). */
	readonly attributes: readonly VbaModuleAttribute[];
	/** The project marks the module read-only (MODULEREADONLY). */
	readonly readOnly: boolean;
}

/** A module as a run needs it: its name, kind, header and editor text. */
export interface VbaRunnableModule {
	readonly name: string;
	readonly kind: VbaModuleKind;
	readonly source: string;
}

/** A library or project the project references (Tools > References). */
export interface VbaReferenceInfo {
	/** The reference's name (`VBA`, `Excel`, `stdole`); empty when the record has none. */
	readonly name: string;
	/** A registered type library, another VBA project, an ActiveX control library, or a bare original. */
	readonly kind: 'registered' | 'project' | 'control' | 'original';
	/** Its library identifier as stored. */
	readonly libid: string;
}

/** What the project's protection fields say ([MS-OVBA] 2.3.1.15 to 2.3.1.17). */
export interface VbaProtectionInfo {
	/** Locked for viewing, password protected, or with protection bits set. */
	readonly locked: boolean;
	/** Undefined when the field could not be decoded. */
	readonly passwordProtected?: boolean;
	/** False when the project is locked for viewing. */
	readonly visible?: boolean;
}

/** The project's digital signatures, as the package relates them. */
export interface VbaSignatureInfo {
	readonly signed: boolean;
	/** The signature parts (`xl/vbaProjectSignature.bin`, ...). */
	readonly parts: readonly string[];
}

/** A non-fatal irregularity the codec met while reading the project. */
export interface VbaReadDiagnostic {
	readonly message: string;
}

/** A built-in control persisted on an Office UserForm. Coordinates are
 * relative to its client area, in points. No live object or source code. */
export interface VbaUserFormControlDesign {
	readonly name: string;
	readonly kind:
		| 'Label'
		| 'CommandButton'
		| 'TextBox'
		| 'CheckBox'
		| 'OptionButton'
		| 'ToggleButton'
		| 'ListBox'
		| 'ComboBox'
		| 'SpinButton'
		| 'ScrollBar';
	readonly caption?: string;
	/** Null is the indeterminate state of a three-state control. */
	readonly value?: string | boolean | number | null;
	readonly tag?: string;
	readonly controlTipText?: string;
	readonly tripleState?: boolean;
	readonly enterKeyBehavior?: boolean;
	readonly tabKeyBehavior?: boolean;
	readonly wordWrap?: boolean;
	readonly groupName?: string;
	readonly multiLine?: boolean;
	readonly maxLength?: number;
	/** 0 allows text entry. 2 restricts input to the drop-down list. */
	readonly style?: 0 | 2;
	readonly listRows?: number;
	readonly matchRequired?: boolean;
	readonly matchEntry?: 0 | 1 | 2;
	readonly listStyle?: 0 | 1;
	readonly multiSelect?: 0 | 1 | 2;
	readonly min?: number;
	readonly max?: number;
	readonly smallChange?: number;
	readonly largeChange?: number;
	readonly orientation?: -1 | 0 | 1;
	readonly delay?: number;
	readonly default?: boolean;
	readonly cancel?: boolean;
	/** Omitted for the file format default of true. */
	readonly tabStop?: boolean;
	readonly visible: boolean;
	readonly enabled: boolean;
	readonly tabIndex?: number;
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}

/** Read-only design data. Controls follow persisted site order. */
export interface VbaUserFormDesign {
	readonly name: string;
	readonly caption: string;
	readonly showModal: boolean;
	/** Client area dimensions in points. */
	readonly width: number;
	readonly height: number;
	readonly controls: readonly VbaUserFormControlDesign[];
}
