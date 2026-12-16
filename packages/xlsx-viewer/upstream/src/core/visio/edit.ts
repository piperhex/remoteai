import { visioDocumentPart } from './vba';
import type { ReproducibleSaveOptions } from '../opc/reproducible';
import { DEFAULTS, fail, VisioPackageError, type VisioPackageLimits } from './package-common';
import { operationStep, withOperationMemory } from './memory-budget';
import { visioXml, related } from './parts';
import {
	registerVisioRecalculationContext,
	visioRecalculationContext,
} from './edit-recalculate-context';
import { openEditablePackage, verifyPageRewrite, writeEditedPackage } from './edit-package';
import { DEFAULT_XML_LIMITS } from '../xml/index';
import { prepareVisioPackageForEditWithPackage } from './package-kind';
import type { VisioPackage } from './package';
import { convertVsdxToTemplate } from './save-template';
import { serializeEditedXml } from './edit-text';
import { masterTemplate, replaceScopedPlainText } from './edit-text-scope';
import { measuresOwnText, refreshTextSizes, type TextSizeTarget } from './edit-text-size';
import { takeDeferredTextSizes } from './edit-text-size-formula';
import { refreshLineJumpCaches } from './edit-line-jump-cache';
import { registerConnectorSpacing } from './edit-connector-spacing';
import { editVsdxDocumentMaster, isVisioDocumentMasterEdit } from './edit-document-master';
import {
	applyInstanceGeometryEdit,
	isGlueTarget,
	isGroupInstanceEdit,
	isInstanceGeometryEdit,
} from './edit-instance-geometry';
import { admitInstanceDeletes } from './edit-instance-delete';
import { groupInstances } from './edit-instance-group';
import { replaceInstanceMaster } from './edit-instance-replace';
import { instanceOrderViews, orderTargetsAreStructural } from './edit-instance-order';
import { assertInstanceLayerUnlocked, pageShapes } from './edit-instance-shape';
import {
	assertGroupMemberLayersUnlocked,
	prepareGroupResizeInstances,
} from './edit-group-resize-instances';
import { attribute } from './sheet';
import { replaceScopedTextRanges } from './edit-text-ranges';
import { insertVisioTextField } from './edit-text-field';
import {
	snapshotVisioEdits,
	isVisioPageEdit,
	type VisioEdit,
	type VisioGeometryEdit,
} from './edit-commands';
import { applyGeometryEdit } from './edit-geometry';
import { rerouteBlockedConnectors } from './edit-connector-follow';
import { obstacleBox } from './edit-connector-obstacles';
import { topShape } from './edit-connector';
import { refuseStencilConnector } from './edit-connector-reroute';
import { isStencilConnector, registerStencilShapes } from './edit-stencil-connector';
import { assertDuplicateScope } from './edit-duplicate-scope';
import { assertGeometryPackageScope } from './edit-scope';
import { emptyMasterMoveProof } from './edit-master-move';
import { editVsdxPages } from './edit-pages';
import { applyFormattingEdit } from './edit-formatting';
import { takeAddedFaceNames } from './edit-formatting-font';
import { isVisioFormatEdit } from './edit-formatting-commands';
import { reorderVisioShape, assertShapeOrderPackageScope } from './edit-shape-order';
import { duplicateVisioShapes } from './edit-duplicate';
import { pasteVisioShapes } from './edit-paste';
import { deleteVisioShapes, type VisioShapeDelete } from './edit-delete';
import { changeVisioShape } from './edit-change-shape';
import { isVisioMetadataEdit } from './edit-metadata-commands';
import { applyMetadataEdit } from './edit-metadata';
import { applyShapeAltText } from './edit-alt-text-scope';
import { editVsdxPicture } from './edit-picture';
import { editVsdxObject } from './edit-chart-object';
import { isVisioObjectEdit } from './edit-chart-object-commands';
import { isVisioGroupEdit } from './edit-group-commands';
import { groupVisioShapes, ungroupVisioShape } from './edit-group';
import { autoSizePageIds, growAutoSizePages } from './edit-page-auto-size';
import { editVsdxPageTheme } from './edit-page-theme';
import { isVisioCommentEdit, type VisioCommentEdit } from './edit-comment-commands';
import { editVsdxComments } from './edit-comments';
import { editVsdxSubprocess } from './edit-subprocess';
import { isVisioDiagramPartEdit } from './edit-diagram-parts-commands';
import { applyContainerEdit, isVisioContainerEdit } from './edit-container-options';
import { applyPictureEdit, isVisioPictureEdit } from './edit-picture-adjust';
import { editPictureRaster } from './edit-picture-raster';
import { insertVisioCallout, insertVisioContainer } from './edit-diagram-parts';
import { applySwimlaneEdit, swimlaneDeleteTargets } from './edit-swimlane-ops';
import { isVisioSwimlaneEdit } from './edit-swimlane-commands';
import { loadCffMasters } from './cff-masters';
import { relateCffMasters, stampCffMasters, unstampCffMasters } from './edit-swimlane-stamp';
import { ensureCffMasters } from './cff-author';
import { editVsdxDataGraphics, isVisioDataGraphicEdit } from './edit-data-graphic';
import { changesDataGraphicValues, refreshDataGraphics } from './edit-data-graphic-refresh';
import { bytesMayHaveDataGraphic, stripDataGraphics } from './edit-data-graphic-guard';
import { setVisioContainerMembers } from './edit-container-members';
import { reconcileVisioContainers } from './edit-container-fit';
import { applyShapeDataEdit } from './edit-shape-data';
import { applyControlEdit, isVisioControlEdit } from './edit-control';
import { applyActionEdit, isVisioActionEdit } from './edit-action';
import { isVisioDataEdit } from './edit-data-commands';
import { editVsdxData } from './edit-data';
import { editVsdxLayers } from './edit-layers';
import { editVsdxLayerProperties } from './edit-layer-properties';
import { editVsdxMasterInstance } from './edit-master-instance';
import { editVsdxMasterDrops, isVisioMasterDrop } from './edit-master-drop';
import { changeStencilShapeToBuiltIn } from './edit-change-shape-builtin';
import { isVisioGuideEdit } from './edit-guide-commands';
import { applyGuideEdit } from './edit-guides';
import { referencedShapeIds } from './edit-shape-references';
export type {
	VisioEdit,
	VisioTextEdit,
	VisioTextRange,
	VisioTextRangesEdit,
	VisioTextFieldInsertEdit,
	VisioTextFieldUpdateEdit,
	VisioGeometryEdit,
	VisioPageInsert,
	VisioPageReorder,
	VisioPageRename,
	VisioPageDelete,
	VisioPageSizeEdit,
	VisioPageSetupEdit,
	VisioPagePropertiesEdit,
	VisioPageAltTextEdit,
	VisioPageDecorationEdit,
	VisioPageSetupEdits,
	VisioScaleUnit,
	VisioPageEdit,
	VisioFormatEdit,
	VisioTextFormatEdit,
	VisioShapeFormatEdit,
	VisioShapeOrderEdit,
	VisioDuplicateShapesEdit,
	VisioPasteShapesEdit,
	VisioGroupEdit,
	VisioDiagramPartEdit,
	VisioInsertContainerEdit,
	VisioInsertCalloutEdit,
	VisioGroupShapesEdit,
	VisioUngroupShapeEdit,
	VisioResizeAnchor,
	VisioChangeShapeEdit,
	VisioChangeShapeTarget,
	VisioMetadataEdit,
	VisioPictureInsertEdit,
	VisioPictureCompressEdit,
	VisioPictureBalanceEdit,
	VisioShapeHyperlinkEdit,
	VisioShapeScreenTipEdit,
	VisioShapeAltTextEdit,
	VisioHyperlinkFields,
	VisioConnectorGlue,
	VisioPageThemeEdit,
	VisioCommentEdit,
	VisioCommentAddEdit,
	VisioCommentUpdateEdit,
	VisioCommentDeleteEdit,
	VisioSubprocessEdit,
	VisioSubprocessSelection,
	VisioShapeDataEdit,
	VisioShapeDataFields,
	VisioShapeDataType,
	VisioDataEdit,
	VisioDataImportEdit,
	VisioDataRefreshEdit,
	VisioDataDeleteEdit,
	VisioDataLinkEdit,
	VisioDataUnlinkEdit,
	VisioAssignLayersEdit,
	VisioLayerPropertiesEdit,
	VisioMasterInstanceEdit,
	VisioStencilMasterDropEdit,
	VisioGuideEdit,
} from './edit-commands';

