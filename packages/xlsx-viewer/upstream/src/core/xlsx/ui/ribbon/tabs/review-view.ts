// Review, View and Help tabs.
import { icon } from '../../commands/icons';
import type { RibbonTab } from '../parts';

export function reviewTab(): RibbonTab {
	return {
		id: 'review',
		label: 'Review',
		groups: [
			{
				id: 'proofing',
				label: 'Proofing',
				controls: [
					{ kind: 'button', command: 'review.spelling', size: 'large' },
					{ kind: 'button', command: 'review.thesaurus', size: 'large' },
					{ kind: 'button', command: 'review.statistics', size: 'large' },
				],
			},
			{
				id: 'accessibility',
				label: 'Accessibility',
				controls: [{ kind: 'toggle', command: 'review.accessibility', size: 'large' }],
			},
			{
				id: 'language',
				label: 'Language',
				controls: [{ kind: 'button', command: 'review.translate', size: 'large' }],
			},
			{
				id: 'comments',
				label: 'Comments',
				controls: [
					{ kind: 'button', command: 'review.new-comment', size: 'large' },
					{ kind: 'button', command: 'review.delete-comment', size: 'large' },
					{
						kind: 'stack',
						controls: [
							{ kind: 'button', command: 'review.previous-comment', showLabel: true },
							{ kind: 'button', command: 'review.next-comment', showLabel: true },
						],
					},
					{ kind: 'button', command: 'review.show-comments', size: 'large' },
				],
			},
			{
				id: 'notes',
				label: 'Notes',
				controls: [
					{
						kind: 'menu',
						label: 'Notes',
						icon: icon('commentNew'),
						size: 'large',
						items: [
							{ command: 'insert.note' },
							{ command: 'review.edit-note' },
							{ command: 'review.delete-note' },
							{ separator: true },
							{ command: 'review.previous-note' },
							{ command: 'review.next-note' },
							{ command: 'review.show-hide-note' },
							{ command: 'review.show-all-notes' },
							{ separator: true },
							{ command: 'review.convert-to-comments' },
						],
					},
				],
			},
			{
				id: 'protect',
				label: 'Protect',
				controls: [
					{ kind: 'toggle', command: 'review.protect-sheet', size: 'large' },
					{ kind: 'toggle', command: 'review.protect-workbook', size: 'large' },
				],
			},
		],
	};
}

export function viewTab(): RibbonTab {
	return {
		id: 'view',
		label: 'View',
		groups: [
			{
				id: 'workbook-views',
				label: 'Workbook Views',
				controls: [
					{ kind: 'button', command: 'view.sheet-view', size: 'large' },
					{ kind: 'toggle', command: 'view.normal', size: 'large' },
					{ kind: 'toggle', command: 'view.page-break-preview', size: 'large' },
					{ kind: 'toggle', command: 'view.page-layout', size: 'large' },
					{ kind: 'button', command: 'view.custom-views', size: 'large' },
				],
			},
			{
				id: 'show',
				label: 'Show',
				controls: [
					{
						kind: 'stack',
						controls: [
							{ kind: 'toggle', command: 'view.formula-bar', showLabel: true },
							{ kind: 'toggle', command: 'page.gridlines-view', showLabel: true },
							{ kind: 'toggle', command: 'page.headings-view', showLabel: true },
						],
					},
				],
			},
			{
				id: 'zoom',
				label: 'Zoom',
				controls: [
					{ kind: 'button', command: 'view.zoom', size: 'large' },
					{ kind: 'button', command: 'view.zoom-100', size: 'large' },
					{ kind: 'button', command: 'view.zoom-selection', size: 'large' },
				],
			},
			{
				id: 'window',
				label: 'Window',
				controls: [
					{ kind: 'button', command: 'view.new-window', size: 'large' },
					{ kind: 'button', command: 'view.arrange-all', size: 'large' },
					{ kind: 'button', command: 'view.split', size: 'large' },
					{
						kind: 'menu',
						label: 'Freeze Panes',
						icon: 'xl-freeze',
						size: 'large',
						items: [
							{ command: 'view.freeze-panes' },
							{ command: 'view.freeze-top-row' },
							{ command: 'view.freeze-first-column' },
							{ command: 'view.unfreeze' },
						],
					},
					{
						kind: 'stack',
						controls: [
							{ kind: 'button', command: 'view.hide-window', showLabel: true },
							{ kind: 'button', command: 'view.unhide-window', showLabel: true },
							{ kind: 'button', command: 'view.side-by-side', showLabel: true },
						],
					},
					{ kind: 'button', command: 'view.switch-windows', size: 'large' },
				],
			},
			{
				id: 'macros',
				label: 'Macros',
				controls: [
					{ kind: 'button', command: 'view.macros', size: 'large' },
					{ kind: 'button', command: 'view.assign-macro', size: 'large' },
				],
			},
		],
	};
}

export function helpTab(): RibbonTab {
	return {
		id: 'help',
		label: 'Help',
		groups: [
			{
				id: 'help',
				label: 'Help',
				controls: [
					{ kind: 'button', command: 'help.help', size: 'large' },
					{ kind: 'button', command: 'help.training', size: 'large' },
					{ kind: 'button', command: 'help.feedback', size: 'large' },
					{ kind: 'button', command: 'help.shortcuts', size: 'large' },
					{ kind: 'button', command: 'help.feature-status', size: 'large' },
				],
			},
		],
	};
}
