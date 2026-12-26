import fs from "node:fs";
import path from "node:path";
import type { PiEngine } from "./models.ts";
import { pdfExtract } from "./subagents/pdf-ops.ts";
import { runSubagent } from "./subagents/pi-run.ts";
import { slideDeckDir, slidePng } from "./slides.ts";

/**
 * THE SLIDE INDEX (owner, 2026-11-18): one keynote line per page of a
 * lecture PDF, built ONCE per file version and saved beside the deck's
 * cached renders (<data>/slides/<key>/index.json). The teacher and prober
 * read it through the slide_index tool — the whole list once to plan, then
 * keyword searches to find a page — instead of asking the PDF reader for
 * page-by-page outlines that sit in (and re-cost) the conversation.
 *
 * Building:
 *  - Every page's text comes from local extraction (free, no model). A page
 *    with enough text gets its keynote from that text: title + first key
 *    line, capped.
 *  - Pages with almost no text (diagrams, pictures) are rendered and sent,
 *    several per request, to the Vision model, which writes one line each.
 *  - The first lookup waits for the whole build (owner ruling). A page the
 *    model could not describe gets "(diagram, no text)"; when the model was
 *    unavailable or a request failed, the index is returned but NOT saved,
 *    so a later lookup retries those pages.
 *  - Concurrent lookups of the same deck share one build.
 */

export const SLIDE_INDEX_VERSION = 1;
/** Below this many characters of real text, a page counts as a picture slide. */
export const THIN_TEXT_CHARS = 40;
/** Keynote length cap (characters). */
export const KEYNOTE_MAX = 150;
/** Picture slides per Vision request. */
export const KEYNOTE_BATCH = 6;
/** Per-page text kept for search (never returned to the model). */
const SEARCH_TEXT_MAX = 1500;
export const NO_KEYNOTE = "(diagram, no text)";

export interface SlideIndexEntry {
	page: number;
	keynote: string;
	/** Where the keynote came from. */
	source: "text" | "model" | "none";
	/** The page's extracted text, whitespace-collapsed (search only). */
	text: string;
}

export interface SlideIndex {
	version: number;
	path: string;
	fileName: string;
	pageCount: number;
	builtAt: string;
	slides: SlideIndexEntry[];
}

/** Writes keynotes for picture slides: page → one line. Pages it leaves
 *  out get NO_KEYNOTE. Throws when the request fails. */
export type KeynoteDescriber = (
	slides: { page: number; png: Buffer }[],
	signal?: AbortSignal,
) => Promise<Map<number, string>>;

function indexFile(absPath: string): string {
	return path.join(/* turbopackIgnore: true */ slideDeckDir(absPath), "index.json");
}

/** Split pdfExtract's `--- Page N ---` output into per-page text. */
export function splitPages(extracted: string): Map<number, string> {
	const out = new Map<number, string>();
	const parts = extracted.split(/^--- Page (\d+) ---$/m);
	for (let i = 1; i < parts.length; i += 2) out.set(Number(parts[i]), (parts[i + 1] ?? "").trim());
	return out;
}

