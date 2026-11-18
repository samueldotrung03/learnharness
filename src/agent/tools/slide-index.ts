import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute, type ImageFileResult } from "../tool-execute.ts";
import { resolveSourcePath } from "./fs-shared.ts";
import type { PiEngine } from "../models.ts";
import { searchSlides, slideIndex, visionDescriber } from "../slide-index.ts";
import { SHOW_SLIDE_TOOL, SLIDE_INDEX_TOOL } from "../../core/slides.ts";

/**
 * slide_index — the deck's table of contents for the agent (owner,
 * 2026-11-18). Without a query: every slide's keynote, one line each (read
 * once, to plan). With a query: only the slides that mention it (cheap, to
 * find the page to show). The index is built once per PDF version and
 * reused across turns and lessons (src/agent/slide-index.ts).
 */

const slideIndexInput = Type.Object({
	path: Type.String({
		minLength: 1,
		description: "Path to the learner's lecture PDF, relative to home or absolute.",
	}),
	query: Type.Optional(
		Type.String({
			description:
				"Words to look for (e.g. 'NMDA receptor'). Returns only the matching slides. Leave unset to get the whole list.",
		}),
	),
});

export function slideIndexToolFor(engine?: () => PiEngine | undefined): AgentTool<typeof slideIndexInput> {
	return {
		name: SLIDE_INDEX_TOOL,
		label: SLIDE_INDEX_TOOL,
		description:
			"The slide index of a lecture PDF: one keynote line per slide with its page number. Call it without a query " +
			"once to see the whole deck (to plan), then with a query to find the page for a topic, and show that page " +
			`with ${SHOW_SLIDE_TOOL}. The first call on a new deck takes up to a minute while the index is built; later ` +
			"calls are instant.",
		parameters: slideIndexInput,
		executionMode: "sequential",
		execute: serverExecute(SLIDE_INDEX_TOOL, slideIndexInput, async ({ path: rawPath, query }, { signal }) => {
			const abs = resolveSourcePath(rawPath);
			if (path.extname(abs).toLowerCase() !== ".pdf") {
				throw new Error(`slide_index only reads PDF files; ${path.basename(abs)} is not a PDF.`);
			}
			if (!fs.existsSync(abs)) throw new Error(`File not found: ${abs}`);

			let resolved: PiEngine | undefined;
			try {
				resolved = engine?.();
			} catch {
				resolved = undefined;
			}
			const index = await slideIndex(abs, resolved ? visionDescriber(resolved) : undefined, signal);
			const q = query?.trim();
			const list = q ? searchSlides(index, q) : index.slides;
			const lines = list.map((s) => `p.${s.page}  ${s.keynote}`).join("\n");
			const header = q
				? list.length
					? `Slides in ${index.fileName} matching "${q}" (${list.length} of ${index.pageCount}):`
					: `No slide in ${index.fileName} mentions "${q}". Call slide_index without a query to see all ${index.pageCount} slides.`
				: `Slide index of ${index.fileName} (${index.pageCount} slides):`;
			const result: ImageFileResult = {
				text: lines ? `${header}\n${lines}` : header,
				details: {
					path: abs,
					fileName: index.fileName,
					pageCount: index.pageCount,
					...(q ? { query: q, pages: list.map((s) => s.page) } : {}),
				},
			};
			return result;
		}),
	};
}
