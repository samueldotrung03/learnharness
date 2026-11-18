/**
 * LECTURE SLIDES — the browser-safe contract behind `show_slide`.
 *
 * The teacher (or prober) calls `show_slide` with a learner PDF and a page
 * spec; the tool renders those pages, and its tool-result `details` is a
 * SlideShowDetails. Everything downstream reads that one record:
 *
 * - the inline slide card (components/artifacts/slide-card.tsx) renders
 *   the shown pages from the view part's output;
 * - the slide panel (components/slide-panel.tsx) follows the latest shown
 *   slide and lets the learner browse its neighbours without a model call;
 * - the slide-image route (app/api/chats/[id]/slides) serves a page ONLY
 *   for a PDF that a successful show_slide in THAT chat already showed —
 *   the record is the authority, so the route can never be used to read
 *   arbitrary files.
 *
 * Pure: no node builtins, no fs — the shell imports this through the core
 * barrel.
 */

export const SHOW_SLIDE_TOOL = "show_slide";
/** The deck table-of-contents tool (owner, 2026-11-18). */
export const SLIDE_INDEX_TOOL = "slide_index";

/** At most this many pages per show_slide call — a slide is shown to be
 *  looked at, not to dump a deck into the lesson. */
export const MAX_SLIDES_PER_CALL = 4;

/** The record-facing result of a successful show_slide call. */
export interface SlideShowDetails {
	/** Absolute path of the PDF, as resolved by the tool. */
	path: string;
	/** The file's basename, for captions. */
	fileName: string;
	/** Total pages in the PDF — bounds browsing in the panel. */
	pageCount: number;
	/** The 1-indexed pages shown by this call, ascending. */
	pages: number[];
	/** Optional short caption from the agent ("Note the arrow from…"). */
	note?: string;
}

export function isSlideShowDetails(value: unknown): value is SlideShowDetails {
	if (!value || typeof value !== "object") return false;
	const v = value as Partial<SlideShowDetails>;
	return (
		typeof v.path === "string" &&
		v.path.length > 0 &&
		typeof v.fileName === "string" &&
		typeof v.pageCount === "number" &&
		Number.isInteger(v.pageCount) &&
		v.pageCount > 0 &&
		Array.isArray(v.pages) &&
		v.pages.length > 0 &&
		v.pages.every((p) => Number.isInteger(p) && p >= 1 && p <= v.pageCount!) &&
		(v.note === undefined || typeof v.note === "string")
	);
}

/** The slide-image URL for one page (served by the chat-scoped route). */
export function slideImageUrl(chatId: string, pdfPath: string, page: number): string {
	return `/api/chats/${encodeURIComponent(chatId)}/slides?path=${encodeURIComponent(pdfPath)}&page=${page}`;
}

/** The minimal native-record shape this module reads (a toolResult). */
interface NativeLike {
	role?: unknown;
	toolName?: unknown;
	isError?: unknown;
	details?: unknown;
}

/**
 * Every PDF a successful show_slide in this record has shown → its page
 * count. The slide route's authority: a path absent here is refused.
 */
export function shownSlideSources(messages: readonly unknown[]): Map<string, number> {
	const out = new Map<string, number>();
	for (const raw of messages) {
		const m = raw as NativeLike | null;
		if (!m || m.role !== "toolResult" || m.toolName !== SHOW_SLIDE_TOOL || m.isError === true) continue;
		if (isSlideShowDetails(m.details)) out.set(m.details.path, m.details.pageCount);
	}
	return out;
}

/** The minimal view-message shape the panel reads (projectView output). */
interface ViewMessageLike {
	parts?: readonly { type?: unknown; state?: unknown; output?: unknown }[];
}

/** The slide the panel should follow: the LAST page of the latest shown call. */
export interface CurrentSlide extends SlideShowDetails {
	/** The page the lesson is on (the last page of the latest call). */
	page: number;
}

/** The most recently shown slide in a projected view, or null. */
export function latestShownSlide(messages: readonly unknown[]): CurrentSlide | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const parts = (messages[i] as ViewMessageLike | null)?.parts ?? [];
		for (let j = parts.length - 1; j >= 0; j--) {
			const part = parts[j]!;
			if (part.type !== `tool-${SHOW_SLIDE_TOOL}` || part.state !== "output-available") continue;
			if (!isSlideShowDetails(part.output)) continue;
			return { ...part.output, page: part.output.pages[part.output.pages.length - 1]! };
		}
	}
	return null;
}
