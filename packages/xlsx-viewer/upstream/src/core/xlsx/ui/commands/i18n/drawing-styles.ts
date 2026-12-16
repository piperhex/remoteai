import type { Translations } from './types';

export const DRAWING_STYLE_STRINGS = {
	'Theme Styles': ['Styles de thème', 'Designformatvorlagen', 'Estilos de tema', '主题样式'],
	Presets: ['Présélections', 'Voreinstellungen', 'Valores preestablecidos', '预设'],
	'Dark 1': ['Sombre 1', 'Dunkel 1', 'Oscuro 1', '深色 1'],
	'Colored Outline': ['Contour de couleur', 'Farbige Kontur', 'Contorno de color', '彩色轮廓'],
	'Colored Fill': ['Remplissage de couleur', 'Farbige Füllung', 'Relleno de color', '彩色填充'],
	'Light 1 Outline, Colored Fill': [
		'Contour clair 1, remplissage de couleur',
		'Kontur Hell 1, farbige Füllung',
		'Contorno claro 1, relleno de color',
		'浅色 1 轮廓，彩色填充',
	],
	'Subtle Effect': ['Effet discret', 'Subtiler Effekt', 'Efecto sutil', '细微效果'],
	'Moderate Effect': ['Effet modéré', 'Mäßiger Effekt', 'Efecto moderado', '中等效果'],
	'Intense Effect': ['Effet intense', 'Intensiver Effekt', 'Efecto intenso', '强烈效果'],
	'Transparent, Colored Text': [
		'Transparent, texte de couleur',
		'Transparent, farbiger Text',
		'Transparente, texto de color',
		'透明，彩色文本',
	],
	'Transparent, Colored Outline': [
		'Transparent, contour de couleur',
		'Transparent, farbige Kontur',
		'Transparente, contorno de color',
		'透明，彩色轮廓',
	],
	'Semitransparent Fill': [
		'Remplissage semi-transparent',
		'Halbtransparente Füllung',
		'Relleno semitransparente',
		'半透明填充',
	],
	'Solid Fill': ['Remplissage uni', 'Einfarbige Füllung', 'Relleno sólido', '纯色填充'],
	'Gradient Fill': ['Remplissage dégradé', 'Farbverlauf', 'Relleno degradado', '渐变填充'],
} satisfies Translations;
