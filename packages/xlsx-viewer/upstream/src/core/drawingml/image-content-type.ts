export function imageContentType(partName: string): string {
	const extension = partName.split('.').pop()?.toLowerCase();
	const known: Record<string, string> = {
		png: 'image/png',
		jpg: 'image/jpeg',
		jpeg: 'image/jpeg',
		gif: 'image/gif',
		bmp: 'image/bmp',
		svg: 'image/svg+xml',
		tif: 'image/tiff',
		tiff: 'image/tiff',
		emf: 'image/x-emf',
		wmf: 'image/x-wmf',
	};
	return (extension && known[extension]) || 'application/octet-stream';
}

export function isEmfPicture(partName: string, contentType = ''): boolean {
	return (
		/^(?:image\/(?:x-)?emf|application\/x-emf)$/i.test(contentType) || /\.emf$/i.test(partName)
	);
}

export function isMetafilePicture(partName: string, contentType = ''): boolean {
	return (
		isEmfPicture(partName, contentType) ||
		/^(?:image\/(?:x-)?wmf|application\/x-wmf)$/i.test(contentType) ||
		/\.wmf$/i.test(partName)
	);
}
