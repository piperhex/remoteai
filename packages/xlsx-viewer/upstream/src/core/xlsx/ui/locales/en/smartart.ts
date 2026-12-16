// The dotted keys of the shared SmartArt UI strings (`ooxml-core/diagram`): the Insert SmartArt
// catalogue's category, description and layout names. The plain keys are in
// ../../commands/i18n/smartart.ts with the other command strings.
// This locale's tables only, not `DIAGRAM_UI_STRINGS`, which holds every locale.
import { en } from '../../../../diagram/strings/en';
import { galleryEn } from '../../../../diagram/strings/gallery';

export const smartart: Record<string, string> = Object.fromEntries(
	Object.entries({ ...en, ...galleryEn }).filter(([key]) => key.startsWith('smartart.')),
);
