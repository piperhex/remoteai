// The English SmartArt UI strings (`DIAGRAM_UI_STRINGS.en`) in a module of their own, so a product
// whose English dictionary is loaded up front does not also load the translations (see ./index.ts).
import { en } from './en';
import { galleryEn } from './gallery';

/** `DIAGRAM_UI_STRINGS.en`: every SmartArt UI string in English (values are the keys). */
export const DIAGRAM_UI_STRINGS_EN = { ...en, ...galleryEn } as const;
