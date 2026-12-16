// Every UI-COMMANDS translation table, flattened per locale for `locales/<lang>/commands.ts`.
import { AUDIT_STRINGS } from './audit';
import { CONNECTION_STRINGS } from './connections';
import { CORE_FEATURE_STRINGS } from './core-features';
import { CHART_FORMAT_STRINGS } from './chart-format';
import { CHART_SERIES_STRINGS } from './chart-series';
import { DATA_TOOLS_STRINGS } from './data-tools';
import { FILTER_STRINGS } from './filters';
import { FORMAT_CELLS_STRINGS } from './format-cells';
import { MESSAGE_STRINGS } from './messages';
import { NAVIGATION_STRINGS } from './navigation';
import { RIBBON_HOME_STRINGS } from './ribbon-home';
import { RULES_STRINGS } from './rules';
import { RIBBON_TAB_STRINGS } from './ribbon-tabs';
import { RIBBON_AUTHORING_STRINGS } from './ribbon-authoring';
import { REVIEW_VIEW_STRINGS } from './review-view';
import { TOOLS_STRINGS } from './tools';
import { WHAT_IF_STRINGS } from './what-if';
import { SPARKLINE_STRINGS } from './sparklines';
import { PIVOT_STRINGS } from './pivots';
import { PIVOT_CONTEXT_STRINGS } from './pivot-context';
import { PIVOT_FILTER_STRINGS } from './pivot-filters';
import { PIVOT_DATE_FILTER_STRINGS } from './pivot-date-filters';
import { PIVOT_CALCULATED_ITEM_STRINGS } from './pivot-calculated-items';
import { PIVOT_FIELDS_STRINGS } from './pivot-fields';
import { PIVOT_DESIGN_STRINGS } from './pivot-design';
import { SLICER_STRINGS } from './slicers';
import { PRINT_LAYOUT_STRINGS } from './print-layout';
import { SMARTART_STRINGS } from './smartart';
import { DRAW_STRINGS } from './draw';
import { FUNCTION_TABLES } from './functions/index';
import { type CommandLocale, type Translations, flatten } from './types';

export const COMMAND_TABLES: readonly Translations[] = [
	RIBBON_HOME_STRINGS,
	RIBBON_TAB_STRINGS,
	RIBBON_AUTHORING_STRINGS,
	REVIEW_VIEW_STRINGS,
	MESSAGE_STRINGS,
	NAVIGATION_STRINGS,
	TOOLS_STRINGS,
	FORMAT_CELLS_STRINGS,
	RULES_STRINGS,
	CORE_FEATURE_STRINGS,
	CHART_SERIES_STRINGS,
	CHART_FORMAT_STRINGS,
	SPARKLINE_STRINGS,
	PIVOT_STRINGS,
	PIVOT_CONTEXT_STRINGS,
	PIVOT_FILTER_STRINGS,
	PIVOT_DATE_FILTER_STRINGS,
	PIVOT_CALCULATED_ITEM_STRINGS,
	PIVOT_FIELDS_STRINGS,
	PIVOT_DESIGN_STRINGS,
	SLICER_STRINGS,
	PRINT_LAYOUT_STRINGS,
	WHAT_IF_STRINGS,
	CONNECTION_STRINGS,
	SMARTART_STRINGS,
	DRAW_STRINGS,
	FILTER_STRINGS,
	AUDIT_STRINGS,
	DATA_TOOLS_STRINGS,
	...FUNCTION_TABLES,
];

export const commandStrings = (locale: CommandLocale): Record<string, string> =>
	flatten(COMMAND_TABLES, locale);
