/**
 * THE SLIDE-IMAGE ROUTE: GET /api/chats/:id/slides?path=…&page=N serves one
 * rendered page of a PDF that this chat's show_slide already showed. The
 * authority check and cache live in src/server/slides.ts; this file is
 * transport only.
 */
import { slideImageResponse } from "@/src/server";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await ctx.params;
	const url = new URL(req.url);
	return slideImageResponse(id, url.searchParams.get("path"), url.searchParams.get("page"));
}