/**
 * `now` (`ReproducibleSaveOptions`, opc) fixes the time an edit stamps (a data recordset's
 * `TimeRefreshed`); by default the time of the edit, as Visio stamps it. Every ZIP entry is dated
 * 1980-01-01, as Visio writes.
 */
export interface EditVsdxOptions extends Pick<ReproducibleSaveOptions, 'now'> {
	limits?: Partial<VisioPackageLimits>;
	maxEdits?: number;
	maxTextCharacters?: number;
	maxOutputBytes?: number;
	/** Save the edited package as a Visio template (`.vstx` or `.vstm`) instead of a drawing. */
	saveAsTemplate?: boolean;
	/**
	 * Replaces (bytes), adds (bytes, to a drawing without a project) or removes (`null`) the VBA
	 * project after the edits, through the shared `opc/vba` transform: bytes make the file
	 * macro-enabled (`.vsdm`, or `.vstm` with `saveAsTemplate`) and drop the project's signatures,
	 * `null` makes it macro-free. Absent keeps the project byte for byte; it is never run. Each
	 * change is reported as a `VBA_*` diagnostic.
	 */
	vbaProject?: Uint8Array | null;
}
export interface EditVsdxResult {
	bytes: Uint8Array;
	changedParts: readonly string[];
	diagnostics: readonly { code: string; message: string }[];
}
function positive(value: number): number {
	if (!Number.isSafeInteger(value) || value <= 0)
		fail('INVALID_LIMITS', 'Edit limits must be positive safe integers.');
	return value;
}
/** Experimental source-backed atomic text and conservative geometry transaction.
 * Untouched part payloads are byte-preserved; edited XML and ZIP representation are not.
 * A page with Auto Size on (DrawingResizeType 1) grows after shapes leave it.
 */
export async function editVsdx(
	input: Uint8Array | ArrayBuffer,
	edits: readonly VisioEdit[],
	given: EditVsdxOptions = {},
): Promise<EditVsdxResult> {
	if (given.vbaProject !== undefined) {
		// The project changes first (`opc/vba`, loaded here), so removing an undeclared project
		// lets the edits open a drawing they would otherwise refuse.
		const { vbaProject, ...rest } = given;
		const replacement = vbaProject && new Uint8Array(vbaProject);
		return (await import('../opc/vba')).changeVbaFirst(
			input,
			replacement,
			rest.limits ?? {},
			(bytes) => editVsdx(bytes, edits, rest),
			await visioDocumentPart(input, rest.limits),
		);
	}
	// Every package the edit opens, and every read it makes, share one memory budget, which the
	// nested transactions below are given with these options.
	const options = {
		...given,
		limits: withOperationMemory(given.limits, input.byteLength, 'edit'),
	};
	// An edit nested in another (a later transaction of it) gives its memory back once it settles.
	return operationStep(options.limits, () => editVsdxWith(input, edits, options));
}

async function editVsdxWith(
	input: Uint8Array | ArrayBuffer,
	edits: readonly VisioEdit[],
	options: EditVsdxOptions,
): Promise<EditVsdxResult> {
	const clock = {
		deadline: 0,
		autoSize: new Set<string>(),
		textSizes: [] as TextSizeTarget[],
		jumpPages: new Set<string>(),
		jumpSource: undefined as Uint8Array | undefined,
		noDataGraphics: false,
	};
	// Like Visio, saving drops digital signatures (an edit invalidates them) and turns a template
	// into a drawing; the VBA project of a macro-enabled package is kept and never run.
	// Commands and input are copied before the first await: caller mutation cannot change the edit.
	const snapshot = snapshotVisioEdits(
		edits,
		positive(options.maxEdits ?? 1000),
		positive(options.maxTextCharacters ?? 1_000_000),
	);
	const prepared = await prepareVisioPackageForEditWithPackage(
		new Uint8Array(input instanceof Uint8Array ? input : new Uint8Array(input)),
		options.limits,
	);
	const notes = [
		...(prepared.signatureRemoved
			? [
					{
						code: 'SIGNATURE_REMOVED',
						message: 'The edit invalidated the digital signature, so it was removed.',
					},
				]
			: []),
		...(prepared.templateConverted && !options.saveAsTemplate
			? [{ code: 'TEMPLATE_SAVED_AS_DRAWING', message: 'The template was saved as a drawing.' }]
			: []),
	];
	const { saveAsTemplate, ...innerOptions } = options;
	const final = await editWithDeletionsLast(
		prepared.bytes,
		snapshot,
		innerOptions,
		clock,
		prepared.pkg,
	);
	const output = saveAsTemplate
		? {
				...final,
				bytes: await convertVsdxToTemplate(final.bytes, {
					...(options.limits ? { limits: options.limits } : {}),
					...(options.maxOutputBytes !== undefined
						? { maxOutputBytes: options.maxOutputBytes }
						: {}),
				}),
				changedParts: final.changedParts.includes('[Content_Types].xml')
					? final.changedParts
					: [...final.changedParts, '[Content_Types].xml'],
			}
		: final;
	return notes.length ? { ...output, diagnostics: [...notes, ...output.diagnostics] } : output;
}

