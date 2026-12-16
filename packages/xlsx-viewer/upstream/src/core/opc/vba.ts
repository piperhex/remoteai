// The VBA project of an Office package (`ooxml-core/opc/vba`): where it is, what to trust, and
// package transforms that replace, add or remove it. A subpath of its own, so reading or saving a
// package without macros never downloads it. Project bytes are opaque here and never run.
export * from './vba-content-types';
export {
	inspectVbaPackage,
	mapPackageReader,
	vbaDescriptor,
	zipPackageReader,
	type VbaDescriptor,
	type VbaPackageInfo,
	type VbaPackageReader,
	type VbaSuspicion,
} from './vba-part';
export {
	VbaPackageError,
	type VbaEditLimits,
	type VbaEditOptions,
	type VbaEditNotice,
	type VbaEditNoticeCode,
	type VbaPackageEdit,
	type VbaPackageErrorCode,
} from './vba-edit-plan';
export { planVbaProjectEdit } from './vba-edit';
export {
	applyVbaEditToParts,
	applyVbaEditToZip,
	inspectVbaPackageBytes,
	officePackageExtension,
	preservedOfficeExtension,
	setVbaProjectInPackage,
	type SetVbaProjectOptions,
} from './vba-edit-apply';
export {
	bytesPackageReader,
	changeVbaFirst,
	editVbaInZip,
	vbaProjectPart,
	readVbaForLoad,
	vbaProjectBytes,
	type EditVbaInZipOptions,
	type VbaLoad,
} from './vba-product';
