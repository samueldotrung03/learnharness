import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute, type ImageFileResult } from "../tool-execute.ts";
import { resolveSourcePath } from "./fs-shared.ts";
import { parsePageSpec, pdfExtract, pdfPageCount } from "../subagents/pdf-ops.ts";
import { slidePng } from "../slides.ts";
import { MAX_SLIDES_PER_CALL, SHOW_SLIDE_TOOL, type SlideShowDetails } from "../../core/slides.ts";

/**
 * show_slide — put a page of the learner's own lecture PDF in front of
 * him, in the lesson, as the actual slide image (not a paraphrase).
 *
 * Synchronous and model-free: the pages render once through the native
 * renderer into the slide cache (src/agent/slides.ts), the learner sees
 * them in the transcript card and the slide panel, and the AGENT receives
 * only a short acknowledgement plus the pages' extracted text — the image
 * is NOT sent back to the model unless `look` asks for it, so showing a
 * slide costs almost nothing.
 *
 * Failures throw: pi turns the throw into an error tool result the model
 * reads and corrects (the read tool's convention), and the view renders no
 * slide for an errored call.
 */

/** Presentation formats we cannot render: the learner exports a PDF first. */
const NEEDS_PDF_EXPORT = new Set([".pptx", ".ppt", ".key", ".odp", ".pps", ".ppsx"]);

const showSlideInput = Type.Object({
	path: Type.String({
		minLength: 1,
		description: "Path to the learner's PDF (lecture slides, notes, a paper), relative to home or absolute.",
	}),
	pages: Type.String({
		minLength: 1,
		description: `Which page(s) to show: '14', '14-15' or '3,7'. At most ${MAX_SLIDES_PER_CALL} pages per call.`,
	}),
	note: Type.Optional(
		Type.String({
			maxLength: 200,
			description: "Optional one-line caption shown under the slide, e.g. what to look at.",
		}),
	),
	look: Type.Optional(
		Type.Boolean({
			description:
				"Also return the rendered image(s) to you, for slides whose extracted text is garbled or that are " +
				"mostly diagrams/equations. Costs image tokens; leave unset when the text is enough.",
		}),
	),
});

export const showSlideTool: AgentTool<typeof showSlideInput> = {
	name: SHOW_SLIDE_TOOL,
	label: SHOW_SLIDE_TOOL,
	description:
		"Show the learner one or more pages of a local PDF as images, inline in the lesson and in the slide panel " +
		"beside it. Returns the shown pages' extracted text (and the images themselves only when `look` is true). " +
		"Does not pause or end your turn.",
	parameters: showSlideInput,
	executionMode: "sequential",
	execute: serverExecute(SHOW_SLIDE_TOOL, showSlideInput, async ({ path: rawPath, pages: spec, note, look }) => {
		const abs = resolveSourcePath(rawPath);
		const ext = path.extname(abs).toLowerCase();
		if (NEEDS_PDF_EXPORT.has(ext)) {
			throw new Error(
				`${path.basename(abs)} is a presentation file, which can't be shown directly. ` +
					"Ask the learner to export it as PDF (File → Export / Save as PDF) and give you that path.",
			);
		}
		if (ext !== ".pdf") throw new Error(`show_slide only shows PDF files; ${path.basename(abs)} is not a PDF.`);
		if (!fs.existsSync(abs)) throw new Error(`File not found: ${abs}`);

		let pageCount: number;
		try {
			pageCount = await pdfPageCount(abs);
		} catch (err) {
			throw new Error(`${path.basename(abs)} could not be opened as a PDF: ${(err as Error).message}`);
		}
		const pages = parsePageSpec(spec, pageCount);
		if (pages.length === 0) {
			throw new Error(`Page spec "${spec}" matched no pages; ${path.basename(abs)} has ${pageCount} pages.`);
		}
		if (pages.length > MAX_SLIDES_PER_CALL) {
			throw new Error(
				`Page spec "${spec}" selects ${pages.length} pages; show at most ${MAX_SLIDES_PER_CALL} at a time.`,
			);
		}

		// Render eagerly: the card loads instantly from the cache, and a
		// render failure surfaces here, to the agent, not as a broken image.
		const pngs: Buffer[] = [];
		for (const page of pages) pngs.push(await slidePng(abs, page));

		const fileName = path.basename(abs);
		const trimmedNote = note?.trim();
		const details: SlideShowDetails = {
			path: abs,
			fileName,
			pageCount,
			pages,
			...(trimmedNote ? { note: trimmedNote } : {}),
		};
		const label = pages.length === 1 ? `slide ${pages[0]}` : `slides ${pages.join(", ")}`;
		const text = await pdfExtract(abs, pages.join(",")).catch(() => "(text extraction failed)");
		const result: ImageFileResult = {
			text:
				`Shown to the learner: ${label} of ${fileName} (${pageCount} pages). ` +
				"It is on his screen now, inline and in the slide panel.\n\n" +
				`Extracted text:\n${text}`,
			images: look ? pngs.map((png) => ({ data: png.toString("base64"), mimeType: "image/png" })) : [],
			details,
		};
		return result;
	}),
};
