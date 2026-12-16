/** Excel rejects table names that are not identifiers or that read as cell references. */
export function safeTableName(name: string, index: number): string {
	const valid =
		/^[A-Za-z_\\][A-Za-z0-9_.\\]*$/.test(name) &&
		!/^[A-Za-z]{1,3}\d+$/.test(name) &&
		!/^[RrCc]$/.test(name) &&
		!/^[Rr]\d*[Cc]\d*$/.test(name) &&
		name.length <= 255;
	if (valid) return name;
	const cleaned = name.replace(/[^A-Za-z0-9_.]/g, '_');
	return `Table_${cleaned || index}`;
}
