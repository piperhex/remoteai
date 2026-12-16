import { composeAffine, IDENTITY_AFFINE, type AffineMatrix } from '../../geometry/affine';

export interface PdfTextLink {
	url: string;
	rect: readonly [left: number, top: number, right: number, bottom: number];
	/** The transformed corners in text order: top left, top right, bottom left, bottom right. */
	quad?: readonly [number, number, number, number, number, number, number, number];
}

export interface PdfTextLinkMark extends PdfTextLink {
	afterOperator: number;
}

/** Reads the transforms that affect operators appended to a vector content stream. */
export function pdfOperatorTransforms(ops: readonly string[], start = 0) {
	let matrix = IDENTITY_AFFINE;
	const stack: AffineMatrix[] = [];
	let cursor = start;
	return (end: number) => {
		for (; cursor < end; cursor++) {
			const op = ops[cursor]!;
			if (op === 'q') stack.push(matrix);
			else if (op === 'Q') matrix = stack.pop() ?? IDENTITY_AFFINE;
			else if (op.endsWith(' cm')) {
				const [a, b, c, d, e, f] = op.slice(0, -3).split(' ').map(Number);
				matrix = composeAffine(matrix, [a!, b!, c!, d!, e!, f!]);
			}
		}
		return matrix;
	};
}

/** Map text rectangles through the same rounded transforms as the PDF content. */
export function transformPdfTextLinks(
	ops: readonly string[],
	start: number,
	marks: readonly PdfTextLinkMark[],
): PdfTextLink[] {
	const transform = pdfOperatorTransforms(ops, start);
	return marks.map(({ url, rect: [left, top, right, bottom], afterOperator }) => {
		const [a, b, c, d, e, f] = transform(afterOperator);
		const x1 = a * left + e;
		const x2 = a * right + e;
		const x3 = c * top;
		const x4 = c * bottom;
		const y1 = b * left + f;
		const y2 = b * right + f;
		const y3 = d * top;
		const y4 = d * bottom;
		const quad: NonNullable<PdfTextLink['quad']> = [
			x1 + x3,
			y1 + y3,
			x2 + x3,
			y2 + y3,
			x1 + x4,
			y1 + y4,
			x2 + x4,
			y2 + y4,
		];
		return {
			url,
			...((a * b !== 0 || c * d !== 0) && { quad }),
			rect: [
				Math.min(x1, x2) + Math.min(x3, x4),
				Math.min(y1, y2) + Math.min(y3, y4),
				Math.max(x1, x2) + Math.max(x3, x4),
				Math.max(y1, y2) + Math.max(y3, y4),
			],
		};
	});
}