/** Markdown/table noise stripped, one entry per meaningful line. */
function meaningfulLines(text: string): string[] {
	return text
		.split(/\r?\n/)
		.map((line) =>
			line
				.replace(/^\s*(#{1,6}|[-*•▪●◦]|\d+[.)])\s+/, "")
				.replace(/[|*_`]+/g, " ")
				.replace(/\s+/g, " ")
				.trim(),
		)
		.filter((line) => line.length > 1 && !/^\d+$/.test(line) && !/^[-:\s]+$/.test(line));
}

function cap(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/** A text slide's keynote: its title, plus the first key line when the
 *  title is short. Empty when the page has too little text. */
export function textKeynote(text: string): string {
	const lines = meaningfulLines(text);
	if (lines.join(" ").length < THIN_TEXT_CHARS) return "";
	const [title, next] = lines;
	const keynote = next && title!.length < 100 ? `${title} — ${next}` : title!;
	return cap(keynote, KEYNOTE_MAX);
}

const KEYNOTE_PROMPT = `You write a slide index for a lecture deck. You are shown slide images, each labelled with its page.
For EACH slide write ONE line saying what the slide shows, using the slide's own words where visible
(its title, what a diagram or graph depicts, key labels), at most 20 words.
Output exactly one line per slide, in the form "p<N>: <keynote>", and nothing else.`;

/** Parse "p12: keynote" lines from the model's reply. */
export function parseKeynotes(reply: string): Map<number, string> {
	const out = new Map<number, string>();
	for (const line of reply.split(/\r?\n/)) {
		const m = /^\s*(?:p\.?\s*|page\s+|slide\s+)?(\d+)\s*[:\-—–]\s*(.+?)\s*$/i.exec(line);
		if (m && m[2]) out.set(Number(m[1]), cap(m[2].replace(/^(["'])(.*)\1$/, "$2"), KEYNOTE_MAX));
	}
	return out;
}

/** The production describer: the Vision role's engine, one request per
 *  batch. runSubagent queues each request through the shared worker
 *  admission pool (worker-request-admission.ts), like the PDF reader. */
export function visionDescriber(engine: PiEngine): KeynoteDescriber {
	return async (slides, signal) => {
		const content = [
			{ type: "text" as const, text: `Slides: ${slides.map((s) => `p${s.page}`).join(", ")}` },
			...slides.flatMap((s) => [
				{ type: "text" as const, text: `Slide p${s.page}` },
				{ type: "image" as const, data: s.png.toString("base64"), mimeType: "image/png" },
			]),
		];
		const { text } = await runSubagent([], {
			role: "pdfReader",
			engine,
			systemPrompt: KEYNOTE_PROMPT,
			messages: [{ role: "user", content, timestamp: Date.now() }],
			maxTurns: 1,
			abortSignal: signal,
		});
		return parseKeynotes(text);
	};
}

interface InflightGlobal {
	__lhSlideIndexBuilds?: Map<string, Promise<SlideIndex>>;
}
function inflight(): Map<string, Promise<SlideIndex>> {
	const g = globalThis as typeof globalThis & InflightGlobal;
	return (g.__lhSlideIndexBuilds ??= new Map());
}

function readCached(file: string): SlideIndex | null {
	try {
		const parsed = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as SlideIndex;
		return parsed.version === SLIDE_INDEX_VERSION && Array.isArray(parsed.slides) ? parsed : null;
	} catch {
		return null;
	}
}

async function build(absPath: string, describer: KeynoteDescriber | undefined, signal?: AbortSignal): Promise<{ index: SlideIndex; complete: boolean }> {
	const pages = splitPages(await pdfExtract(absPath, "all"));
	const slides: SlideIndexEntry[] = [...pages.entries()]
		.sort(([a], [b]) => a - b)
		.map(([page, text]) => {
			const keynote = textKeynote(text);
			return {
				page,
				keynote: keynote || NO_KEYNOTE,
				source: keynote ? "text" : "none",
				text: cap(text.replace(/\s+/g, " ").trim(), SEARCH_TEXT_MAX),
			};
		});

	const gaps = slides.filter((s) => s.source === "none");
	let complete = true;
	if (gaps.length > 0) {
		if (!describer) complete = false;
		else {
			for (let i = 0; i < gaps.length; i += KEYNOTE_BATCH) {
				const batch = gaps.slice(i, i + KEYNOTE_BATCH);
				try {
					const images = [];
					for (const s of batch) images.push({ page: s.page, png: await slidePng(absPath, s.page) });
					const written = await describer(images, signal);
					for (const s of batch) {
						const keynote = written.get(s.page)?.trim();
						if (keynote) {
							s.keynote = keynote;
							s.source = "model";
						}
					}
				} catch (err) {
					if (signal?.aborted) throw err;
					console.warn(`[slide-index] keynotes failed for ${path.basename(absPath)} p${batch.map((s) => s.page).join(",")}: ${(err as Error).message}`);
					complete = false;
				}
			}
		}
	}

	return {
		index: {
			version: SLIDE_INDEX_VERSION,
			path: absPath,
			fileName: path.basename(absPath),
			pageCount: slides.length,
			builtAt: new Date().toISOString(),
			slides,
		},
		complete,
	};
}

/**
 * The deck's slide index: from disk when this file version was indexed
 * before, otherwise built now (waiting for every keynote) and saved.
 */
export async function slideIndex(
	absPath: string,
	describer: KeynoteDescriber | undefined,
	signal?: AbortSignal,
): Promise<SlideIndex> {
	const file = indexFile(absPath);
	const cached = readCached(file);
	if (cached) return cached;
	const builds = inflight();
	const running = builds.get(file);
	if (running) return running;
	const promise = (async () => {
		const { index, complete } = await build(absPath, describer, signal);
		if (complete) {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
			fs.writeFileSync(tmp, JSON.stringify(index));
			fs.renameSync(tmp, file);
		}
		return index;
	})();
	builds.set(file, promise);
	try {
		return await promise;
	} finally {
		builds.delete(file);
	}
}

/** Slides matching a query: case-insensitive terms over keynote + page
 *  text, ranked by how many terms hit, then page order. */
export function searchSlides(index: SlideIndex, query: string, limit = 8): SlideIndexEntry[] {
	const terms = query
		.toLowerCase()
		.split(/\s+/)
		.map((t) => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
		.filter((t) => t.length >= 2);
	if (terms.length === 0) return [];
	return index.slides
		.map((s) => {
			const hay = `${s.keynote} ${s.text}`.toLowerCase();
			return { s, score: terms.filter((t) => hay.includes(t)).length };
		})
		.filter((x) => x.score > 0)
		.sort((a, b) => b.score - a.score || a.s.page - b.s.page)
		.slice(0, limit)
		.map((x) => x.s);
}
