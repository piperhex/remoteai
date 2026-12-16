/**
 * The words VBA reserves ([MS-VBAL] 3.3.5.2): statement and marker keywords, operators, special
 * forms, type names, literals and reserved names. A macro or module may not be called one of these.
 * Lower-cased; compare a lower-cased name.
 *
 * @module vba/reserved
 */
export const VBA_RESERVED_WORDS: ReadonlySet<string> = new Set(
	`Call Case Close Const Declare DefBool DefByte DefCur DefDate DefDbl DefDec DefInt DefLng
	DefLngLng DefLngPtr DefObj DefSng DefStr DefVar Dim Do Else ElseIf End EndIf Enum Erase Event Exit
	For Friend Function Get Global GoSub GoTo If Implements Input Let Lock Loop LSet Next On Open
	Option Print Private Public Put RaiseEvent ReDim Resume Return RSet Seek Select Set Static Stop
	Sub Type Unlock Wend While With Write Any As ByRef ByVal Each In New Shared Until WithEvents
	Optional ParamArray Preserve Spc Tab Then To AddressOf And Eqv Imp Is Like Mod Not Or TypeOf Xor
	Array Circle InputB LBound Scale UBound Boolean Byte Currency Date Decimal Double Integer Long
	LongLong LongPtr Single String Variant True False Nothing Empty Null Abs CBool CByte CCur CDate
	CDbl CDec CInt CLng CLngLng CLngPtr CSng CStr CVar CVErr Debug DoEvents Fix Int Len LenB Me PSet
	Sgn Attribute CDecl LineInput Rem`
		.toLowerCase()
		.split(/\s+/),
);

/** True when `name` is one of VBA's reserved words (any case). */
export function isVbaReservedWord(name: string): boolean {
	return VBA_RESERVED_WORDS.has(name.toLowerCase());
}
