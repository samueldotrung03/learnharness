import { shownSlideSources } from "../core/slides.ts";
import { slidePng } from "../agent/slides.ts";
import { resolvePolicy } from "../agent/tools/file-access.ts";
import { resolveSourcePath } from "../agent/tools/fs-shared.ts";
import { fileAccessPolicy } from "./file-access.ts";
import { getChat } from "./chats.ts";

/**
 * GET /api/chats/:id/slides?path=…&page=N — one rendered slide as PNG.
 *
 * The chat record is the authority: only a PDF that a successful
 * show_slide in THIS chat already showed can be served, and only pages
 * within its page count. Any page of such a PDF may be served, which is
 * what lets the slide panel browse neighbouring slides without asking the
 * agent. Renders are cached on disk (src/agent/slides.ts), so repeat views
 * are a file read. The learner's CURRENT file access still applies: a PDF
 * in a folder that has since been excluded is refused, cached or not.
 */
export async function slideImageResponse(chatId: string, rawPath: string | null, rawPage: string | null): Promise<Response> {
	const chat = getChat(chatId);
	if (!chat) return Response.json({ error: "Unknown chat" }, { status: 404 });
	if (!rawPath || !rawPage) return Response.json({ error: "path and page are required" }, { status: 400 });

	const pageCount = shownSlideSources(chat.messages).get(rawPath);
	if (pageCount === undefined) {
		return Response.json({ error: "That file has not been shown as a slide in this session" }, { status: 403 });
	}
	const page = Number(rawPage);
	if (!Number.isInteger(page) || page < 1 || page > pageCount) {
		return Response.json({ error: `page must be an integer from 1 to ${pageCount}` }, { status: 400 });
	}

	let source: string;
	try {
		// Pass the policy: the tools' default provider is registered by the
		// chat handler, which this route's bundle may not have loaded.
		source = resolveSourcePath(rawPath, resolvePolicy(fileAccessPolicy()));
	} catch (err) {
		return Response.json({ error: `Slide unavailable: ${(err as Error).message}` }, { status: 403 });
	}

	let png: Buffer;
	try {
		png = await slidePng(source, page);
	} catch (err) {
		return Response.json({ error: `Slide unavailable: ${(err as Error).message}` }, { status: 404 });
	}
	return new Response(new Uint8Array(png), {
		headers: {
			"Content-Type": "image/png",
			"Cache-Control": "private, max-age=3600",
		},
	});
}
