/** The editor for a native Office file name. The package itself determines macro policy. */
export function officePackageKind(name: string): 'docx' | 'xlsx' | 'pptx' | 'vsdx' | undefined {
	const extension = /\.([a-z0-9]+)$/iu.exec(name)?.[1]?.toLowerCase();
	if (!extension) return undefined;
	if (/^do[ct][xm]$/u.test(extension)) return 'docx';
	if (/^xl(?:[st][xm]|am)$/u.test(extension)) return 'xlsx';
	if (/^(?:pp[ts][xm]|pot[xm]|ppam)$/u.test(extension)) return 'pptx';
	if (/^vs[dt][xm]$/u.test(extension)) return 'vsdx';
	return undefined;
}
