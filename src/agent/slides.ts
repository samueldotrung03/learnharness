import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../../config.ts";
import { getHeadless } from "./subagents/headless.ts";

/**
 * SLIDE RENDER CACHE — one PNG per (PDF, page), rendered once with the
 * same native pdfjs + Skia renderer the pdf-reader uses, then served from
 * disk. Showing a slide again, or browsing back to it in the panel, costs
 * no rendering and no model tokens.
 *
 * Layout: <data>/slides/<key>/p<page>.png, where <key> hashes the absolute
 * path together with the file's size and mtime — an edited PDF gets a
 * fresh key, so a stale render is never served. Writes go through a temp
 * file + rename, so a reader never sees a half-written PNG.
 *
 * turbopackIgnore: without it the packaging trace matches these paths against
 * the repository, and the desktop build refuses the stray source files.
 */

/** Slide render DPI: sharp on a laptop screen, ~150-400 KB per slide. */
export const SLIDE_DPI = 144;

/** Cache root (test seam: follows LH_DATA_DIR through PATHS.data). */
export function slidesDir(): string {
	return path.join(/* turbopackIgnore: true */ PATHS.data, "slides");
}

function cacheKey(absPath: string, stat: fs.Stats): string {
	return createHash("sha1").update(`${absPath}\0${stat.size}\0${stat.mtimeMs}`).digest("hex").slice(0, 16);
}

/** The deck's cache folder: renders and the slide index (slide-index.ts)
 *  live here, keyed to this exact file version. */
export function slideDeckDir(absPath: string): string {
	const stat = fs.statSync(absPath);
	return path.join(/* turbopackIgnore: true */ slidesDir(), cacheKey(absPath, stat));
}

/** Where a page's render lives (may not exist yet). */
export function slideCacheFile(absPath: string, page: number): string {
	return path.join(/* turbopackIgnore: true */ slideDeckDir(absPath), `p${page}.png`);
}

/**
 * The PNG for one page of a PDF — from the cache when present, otherwise
 * rendered now and cached. Throws when the file is missing, unreadable, or
 * the page is out of range (the renderer returns nothing for it).
 */
export async function slidePng(absPath: string, page: number): Promise<Buffer> {
	const file = slideCacheFile(absPath, page);
	try {
		return fs.readFileSync(/* turbopackIgnore: true */ file);
	} catch {
		// not cached yet: render below
	}
	const [rendered] = await getHeadless().renderPdfPages(absPath, [page], { dpi: SLIDE_DPI });
	if (!rendered) throw new Error(`Page ${page} could not be rendered from ${path.basename(absPath)}`);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, rendered.png);
	fs.renameSync(tmp, file);
	return rendered.png;
}
