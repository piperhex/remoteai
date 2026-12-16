// Characters XML 1.0 cannot carry: C0 controls other than tab, line feed and carriage return,
// U+FFFE, U+FFFF and unpaired surrogates (which UTF-8 cannot encode). A part holding one is not
// well-formed, and Office refuses or repairs the file. SpreadsheetML and the document properties
// keep such a character as an `ST_Xstring` escape (`./xstring`); DrawingML and WordprocessingML text
// have no escape, and Office drops the character there.

export { hasNonXml, stripNonXml } from './lite-node';
