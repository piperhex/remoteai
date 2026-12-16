/** Unsigned ZIP integers are encoded little endian. Callers check record boundaries first. */
export function readZipUint16(view: DataView, offset: number): number {
	return view.getUint16(offset, true);
}

export function readZipUint32(view: DataView, offset: number): number {
	return view.getUint32(offset, true);
}
