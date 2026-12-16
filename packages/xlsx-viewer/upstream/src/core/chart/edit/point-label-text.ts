import { children, first, NS } from '../../xml/index';
import type { ChartText } from '../model-series';
import { chartTextBodyFromXml } from '../write-shape';
import { innerXml, parseChartFragment } from '../xml-fragment';
import { chartTitleRichXml, chartTitleWithText } from './title';

const lineBoundary = /[\r\n\v]/;

/** Rebuild only point-label paragraph structure; a plain local edit keeps its existing rich runs. */
export function chartPointLabelWithText(previous: ChartText | undefined, text: string): ChartText {
	if (previous?.rich && previous.text === text) return previous;
	const rich = previous?.reference ? undefined : previous?.rich;
	const root = parseChartFragment('rich', rich?.sourceXml ?? chartTitleRichXml(''));
	const prior = children(root, 'p', NS.a);
	if (
		!lineBoundary.test(text) &&
		prior.length <= 1 &&
		!root.getElementsByTagNameNS(NS.a, 'br').length
	) {
		return chartTitleWithText(previous ? { tx: previous } : undefined, text, {
			preserveRuns: true,
		}).tx!;
	}
	const doc = root.ownerDocument;
	const element = (name: string) => doc.createElementNS(NS.a, 'a:' + name);
	for (const paragraph of prior) root.removeChild(paragraph);
	const lines = text.split(/\r\n|[\r\n]/);
	for (let i = 0; i < lines.length; i++) {
		const original = prior[i] ?? prior[0];
		const paragraph = root.appendChild(element('p'));
		const paragraphProperties = first(original, 'pPr', NS.a);
		const runProperties = first(first(original, 'r', NS.a), 'rPr', NS.a);
		const endProperties = first(original, 'endParaRPr', NS.a);
		if (paragraphProperties) paragraph.appendChild(paragraphProperties.cloneNode(true));
		const segments = lines[i]!.split('\v');
		for (let j = 0; j < segments.length; j++) {
			if (j > 0) {
				const softBreak = paragraph.appendChild(element('br'));
				if (runProperties) softBreak.appendChild(runProperties.cloneNode(true));
			}
			const segment = segments[j]!;
			if (!segment) continue;
			const run = paragraph.appendChild(element('r'));
			if (runProperties) run.appendChild(runProperties.cloneNode(true));
			run.appendChild(element('t')).textContent = segment;
		}
		if (endProperties) paragraph.appendChild(endProperties.cloneNode(true));
	}
	const body = chartTextBodyFromXml(innerXml(root));
	return { rich: body, text: body.text };
}
