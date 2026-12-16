import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const LOGO_TYPES: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp' };
/** Logos are small: kept inline so the app has them offline (the PIN screen shows one) and no file store is needed. */
const MAX_LOGO_BYTES = 48 * 1024;

/** A logo file as a data URL. SVGs must be plain drawings: no scripts, event handlers or external references. */
export async function brandingFile(path: string): Promise<string> {
	const type = LOGO_TYPES[extname(path).toLowerCase()];
	if (!type) throw new Error(`${path}: logos must be .svg, .png or .webp`);
	const bytes = await readFile(path);
	if (bytes.length > MAX_LOGO_BYTES) throw new Error(`${path}: ${bytes.length} bytes; logos must be under ${MAX_LOGO_BYTES / 1024} KB`);
	if (type === 'image/svg+xml' && /<script|\son\w+\s*=|(?:href|src)\s*=\s*["'](?!#)|<foreignObject/i.test(bytes.toString('utf8'))) {
		throw new Error(`${path}: the SVG has scripts, event handlers or external references`);
	}
	return `data:${type};base64,${bytes.toString('base64')}`;
}
