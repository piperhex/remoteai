/**
 * The largest extended-properties part (`docProps/app.xml`) a loader reads into its model. A real
 * part is a few kilobytes; even a workbook listing thousands of named ranges in `TitlesOfParts`
 * stays far below this. Nothing a page lays out or prints comes from it, so a larger part is not
 * inflated, decoded or parsed on open or refreshed on save: it is kept byte for byte, and its
 * properties are reported as not read. Without the bound a 92 KB package holding a 48 MB
 * `app.xml` cost every open half a second and half a gigabyte.
 */
export const MAX_PROPERTY_PART_BYTES = 1024 * 1024;

/** Whether a property part of `byteLength` uncompressed bytes is above {@link MAX_PROPERTY_PART_BYTES}. */
export const isOversizedPropertyPart = (byteLength: number): boolean =>
	byteLength > MAX_PROPERTY_PART_BYTES;

/** The load warning for a property part that was not read because it is over the bound. */
export const oversizedPropertyPartWarning = (partName: string): string =>
	`The document properties part ${partName} is larger than ${MAX_PROPERTY_PART_BYTES / 1024 / 1024} MiB; its properties are not read, and the part is saved unchanged.`;
