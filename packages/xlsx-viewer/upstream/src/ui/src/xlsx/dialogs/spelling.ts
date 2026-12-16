// Review > Spelling (F7): walks the active sheet's text constants from the active cell with a
// host-supplied provider (`customization.proofing.spelling`). Nothing is checked, and nothing
// leaves the editor, until the user starts the command.
import { spellingTargets, type CellAddress, type SpellingTarget } from 'ooxml-core/xlsx';
import { replaceWordAt, spellingTokens } from 'ooxml-core/text';
import { target as sheetTarget, type EditorContext } from 'ooxml-core/xlsx/ui';
import { customizationOf } from '../customization';
import { button, showDialog } from './frame';
import { field, listBox, row, text, textInput } from './fields';

const CHUNK = 400;

async function misspelled(
	ctx: EditorContext,
	targets: readonly SpellingTarget[],
	signal: AbortSignal,
): Promise<Map<string, readonly string[]>> {
	const provider = customizationOf(ctx).proofing.spelling;
	const words = [...new Set(targets.flatMap((t) => t.tokens.map((token) => token.word)))];
	const found = new Map<string, readonly string[]>();
	if (!provider) return found;
	const language = customizationOf(ctx).proofing.language ?? ctx.locale();
	for (let i = 0; i < words.length; i += CHUNK) {
		if (signal.aborted) return found;
		const result = await provider.check(words.slice(i, i + CHUNK), { language, signal });
		for (const [word, suggestions] of Object.entries(result)) found.set(word, suggestions);
	}
	return found;
}

/** The text of the cell at `at` when it is still a plain text constant. */
const cellText = (ctx: EditorContext, at: CellAddress): string | undefined => {
	const cell = sheetTarget(ctx)?.ws.rows.get(at.row)?.get(at.col);
	return cell && cell.formula === undefined && typeof cell.value === 'string'
		? cell.value
		: undefined;
};

export async function openSpelling(ctx: EditorContext): Promise<void> {
	const t = sheetTarget(ctx);
	const provider = customizationOf(ctx).proofing.spelling;
	if (!t || !provider) return;
	const sheetIndex = t.sheet;
	const { targets: all, skipped } = spellingTargets(t.ws);
	// Start at the active cell, then wrap to the cells before it, as Excel offers.
	const at = t.active;
	const startIndex = all.findIndex(
		(target) => target.at.row > at.row || (target.at.row === at.row && target.at.col >= at.col),
	);
	const targets = startIndex <= 0 ? all : [...all.slice(startIndex), ...all.slice(0, startIndex)];
	let unknown = new Map<string, readonly string[]>();
	const abort = new AbortController();
	const ignored = new Set<string>();
	let cell = 0;
	let offset = 0;

	const context = textInput(ctx, '');
	context.readOnly = true;
	const word = textInput(ctx, '');
	word.readOnly = true;
	const change = textInput(ctx, '');
	const suggestions = listBox(ctx, 'Suggestions', (value) => (change.value = value));
	const status = text(ctx, '', 'xve-note');
	status.setAttribute('role', 'status');
	const ignoreOnce = button(ctx, 'Ignore Once');
	const ignoreAll = button(ctx, 'Ignore All');
	const addWord = button(ctx, 'Add to Dictionary');
	const changeOnce = button(ctx, 'Change', true);
	const changeAll = button(ctx, 'Change All');
	addWord.disabled = !provider.addWord;
	if (!provider.addWord) addWord.title = ctx.t('The spelling provider has no user dictionary.');
	const actions = [ignoreOnce, ignoreAll, addWord, changeOnce, changeAll];

	/** The next misspelled word at or after the cursor, or undefined at the end. */
	const next = (): { target: SpellingTarget; start: number; word: string } | undefined => {
		for (; cell < targets.length; cell++, offset = 0) {
			const target = targets[cell]!;
			const current = cellText(ctx, target.at);
			if (current === undefined) continue;
			for (const token of spellingTokens(current))
				if (token.start >= offset && unknown.has(token.word) && !ignored.has(token.word))
					return { target, start: token.start, word: token.word };
		}
		return undefined;
	};
	let current: ReturnType<typeof next>;
	const show = () => {
		current = next();
		for (const action of actions) action.disabled = !current;
		addWord.disabled = !current || !provider.addWord;
		if (!current) {
			context.value = '';
			word.value = '';
			change.value = '';
			suggestions.setItems([]);
			status.textContent = ctx.t(
				skipped
					? 'The spelling check is complete. Cells with mixed formatting were not checked.'
					: 'The spelling check is complete for the entire sheet.',
			);
			return;
		}
		status.textContent = '';
		context.value = cellText(ctx, current.target.at) ?? '';
		word.value = current.word;
		const list = unknown.get(current.word) ?? [];
		suggestions.setItems(list.map((value) => [value, value]));
		change.value = list[0] ?? '';
		if (list[0]) suggestions.select(list[0]);
		ctx.selection.set({
			active: current.target.at,
			anchor: current.target.at,
			ranges: [{ start: current.target.at, end: current.target.at }],
		});
		ctx.grid()?.scrollTo(current.target.at);
	};
	const apply = (all: boolean) => {
		const live = sheetTarget(ctx);
		if (!current || !live || live.sheet !== sheetIndex || !change.value) return;
		const { word: from } = current;
		const to = change.value;
		live.session.batch('Spelling', () => {
			for (const target of all ? targets : [current!.target]) {
				const value = cellText(ctx, target.at);
				if (value === undefined) continue;
				let text = value;
				const tokens = spellingTokens(value)
					.filter((token) => token.word === from)
					.filter((token) => all || (target === current!.target && token.start === current!.start))
					.reverse();
				for (const token of tokens) text = replaceWordAt(text, token.start, from, to);
				if (text !== value)
					live.session.setCellValue(sheetIndex, target.at.row, target.at.col, text);
			}
		});
		offset = current.start + to.length;
		show();
	};
	ignoreOnce.addEventListener('click', () => {
		if (current) offset = current.start + current.word.length;
		show();
	});
	ignoreAll.addEventListener('click', () => {
		if (current) ignored.add(current.word);
		show();
	});
	addWord.addEventListener('click', () => {
		if (!current) return;
		const added = current.word;
		void Promise.resolve(
			provider.addWord?.(added, customizationOf(ctx).proofing.language ?? ctx.locale()),
		)
			.then(() => ignored.add(added))
			.catch(() => ctx.toast(ctx.t('The word could not be added to the dictionary.'), 'error'))
			.finally(show);
	});
	changeOnce.addEventListener('click', () => apply(false));
	changeAll.addEventListener('click', () => apply(true));

	await showDialog<void>(ctx, {
		name: 'spelling',
		heading: 'Spelling',
		okLabel: null,
		body: [
			field(ctx, 'Cell text', context),
			field(ctx, 'Not in Dictionary', word),
			field(ctx, 'Change to', change),
			suggestions.element,
			status,
			row(ctx, ...actions),
		],
		opened: () => {
			for (const action of actions) action.disabled = true;
			status.textContent = ctx.t('Checking...');
			void misspelled(ctx, targets, abort.signal)
				.then((found) => {
					if (abort.signal.aborted) return;
					unknown = found;
					show();
				})
				.catch(() => {
					if (abort.signal.aborted) return;
					status.textContent = ctx.t('The spelling provider could not check this sheet.');
				});
		},
	});
	abort.abort();
}
