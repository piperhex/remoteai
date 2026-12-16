/** Local image types the XML conversion can carry without bringing in other package parts. */
export function isPackageImage(path: string, content: string): boolean {
	return (
		/\.(?:png|jpe?g|gif|bmp|tiff?|emf|wmf|svg)$/i.test(path) &&
		/^image\/(?:png|jpeg|gif|bmp|tiff|x-emf|x-wmf|svg\+xml)$/i.test(content)
	);
}
