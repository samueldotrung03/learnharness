/**
 * LECTURE SLIDES (show_slide): the details contract and its readers
 * (src/core/slides.ts), the tool itself over the real native renderer and
 * the 3-page fixture, the render cache, and the slide-image route's
 * authority rule (only a PDF this chat's show_slide already showed).
 *
 * Runs under an isolated LH_DATA_DIR, set before any config-loading
 * import, so every app-module import is dynamic (the artifact-ui test's
 * discipline).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-show-slide-"));
process.env.LH_DATA_DIR = TMP_DATA;

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "sample-3page.pdf");

type Slides = typeof import("../src/core/slides.ts");
type Get = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
type ToolResult = { content: { type: string; text?: string }[]; details: unknown };

let slides: Slides;
let runTool: (input: Record<string, unknown>) => Promise<ToolResult>;
let slideCacheFile: (absPath: string, page: number) => string;
let GET: Get;
let createChat: (title: string) => { id: string };
let saveMessages: (id: string, messages: unknown[]) => void;

before(async () => {
	slides = await import("../src/core/slides.ts");
	const { showSlideTool } = await import("../src/agent/tools/show-slide.ts");
	runTool = (input) => showSlideTool.execute("call-1", input as never, undefined) as Promise<ToolResult>;
	({ slideCacheFile } = await import("../src/agent/slides.ts"));
	GET = (await import("../app/api/chats/[id]/slides/route.ts")).GET;
	const server = await import("../src/server/chats.ts");
	createChat = server.createChat;
	const { chatStore } = await import("../src/store/chats.ts");
	saveMessages = (id, messages) => chatStore.saveMessages(id, messages as never);
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

const details = (over: Partial<import("../src/core/slides.ts").SlideShowDetails> = {}) => ({
	path: FIXTURE,
	fileName: "sample-3page.pdf",
	pageCount: 3,
	pages: [2],
	...over,
});

const toolResultMessage = (d: unknown, isError = false) => ({
	role: "toolResult",
	toolCallId: "call-1",
	toolName: "show_slide",
	content: [{ type: "text", text: "Shown" }],
	details: d,
	isError,
	timestamp: Date.now(),
});

describe("slides core", () => {
	it("validates the details contract", () => {
		assert.equal(slides.isSlideShowDetails(details()), true);
		assert.equal(slides.isSlideShowDetails(details({ pages: [] })), false);
		assert.equal(slides.isSlideShowDetails(details({ pages: [4] })), false, "page beyond pageCount");
		assert.equal(slides.isSlideShowDetails(details({ pageCount: 0 })), false);
		assert.equal(slides.isSlideShowDetails(null), false);
	});

	it("shownSlideSources reads successful show_slide results only", () => {
		const sources = slides.shownSlideSources([
			toolResultMessage(details()),
			toolResultMessage(details({ path: "/other.pdf" }), true),
			{ role: "toolResult", toolName: "read", details: details({ path: "/read.pdf" }) },
		]);
		assert.deepEqual([...sources], [[FIXTURE, 3]]);
	});

	it("latestShownSlide follows the last page of the latest successful call", () => {
		const view = [
			{ parts: [{ type: "tool-show_slide", state: "output-available", output: details({ pages: [1] }) }] },
			{
				parts: [
					{ type: "tool-show_slide", state: "output-available", output: details({ pages: [2, 3], note: "Look here" }) },
					{ type: "tool-show_slide", state: "output-error", output: undefined },
				],
			},
		];
		const current = slides.latestShownSlide(view);
		assert.equal(current?.page, 3);
		assert.equal(current?.note, "Look here");
		assert.equal(slides.latestShownSlide([]), null);
	});

	it("builds the chat-scoped image URL", () => {
		assert.equal(
			slides.slideImageUrl("chat 1", "C:\\a b\\x.pdf", 4),
			"/api/chats/chat%201/slides?path=C%3A%5Ca%20b%5Cx.pdf&page=4",
		);
	});
});

describe("show_slide tool", () => {
	it("renders the page, caches it, and returns text without images", async () => {
		const result = await runTool({ path: FIXTURE, pages: "2", note: "  Note the title  " });
		assert.deepEqual(result.details, details({ note: "Note the title" }));
		const text = result.content.find((c) => c.type === "text")?.text ?? "";
		assert.match(text, /Shown to the learner: slide 2 of sample-3page\.pdf \(3 pages\)/);
		assert.equal(result.content.some((c) => c.type === "image"), false, "no image unless look is set");
		assert.ok(fs.existsSync(slideCacheFile(FIXTURE, 2)), "the render is cached under the data dir");
		assert.ok(slideCacheFile(FIXTURE, 2).startsWith(TMP_DATA));
	});

	it("returns the images to the model when look is true", async () => {
		const result = await runTool({ path: FIXTURE, pages: "1-2", look: true });
		assert.equal(result.content.filter((c) => c.type === "image").length, 2);
		assert.deepEqual((result.details as { pages: number[] }).pages, [1, 2]);
	});

	it("refuses presentation files with an export instruction", async () => {
		await assert.rejects(runTool({ path: "/tmp/lecture.pptx", pages: "1" }), /export it as PDF/);
	});

	it("refuses non-PDF files, missing files and pages out of range", async () => {
		await assert.rejects(runTool({ path: "/tmp/notes.txt", pages: "1" }), /only shows PDF files/);
		await assert.rejects(runTool({ path: path.join(TMP_DATA, "missing.pdf"), pages: "1" }), /File not found/);
		await assert.rejects(runTool({ path: FIXTURE, pages: "9" }), /matched no pages; sample-3page\.pdf has 3 pages/);
	});
});

describe("GET /api/chats/:id/slides", () => {
	const get = (id: string, query: string) =>
		GET(new Request(`http://x/api/chats/${id}/slides?${query}`), { params: Promise.resolve({ id }) });
	const q = (p: string, page: number | string) => `path=${encodeURIComponent(p)}&page=${page}`;

	it("404s an unknown chat", async () => {
		assert.equal((await get("nope", q(FIXTURE, 1))).status, 404);
	});

	it("serves any page of a shown PDF, and only of a shown PDF", async () => {
		const chat = createChat("Slides");
		saveMessages(chat.id, [toolResultMessage(details())]);

		const ok = await get(chat.id, q(FIXTURE, 3)); // a neighbour of the shown page
		assert.equal(ok.status, 200);
		assert.equal(ok.headers.get("Content-Type"), "image/png");
		const bytes = new Uint8Array(await ok.arrayBuffer());
		assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], "PNG signature");

		assert.equal((await get(chat.id, q(path.join(TMP_DATA, "secret.pdf"), 1))).status, 403);
		assert.equal((await get(chat.id, q(FIXTURE, 4))).status, 400);
		assert.equal((await get(chat.id, q(FIXTURE, "x"))).status, 400);
		assert.equal((await get(chat.id, `path=${encodeURIComponent(FIXTURE)}`)).status, 400);
	});

	it("follows the current file access: an excluded folder is refused, even when cached", async () => {
		const { writeSettings } = await import("../src/store/settings.ts");
		const chat = createChat("Restricted slides");
		saveMessages(chat.id, [toolResultMessage(details())]);
		assert.equal((await get(chat.id, q(FIXTURE, 1))).status, 200);
		try {
			writeSettings({ agent: { fileAccess: { restricted: true, folders: [TMP_DATA] } } });
			assert.equal((await get(chat.id, q(FIXTURE, 1))).status, 403, "cached page");
			assert.equal((await get(chat.id, q(FIXTURE, 3))).status, 403);
			writeSettings({ agent: { fileAccess: { restricted: true, folders: [path.dirname(FIXTURE)] } } });
			assert.equal((await get(chat.id, q(FIXTURE, 1))).status, 200, "allowed again");
		} finally {
			writeSettings({ agent: { fileAccess: { restricted: false, folders: [] } } });
		}
	});
});