/**
 * Stencil instances can only be deleted in a transaction of deletions alone. Deletions marked
 * `deferred` (a refresh that updates, draws and removes in one call) run after the other edits as
 * a second transaction; the caller still sees one edit.
 */
async function editWithDeletionsLast(
	input: Uint8Array,
	edits: readonly VisioEdit[],
	options: EditVsdxOptions,
	clock: Parameters<typeof editVsdxTransaction>[3] & object,
	preopened?: VisioPackage,
): Promise<EditVsdxResult> {
	const deferred = edits.filter((edit) => edit.type === 'delete-shape' && edit.deferred);
	if (!deferred.length) return editVisioPrepared(input, edits, options, clock, preopened);
	const rest = edits.filter((edit) => !deferred.includes(edit));
	const first = rest.length
		? await editVsdx(input, rest, options)
		: { bytes: input, changedParts: [], diagnostics: [] };
	const plain = deferred.map((edit): VisioEdit => ({ ...edit, deferred: false }) as VisioEdit);
	const second = await editVsdx(first.bytes, plain, options);
	return {
		bytes: second.bytes,
		changedParts: [...new Set([...first.changedParts, ...second.changedParts])],
		diagnostics: [...first.diagnostics, ...second.diagnostics],
	};
}

async function editVisioPrepared(
	input: Uint8Array,
	edits: readonly VisioEdit[],
	options: EditVsdxOptions,
	clock: Parameters<typeof editVsdxTransaction>[3] & object,
	preopened?: VisioPackage,
): Promise<EditVsdxResult> {
	const limits = { ...DEFAULTS, ...options.limits };
	// Resizing, deleting or copying a shape with a data graphic: the graphic is off while the edit
	// runs and written again for the shape afterwards.
	// Each step below opens packages of its own and keeps none of them.
	const step = <T>(run: () => Promise<T>) => operationStep(options.limits, run);
	const guarded = await step(() =>
		stripDataGraphics(
			input,
			edits,
			limits,
			positive(options.maxOutputBytes ?? limits.maxInputBytes),
			Date.now() + limits.maxRuntimeMs,
			preopened,
		),
	);
	if (guarded) {
		const done = await editVisioPrepared(guarded.bytes, edits, options, clock);
		const restored = guarded.restore.length
			? await step(() =>
					editVsdxDataGraphics(
						done.bytes,
						guarded.restore,
						limits,
						positive(options.maxOutputBytes ?? limits.maxInputBytes),
						Date.now() + limits.maxRuntimeMs,
						() => undefined,
					),
				)
			: done;
		return {
			...done,
			bytes: restored.bytes,
			changedParts: [...new Set([...done.changedParts, ...restored.changedParts])],
		};
	}
	// A new cross-functional flowchart is built from Visio's hidden flowchart masters, which the
	// drawing gets first (and keeps), so the chart's parts can be instances of them.
	const cff = edits.some((edit) => edit.type === 'create-swimlanes')
		? await step(() =>
				ensureCffMasters(
					input,
					limits,
					positive(options.maxOutputBytes ?? limits.maxInputBytes),
					Date.now() + limits.maxRuntimeMs,
					() => undefined,
				),
			)
		: undefined;
	const first = await editVsdxTransaction(
		cff?.bytes ?? input,
		edits,
		options,
		clock,
		cff ? undefined : preopened,
	);
	const edited = cff
		? { ...first, changedParts: [...new Set([...cff.changedParts, ...first.changedParts])] }
		: first;
	// Shapes that size themselves from their text follow it, as far as it can be measured.
	const resized = await step(() =>
		refreshTextSizes(clock.textSizes, edited, options, clock.deadline),
	);
	const result = await step(() =>
		refreshLineJumpCaches(clock.jumpPages, clock.jumpSource, resized, options, clock.deadline),
	);
	const grown = await growAutoSizePages(clock.autoSize, result, options.limits, (bytes, growth) =>
		editVsdxTransaction(bytes, growth, {
			...options,
			limits: { ...options.limits, maxRuntimeMs: Math.max(1, clock.deadline - Date.now()) },
		}),
	);
	// Data graphic callouts follow the Shape Data they show.
	if (clock.noDataGraphics || !edits.some((edit) => changesDataGraphicValues(edit.type)))
		return grown;
	return step(() =>
		refreshDataGraphics(
			grown,
			edits.some((edit) => isVisioDataEdit(edit))
				? 'all'
				: new Set(edits.flatMap((edit) => ('pageId' in edit ? [edit.pageId] : []))),
			limits,
			positive(options.maxOutputBytes ?? limits.maxInputBytes),
			Date.now() + limits.maxRuntimeMs,
		),
	);
}

/** One transaction: what its packages charged is given back once it settles. */
function editVsdxTransaction(
	input: Uint8Array | ArrayBuffer,
	edits: readonly VisioEdit[],
	options: EditVsdxOptions,
	clock?: Parameters<typeof runTransaction>[3],
	preopened?: VisioPackage,
): Promise<EditVsdxResult> {
	return operationStep(options.limits, () =>
		runTransaction(input, edits, options, clock, preopened),
	);
}

async function runTransaction(
	input: Uint8Array | ArrayBuffer,
	edits: readonly VisioEdit[],
	options: EditVsdxOptions,
	clock = {
		deadline: 0,
		autoSize: new Set<string>(),
		textSizes: [] as TextSizeTarget[],
		jumpPages: new Set<string>(),
		jumpSource: undefined as Uint8Array | undefined,
		noDataGraphics: false,
	},
	preopened?: VisioPackage,
): Promise<EditVsdxResult> {
	const limits = { ...DEFAULTS, ...options.limits };
	for (const value of Object.values(limits)) positive(value);
	const maxEdits = positive(options.maxEdits ?? 1000);
	const maxText = positive(options.maxTextCharacters ?? 1_000_000);
	const maxOutput = positive(options.maxOutputBytes ?? limits.maxInputBytes);
	const deadline = Date.now() + limits.maxRuntimeMs;
	clock.deadline = deadline;
	const check = () => {
		if (Date.now() >= deadline) fail('LIMIT_RUNTIME', 'Visio edit deadline exceeded.');
	};
	// Copy commands before the first await: caller mutation cannot change the transaction.
	const allCommands = snapshotVisioEdits(edits, maxEdits, maxText);
	for (const command of allCommands)
		if (
			(command.type === 'set-page-layout' || command.type === 'format-shape') &&
			Object.keys(command).some((key) => /^lineJump|^lineToLine/.test(key))
		)
			clock.jumpPages.add(command.pageId);
	const commands = allCommands.filter((command) => !isVisioPageEdit(command));
	const source = input instanceof Uint8Array ? input : new Uint8Array(input);
	if (source.length > limits.maxInputBytes) fail('LIMIT_INPUT', 'ZIP input exceeds limit.');
	// When `preopened` is passed, `editVsdxWith` already isolated `source` into a private copy.
	const original = preopened ? source : new Uint8Array(source);
	if (clock.jumpPages.size) clock.jumpSource ??= original;
	const subprocess = allCommands.find((command) => command.type === 'create-subprocess');
	if (subprocess) {
		if (allCommands.length !== 1)
			fail('EDIT_MIXED_SUBPROCESS_TRANSACTION', 'A subprocess requires its own transaction.');
		return editVsdxSubprocess(original, subprocess, options);
	}
	const masterEdit = allCommands.find(isVisioDocumentMasterEdit);
	if (masterEdit) {
		if (allCommands.length !== 1)
			fail('EDIT_MIXED_MASTER_TRANSACTION', 'Edit Master requires its own transaction.');
		const opened = await openEditablePackage(original, limits, check, false, preopened);
		return editVsdxDocumentMaster(
			opened.pkg,
			opened.parts,
			opened.pages,
			masterEdit,
			limits,
			maxOutput,
			deadline,
			check,
			(sizes) =>
				editVsdxTransaction(
					original,
					sizes,
					{
						...options,
						limits: { ...options.limits, maxRuntimeMs: Math.max(1, deadline - Date.now()) },
					},
					clock,
				),
		);
	}
	if (allCommands.some(isVisioMasterDrop))
		return editVsdxMasterDrops(
			original,
			allCommands,
			options,
			(bytes, instance, info) =>
				operationStep(options.limits, async () => {
					const opened = await openEditablePackage(bytes, limits, check);
					return editVsdxMasterInstance(
						opened.pkg,
						opened.parts,
						opened.pages,
						instance,
						limits,
						maxOutput,
						deadline,
						check,
						info,
					);
				}),
			(bytes, rest) => editVsdx(bytes, rest, options),
		);
	if (allCommands.some(isVisioDataGraphicEdit)) {
		// The graphic is written first, as a transaction of its own; the other edits follow it.
		const graphic = await operationStep(options.limits, () =>
			editVsdxDataGraphics(
				original,
				allCommands.filter(isVisioDataGraphicEdit),
				limits,
				maxOutput,
				deadline,
				check,
			),
		);
		const rest = allCommands.filter((command) => !isVisioDataGraphicEdit(command));
		if (!rest.length) return graphic;
		const after = await editVsdx(graphic.bytes, rest, options);
		return {
			...after,
			changedParts: [...new Set([...graphic.changedParts, ...after.changedParts])],
		};
	}
	const { pkg, parts, pages } = await openEditablePackage(
		original,
		limits,
		check,
		false,
		preopened,
	);
	const metadataXmlNodes = pkg.xmlNodeCount;
	const pagePaths = new Set(pages.values());
	const builtIn = await changeStencilShapeToBuiltIn(
		original,
		pkg,
		pages,
		allCommands,
		{ limits, maxOutput, deadline, check },
		(bytes, edits) => editVsdx(bytes, edits, options),
	);
	if (builtIn) return builtIn;
	if (allCommands.some(isVisioCommentEdit)) {
		if (!allCommands.every(isVisioCommentEdit))
			fail('EDIT_MIXED_COMMENT_TRANSACTION', 'Comment edits require their own transaction.');
		const comments = allCommands as VisioCommentEdit[];
		return editVsdxComments(pkg, parts, pages, comments, limits, maxOutput, deadline, check);
	}
	if (commands.length === allCommands.length) clock.autoSize = await autoSizePageIds(pkg, commands);
	const picture = allCommands.find((command) => command.type === 'insert-picture');
	if (picture) {
		if (allCommands.length !== 1)
			fail('EDIT_MIXED_PICTURE_TRANSACTION', 'Picture insertion requires its own transaction.');
		return editVsdxPicture(pkg, parts, pages, picture, limits, maxOutput, deadline, check);
	}
	const chartObject = allCommands.find(isVisioObjectEdit);
	if (chartObject) {
		if (allCommands.length !== 1)
			fail('EDIT_MIXED_CHART_TRANSACTION', 'Object insertion requires its own transaction.');
		return editVsdxObject(pkg, parts, pages, chartObject, limits, maxOutput, deadline, check);
	}
	const theme = allCommands.find((command) => command.type === 'set-page-theme');
	if (theme) {
		if (allCommands.length !== 1)
			fail('EDIT_MIXED_THEME_TRANSACTION', 'A page theme edit requires its own transaction.');
		return editVsdxPageTheme(pkg, parts, pages, theme, limits, maxOutput, deadline, check);
	}
	if (allCommands.some(isVisioDataEdit)) {
		if (!allCommands.every(isVisioDataEdit))
			fail('EDIT_MIXED_DATA_TRANSACTION', 'External data edits require their own transaction.');
		return editVsdxData(
			pkg,
			parts,
			pages,
			allCommands.filter(isVisioDataEdit),
			limits,
			maxOutput,
			deadline,
			check,
			options.now,
		);
	}
	const layerFlags = allCommands.filter((command) => command.type === 'set-layer-properties');
	if (layerFlags.length) {
		if (layerFlags.length !== allCommands.length)
			fail('EDIT_MIXED_LAYER_TRANSACTION', 'Layer properties require their own transaction.');
		return editVsdxLayerProperties(
			pkg,
			parts,
			pages,
			layerFlags,
			limits,
			maxOutput,
			deadline,
			check,
		);
	}
	const layers = allCommands.filter((command) => command.type === 'assign-layers');
	if (layers.length) {
		if (layers.length !== allCommands.length)
			fail('EDIT_MIXED_LAYER_TRANSACTION', 'Layer assignment requires its own transaction.');
		return editVsdxLayers(pkg, parts, pages, layers, limits, maxOutput, deadline, check);
	}
	if (commands.length !== allCommands.length) {
		const pageCommands = allCommands.filter(isVisioPageEdit);
		// Fit to Drawing: a page resize and the moves that bring the drawing onto it, as one step.
		// A cross-functional flowchart that outgrows the page does the same with its own edits.
		const fit =
			commands.every((command) => command.type === 'move-shape' || isVisioSwimlaneEdit(command)) &&
			pageCommands.every((command) => command.type === 'set-page-size');
		if (commands.length && !fit)
			fail(
				'EDIT_MIXED_PAGE_TRANSACTION',
				'Page edits and shape edits require separate transactions.',
			);
		if (commands.length) {
			const resized = await editVsdxPages(
				original,
				pkg,
				parts,
				pageCommands,
				limits,
				maxOutput,
				deadline,
				check,
			);
			const moved = await editVsdxTransaction(resized.bytes, commands, {
				...options,
				limits: { ...options.limits, maxRuntimeMs: Math.max(1, deadline - Date.now()) },
			});
			return {
				bytes: moved.bytes,
				changedParts: [...new Set([...resized.changedParts, ...moved.changedParts])],
				diagnostics: [...resized.diagnostics, ...moved.diagnostics],
			};
		}
		return editVsdxPages(
			original,
			pkg,
			parts,
			allCommands.filter(isVisioPageEdit),
			limits,
			maxOutput,
			deadline,
			check,
		);
	}
	const dirty = new Map<string, Element>();
	const changedMedia = new Set<string>();
	const roots = new Map<string, Element>();
	const geometryCommands = commands.filter(
		(command): command is VisioGeometryEdit =>
			command.type !== 'replace-plain-text' &&
			command.type !== 'replace-text-ranges' &&
			command.type !== 'insert-text-field' &&
			command.type !== 'update-text-field' &&
			command.type !== 'reorder-shape' &&
			command.type !== 'duplicate-shapes' &&
			command.type !== 'paste-shapes' &&
			command.type !== 'change-shape' &&
			command.type !== 'insert-picture' &&
			!isVisioObjectEdit(command) &&
			command.type !== 'set-page-theme' &&
			!isVisioMetadataEdit(command) &&
			command.type !== 'set-shape-data' &&
			!isVisioControlEdit(command) &&
			!isVisioActionEdit(command) &&
			!isVisioGroupEdit(command) &&
			!isVisioDiagramPartEdit(command) &&
			!isVisioContainerEdit(command) &&
			!isVisioPictureEdit(command) &&
			!isVisioGuideEdit(command) &&
			!isVisioFormatEdit(command),
	);
	let document: Element | undefined;
	let documentPath: string | undefined;
	// Lane commands also run on charts Visio built, whose frame, lists and lanes are master instances.
	const cffMasters = await loadCffMasters(pkg);
	let masterMovePins = emptyMasterMoveProof();
	const instanceCommands = new Set<VisioGeometryEdit>();
	let instanceDeletes: ReadonlySet<Element> = new Set();
	let groupMembers: Awaited<ReturnType<typeof groupInstances>> = new Map();
	if (
		geometryCommands.length ||
		commands.some(
			(command) =>
				command.type === 'replace-plain-text' ||
				command.type === 'replace-text-ranges' ||
				command.type === 'insert-text-field' ||
				command.type === 'update-text-field' ||
				isVisioFormatEdit(command) ||
				isVisioMetadataEdit(command) ||
				command.type === 'set-shape-data' ||
				isVisioControlEdit(command) ||
				isVisioActionEdit(command) ||
				command.type === 'reorder-shape' ||
				command.type === 'duplicate-shapes' ||
				command.type === 'paste-shapes' ||
				command.type === 'change-shape' ||
				isVisioGroupEdit(command) ||
				isVisioDiagramPartEdit(command) ||
				isVisioContainerEdit(command) ||
				isVisioPictureEdit(command) ||
				isVisioGuideEdit(command),
		)
	) {
		// All pages are indexed before editing: dependencies are never inferred from only the target shape.
		// Only clone when CFF unstamping or shape-order package inspection needs the untouched source DOM.
		const hasAuthoredCff =
			cffMasters.authoredId('frame') !== undefined ||
			cffMasters.authoredId('lane') !== undefined ||
			cffMasters.authoredId('separator') !== undefined ||
			cffMasters.authoredId('swimlane-list') !== undefined ||
			cffMasters.authoredId('phase-list') !== undefined;
		// Masters of a chart Visio built are only read by the lane commands; stamping and unstamping
		// touch only the masters this package wrote. Any other edit of such a drawing works on the
		// parsed page as it does for every other drawing.
		const mustClone =
			hasAuthoredCff ||
			(!cffMasters.empty && commands.some(isVisioSwimlaneEdit)) ||
			commands.some((command) => command.type === 'reorder-shape' || isVisioGroupEdit(command));
		for (const [pageId, path] of pages) {
			const sourceRoot = await visioXml(pkg, path, 'PageContents');
			const root = mustClone
				? (sourceRoot.ownerDocument!.cloneNode(true) as Document).documentElement
				: sourceRoot;
			// The edits below work on the shapes of a flowchart this package built as on any plain
			// shape; they are made instances of the flowchart masters again before the page is saved.
			if (hasAuthoredCff) unstampCffMasters(root, cffMasters);
			roots.set(pageId, root);
		}
		// Formulas too long to parse are scanned for page reads within the size of the package.
		await registerVisioRecalculationContext(
			pkg,
			roots,
			[...parts.values()].reduce((sum, bytes) => sum + bytes.length, 0),
		);
		for (const [pageId] of roots) {
			const ids = new Set(
				geometryCommands
					.filter((command) => command.type === 'create-text-box' && command.pageId === pageId)
					.map((command) => command.shapeId),
			);
			// A text box is never a container, so container lookups elsewhere do not matter.
			if (ids.size) await assertDuplicateScope(pkg, pagePaths, roots, pageId, ids, check, false);
		}
		// Glue and routing read stencil shapes through their masters, resolved before the edits run.
		await registerStencilShapes(roots, masterTemplate(pkg), check);
		// Routed connectors are spaced apart by the page's Layout and Routing settings.
		await registerConnectorSpacing(pkg, roots, check);
		// Stencil shapes that are grouped, or sit in a group that is ungrouped, moved or rotated.
		groupMembers = await groupInstances(pkg, roots, commands, masterTemplate(pkg), check);
		await prepareGroupResizeInstances(roots, geometryCommands, masterTemplate(pkg), check);
		await assertGroupMemberLayersUnlocked(pkg, roots, geometryCommands, check);
		// Said plainly first: the master proofs below would refuse the same edit in formula terms.
		for (const command of geometryCommands)
			if (!command.type.startsWith('create-') && command.type !== 'delete-shape')
				refuseStencilConnector(roots.get(command.pageId), command.shapeId);
		// Stencil instances take their own path: local overrides over the master's formulas.
		// A plain move keeps the proven pin-only path unless a connector is glued to the shape or
		// the shape is an instance of a group master, which that path does not take.
		const instanceMoves = new Set<VisioGeometryEdit>();
		// A stencil connector (Visio's Dynamic connector) is laid out by its own proven writer.
		const connectorCommands = new Set(
			geometryCommands.filter(
				(command) =>
					!command.type.startsWith('create-') &&
					command.type !== 'delete-shape' &&
					roots.has(command.pageId) &&
					isStencilConnector(topShape(roots.get(command.pageId)!, command.shapeId)),
			),
		);
		// Deleting a stencil shape removes it whole; it needs no proof about its master's formulas.
		const removals = geometryCommands.filter((command) => command.type === 'delete-shape');
		// Deleting a swimlane deletes the shapes in it, stencil instances included, in one step.
		instanceDeletes = await admitInstanceDeletes(
			pkg,
			roots,
			[...removals, ...commands.flatMap((command) => swimlaneDeleteTargets(roots, command))],
			masterTemplate(pkg),
			check,
		);
		for (const command of removals)
			if (
				pageShapes(roots.get(command.pageId)!).some(
					(shape) => attribute(shape, 'ID') === command.shapeId && instanceDeletes.has(shape),
				)
			)
				instanceCommands.add(command);
		for (const command of geometryCommands)
			if (!connectorCommands.has(command) && isInstanceGeometryEdit(roots, command)) {
				await assertInstanceLayerUnlocked(
					pkg,
					roots.get(command.pageId),
					command.pageId,
					command.shapeId,
				);
				if (
					command.type !== 'move-shape' ||
					isGlueTarget(roots, command) ||
					isGroupInstanceEdit(roots, command)
				)
					instanceCommands.add(command);
				else instanceMoves.add(command);
			}
		// A local shape on a layer resizes unless one of its layers is locked, as Visio does.
		for (const command of geometryCommands)
			if (
				command.type === 'resize-shape' &&
				!instanceCommands.has(command) &&
				!connectorCommands.has(command)
			)
				await assertInstanceLayerUnlocked(
					pkg,
					roots.get(command.pageId),
					command.pageId,
					command.shapeId,
				);
		const scope = async () => {
			const local = geometryCommands.filter(
				(command) => !instanceCommands.has(command) && !connectorCommands.has(command),
			);
			if (local.length)
				masterMovePins = await assertGeometryPackageScope(pkg, pagePaths, local, check, roots);
		};
		try {
			await scope();
		} catch (error) {
			// When the pin-only proof cannot follow the drawing, stencil moves take the instance path.
			// A spent proof budget is a limit, not something another path may work around.
			if (
				!instanceMoves.size ||
				!(error instanceof VisioPackageError) ||
				error.code !== 'EDIT_UNSUPPORTED_PACKAGE_DEPENDENCY' ||
				/budget/i.test(error.message)
			)
				throw error;
			for (const command of instanceMoves) instanceCommands.add(command);
			await scope();
		}
		documentPath = await related(pkg, '', 'document');
		document = await visioXml(pkg, documentPath!, 'VisioDocument');
	}
	let textChanged = false;
	if (commands.some((command) => command.type === 'reorder-shape' || isVisioGroupEdit(command)))
		await assertShapeOrderPackageScope(
			pkg,
			check,
			await orderTargetsAreStructural(roots, commands, masterTemplate(pkg)),
		);
	let formatChanged = false;
	let orderChanged = false;
	let duplicateChanged = false;
	let pasteChanged = false;
	let outlineChanged = false;
	let metadataChanged = false;
	let groupChanged = false;
	let partChanged = false;
	let shapeDataChanged = false;
	let guideChanged = false;
	const deletions = commands.filter(
		(command): command is VisioShapeDelete => command.type === 'delete-shape',
	);
	const deleteOnly = deletions.length > 0 && deletions.length === commands.length;
	if (deleteOnly)
		for (const pageId of deleteVisioShapes(roots, document!, deletions, check, instanceDeletes))
			dirty.set(pages.get(pageId)!, roots.get(pageId)!);
	const formulaDiagnostics: { code: string; message: string }[] = [];
	// A shape that sizes itself from its text follows it after the transaction.
	const noteTextSize = async (target: { pageId: string; shapeId: string }, root: Element) => {
		if (await measuresOwnText(root, target.shapeId, masterTemplate(pkg), check))
			clock.textSizes.push({ pageId: target.pageId, shapeId: target.shapeId });
	};
	for (const command of deleteOnly ? [] : commands) {
		check();
		const path = pages.get(command.pageId);
		if (!path) fail('EDIT_TARGET_NOT_FOUND', 'Page does not exist.');
		let root = roots.get(command.pageId) ?? dirty.get(path);
		if (!root) {
			const sourceRoot = await visioXml(pkg, path, 'PageContents');
			root = (sourceRoot.ownerDocument!.cloneNode(true) as Document).documentElement;
			roots.set(command.pageId, root);
		}
		if (command.type === 'replace-plain-text' || command.type === 'replace-text-ranges') {
			if (
				await (command.type === 'replace-plain-text'
					? replaceScopedPlainText(
							pkg,
							pagePaths,
							roots,
							document!,
							command,
							check,
							formulaDiagnostics,
						)
					: replaceScopedTextRanges(pkg, pagePaths, roots, document!, command, check))
			) {
				dirty.set(path, root);
				textChanged = true;
				await noteTextSize(command, root);
			}
		} else if (command.type === 'insert-text-field' || command.type === 'update-text-field') {
			if (await insertVisioTextField(pkg, pagePaths, roots, document!, command, check)) {
				dirty.set(path, root);
				textChanged = true;
				await noteTextSize(command, root);
			}
		} else if (isVisioFormatEdit(command)) {
			if (await applyFormattingEdit(pkg, pagePaths, roots, document!, command, check)) {
				dirty.set(path, root);
				// A font the drawing did not list yet was added to its FaceNames.
				if (takeAddedFaceNames(document!)) dirty.set(documentPath!, document!);
				formatChanged = true;
				if (command.type === 'format-text') await noteTextSize(command, root);
			}
		} else if (isVisioMetadataEdit(command)) {
			if (
				command.type === 'set-shape-alt-text'
					? await applyShapeAltText(pkg, pagePaths, roots, command, check)
					: applyMetadataEdit(roots, command, check)
			) {
				dirty.set(path, root);
				metadataChanged = true;
			}
		} else if (command.type === 'set-shape-data') {
			if (applyShapeDataEdit(roots, command, check)) {
				dirty.set(path, root);
				shapeDataChanged = true;
			}
		} else if (isVisioControlEdit(command) || isVisioActionEdit(command)) {
			const changedPages = await (isVisioControlEdit(command)
				? applyControlEdit(roots, command, masterTemplate(pkg), check)
				: applyActionEdit(roots, command, masterTemplate(pkg), check));
			for (const pageId of changedPages) dirty.set(pages.get(pageId)!, roots.get(pageId)!);
		} else if (command.type === 'reorder-shape') {
			const views = await instanceOrderViews(
				pkg,
				command.pageId,
				root,
				command.shapeId,
				masterTemplate(pkg),
				check,
			);
			if (reorderVisioShape(root, document!, command, check, views)) {
				dirty.set(path, root);
				orderChanged = true;
			}
		} else if (command.type === 'change-shape') {
			if (
				'masterId' in command
					? await replaceInstanceMaster(
							pkg,
							parts,
							path,
							root,
							command,
							masterTemplate(pkg),
							limits,
							check,
						)
					: changeVisioShape(roots, document!, command, check)
			) {
				dirty.set(path, root);
				outlineChanged = true;
			}
		} else if (isVisioGroupEdit(command)) {
			if (command.type === 'group-shapes')
				groupVisioShapes(root, document!, command, check, groupMembers);
			else ungroupVisioShape(root, document!, command, check, groupMembers);
			dirty.set(path, root);
			groupChanged = true;
		} else if (isVisioDiagramPartEdit(command)) {
			if (command.type === 'insert-container') {
				insertVisioContainer(root, document!, command, check);
				dirty.set(path, root);
			} else if (command.type === 'set-container-members') {
				setVisioContainerMembers(root, command, check);
				dirty.set(path, root);
			} else if (isVisioSwimlaneEdit(command)) {
				applySwimlaneEdit(roots, document!, command, check, instanceDeletes, cffMasters);
				dirty.set(path, root);
			} else if (command.type === 'reconcile-containers') {
				if (reconcileVisioContainers(roots, document!, command, check)) dirty.set(path, root);
			} else
				for (const pageId of insertVisioCallout(roots, document!, command, check))
					dirty.set(pages.get(pageId)!, roots.get(pageId)!);
			partChanged = true;
		} else if (isVisioContainerEdit(command)) {
			applyContainerEdit(roots, document!, command, check);
			dirty.set(pages.get(command.pageId)!, roots.get(command.pageId)!);
			partChanged = true;
		} else if (isVisioPictureEdit(command)) {
			const edit =
				command.type === 'compress-picture' || command.type === 'auto-balance-picture'
					? await editPictureRaster(pkg, parts, pages, roots, command, check)
					: command;
			if (typeof edit === 'string') changedMedia.add(edit);
			else
				for (const pageId of applyPictureEdit(roots, edit, check))
					dirty.set(pages.get(pageId)!, roots.get(pageId)!);
		} else if (isVisioGuideEdit(command)) {
			applyGuideEdit(
				roots,
				command,
				check,
				await referencedShapeIds(pkg, command.pageId, check, roots),
			);
			dirty.set(path, root);
			guideChanged = true;
		} else if (command.type === 'paste-shapes') {
			for (const pageId of await pasteVisioShapes(
				pkg,
				pagePaths,
				roots,
				document!,
				command,
				check,
				path,
			))
				dirty.set(pages.get(pageId)!, roots.get(pageId)!);
			pasteChanged = true;
		} else if (command.type === 'duplicate-shapes') {
			for (const pageId of await duplicateVisioShapes(
				pkg,
				pagePaths,
				roots,
				document!,
				command,
				check,
			))
				dirty.set(pages.get(pageId)!, roots.get(pageId)!);
			if (command.copies.some(({ newShapeId }) => isStencilConnector(topShape(root, newShapeId))))
				clock.jumpPages.add(command.pageId);
			duplicateChanged = true;
		} else if (
			command.type !== 'insert-picture' &&
			!isVisioObjectEdit(command) &&
			command.type !== 'set-page-theme' &&
			command.type !== 'create-subprocess' &&
			!isVisioCommentEdit(command) &&
			!isVisioDataEdit(command) &&
			command.type !== 'assign-layers' &&
			command.type !== 'set-layer-properties' &&
			!isVisioMasterDrop(command) &&
			!isVisioDataGraphicEdit(command) &&
			!isVisioDocumentMasterEdit(command)
		) {
			// A group may have been created or pasted earlier in this transaction. Its member
			// writes were not visible to the initial package proof; check the current tree too.
			if (command.type === 'resize-shape' && command.anchor) {
				const target = topShape(root, command.shapeId);
				if (attribute(target, 'Type') === 'Group' && !target?.hasAttribute('Master'))
					await assertGeometryPackageScope(pkg, pagePaths, [command], check, roots);
			}
			const mayBlock =
				command.type === 'move-shape' ||
				command.type === 'resize-shape' ||
				command.type === 'rotate-shape' ||
				command.type === 'flip-shape';
			const obstacle = mayBlock ? topShape(root, command.shapeId) : undefined;
			const previous = obstacle && obstacleBox(obstacle);
			const changedPages =
				instanceCommands.has(command) && isInstanceGeometryEdit(roots, command)
					? await applyInstanceGeometryEdit(roots, command, masterTemplate(pkg), check)
					: applyGeometryEdit(roots, document!, command, check, masterMovePins, formulaDiagnostics);
			for (const pageId of changedPages) dirty.set(pages.get(pageId)!, roots.get(pageId)!);
			// A shape moved, resized or turned onto a right-angle connector's path pushes it aside.
			if (changedPages.length && mayBlock)
				for (const pageId of rerouteBlockedConnectors(
					roots,
					command.pageId,
					command.shapeId,
					check,
					previous,
				)) {
					dirty.set(pages.get(pageId)!, roots.get(pageId)!);
					clock.jumpPages.add(pageId);
				}
			// A text height that follows the width (a text box, Resize with Text) is measured again.
			if (command.type === 'resize-shape') await noteTextSize(command, roots.get(command.pageId)!);
		}
	}
	// Cells that measure text kept their caches while geometry was recalculated.
	for (const [pageId, root] of roots)
		for (const shapeId of takeDeferredTextSizes(root)) clock.textSizes.push({ pageId, shapeId });
	// A recalculated cell of the page or document sheet is saved with the part that holds it.
	const sheetParts = visioRecalculationContext(roots)?.sheetParts;
	const sheetRoots = new Map<string, string>();
	for (const [name, part] of Object.entries(sheetParts ?? {}))
		if (part) sheetRoots.set(part.path, name === 'pages' ? 'Pages' : 'VisioDocument');
	for (const name of visioRecalculationContext(roots)?.dirtySheets ?? [])
		if (sheetParts?.[name]) dirty.set(sheetParts[name]!.path, sheetParts[name]!.root);
	let totalBytes = [...parts.values()].reduce((sum, bytes) => sum + bytes.length, 0);
	let nodes = 0;
	for (const [path, root] of [...dirty]) {
		if (!pagePaths.has(path)) continue;
		const used = stampCffMasters(root, cffMasters);
		const related = used.size
			? await relateCffMasters(pkg, parts, path, used, cffMasters)
			: undefined;
		if (related) dirty.set(related.part, related.rels);
	}
	for (const [path, root] of dirty) {
		const serialized = serializeEditedXml(root, limits, check);
		nodes += serialized.nodes;
		if (nodes > limits.maxTotalXmlNodes)
			fail('LIMIT_XML_TOTAL', 'Edited XML node total exceeds limit.');
		totalBytes += serialized.bytes.length - (parts.get(path)?.length ?? 0);
		if (totalBytes > limits.maxTotalBytes)
			fail('LIMIT_TOTAL', 'Edited package total exceeds limit.');
		parts.set(path, serialized.bytes);
	}
	if (edits.some((edit) => changesDataGraphicValues(edit.type))) {
		let mayHave = false;
		for (const pagePath of pages.values()) {
			const pageBytes = parts.get(pagePath);
			if (pageBytes && bytesMayHaveDataGraphic(pageBytes)) {
				mayHave = true;
				break;
			}
		}
		if (!mayHave) clock.noDataGraphics = true;
	}
	check();
	const changedParts = [...dirty.keys(), ...changedMedia];
	if (!changedParts.length && original.length > maxOutput)
		fail('LIMIT_EDIT_OUTPUT', 'Saved package exceeds output limit.');
	const bytes = changedParts.length
		? await writeEditedPackage(parts, maxOutput, deadline, check)
		: original;
	if (changedParts.length) {
		check();
		if (
			limits.maxXmlDepth <= DEFAULT_XML_LIMITS.maxDepth &&
			limits.maxXmlNodes <= DEFAULT_XML_LIMITS.maxNodes &&
			verifyPageRewrite(bytes, parts, pagePaths, dirty, limits, check)
		) {
			if (metadataXmlNodes + nodes > limits.maxTotalXmlNodes)
				fail('LIMIT_XML_TOTAL', 'Edited XML node total exceeds limit.');
		} else {
			// Re-admit structural edits within the remaining transaction time.
			const verified = await openEditablePackage(
				bytes,
				{ ...limits, maxInputBytes: maxOutput, maxRuntimeMs: Math.max(1, deadline - Date.now()) },
				check,
			);
			for (const path of dirty.keys())
				if (!path.endsWith('.rels'))
					await visioXml(verified.pkg, path, sheetRoots.get(path) ?? 'PageContents');
		}
		check();
	}
	return {
		bytes,
		changedParts,
		diagnostics: [
			...formulaDiagnostics,
			...(pasteChanged
				? [
						{
							code: 'edit-paste-experimental',
							message:
								'Captured shape XML was pasted with compatible resources and page context. Clipboard placement and cross-document fidelity are limited to supported cases.',
						},
					]
				: []),
			...(duplicateChanged
				? [
						{
							code: 'edit-duplicate-experimental',
							message:
								'Shape XML was copied and supported pin-dependent caches were recalculated; a stencil shape stays an instance of its master. Native fidelity is limited to tested cases.',
						},
					]
				: []),
			...(dirty.size && textChanged
				? [
						{
							code: 'edit-caches-not-recalculated',
							message:
								'Plain text changed; affected or unknown formula dependencies were refused. Untouched caches were preserved. Native fidelity is limited to tested cases.',
						},
					]
				: []),
			...(dirty.size && deleteOnly
				? [
						{
							code: 'edit-delete-experimental',
							message:
								'Reference-closed shapes were deleted, stencil shapes with their sub-shapes; their masters stay in the document stencil. Connectors glued to a deleted shape were released and keep their place.',
						},
					]
				: []),
			...(dirty.size && geometryCommands.length && !deleteOnly
				? [
						{
							code: 'edit-geometry-experimental',
							message:
								'Supported affected geometry caches were recalculated. Native Visio reopen and rendering fidelity remain unverified.',
						},
					]
				: []),
			...(formatChanged
				? [
						{
							code: 'edit-formatting-experimental',
							message:
								'Text and solid shape formatting was changed without recalculating text layout. Native Visio reopen and rendering fidelity remain unverified.',
						},
					]
				: []),
			...(outlineChanged
				? [
						{
							code: 'edit-change-shape-experimental',
							message:
								'Local Geometry sections were replaced with a Basic Shapes outline, or a stencil shape took another master of the drawing. Native rendering fidelity is limited to tested cases.',
						},
					]
				: []),
			...(metadataChanged
				? [
						{
							code: 'edit-shape-metadata',
							message:
								'Local hyperlink rows or the ScreenTip (Comment) cell were changed. Following a link stays an explicit user action.',
						},
					]
				: []),
			...(shapeDataChanged
				? [
						{
							code: 'edit-shape-data',
							message:
								'Local Shape Data (Property) rows were added, changed or removed. Rows read by formulas are refused.',
						},
					]
				: []),
			...(groupChanged
				? [
						{
							code: 'edit-group-experimental',
							message:
								'Shapes were grouped or ungrouped with plain group-local pins; members carry no group-scaling formulas, and stencil members stay instances of their masters. Native rendering fidelity is limited to tested cases.',
						},
					]
				: []),
			...(partChanged
				? [
						{
							code: 'edit-diagram-part-approximate',
							message:
								'Containers and lists store membership in Relationships formulas. List layout is approximate. Callouts reopen in Visio as plain shapes with a glued leader connector.',
						},
					]
				: []),
			...(guideChanged
				? [
						{
							code: 'edit-guides',
							message:
								'Ruler guides were added, moved or removed as Type="Guide" shapes. Guides are not printed or exported by this viewer.',
						},
					]
				: []),
			...(orderChanged
				? [
						{
							code: 'edit-shape-order-experimental',
							message: 'The order of sibling shapes was changed; nothing else was rewritten.',
						},
					]
				: []),
		],
	};
}
