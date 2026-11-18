/**
 * THE SLIDE INDEX (owner, 2026-11-18): one keynote per page, built once per
 * PDF version and saved beside the deck's renders; text keynotes are free,
 * picture slides go to the (injected) Vision describer in batches; the
 * first lookup waits for the whole build; failures fall back without
 * saving; concurrent lookups share one build; the slide_index tool lists
 * or searches.
 *
 * Isolated LH_DATA_DIR, set before any config-loading import (dynamic
 * imports below — the show-slide test's discipline). Decks are hand-built
 * with the tiny-pdf helper so each page's text is exact.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-slide-index-data-"));
process.env.LH_DATA_DIR = TMP_DATA;
const TMP_DECKS = fs.mkdtempSync(path.join(os.tmpdir(), "lh-slide-index-decks-"));

type Mod = typeof import("../src/agent/slide-index.ts");
type ToolResult = { content: { type: string; text?: string }[]; details: unknown };
let mod: Mod;
let slideDeckDir: (abs: string) => string;
let toolFor: typeof import("../src/agent/tools/slide-index.ts").slideIndexToolFor;

before(async () => {
	mod = await import("../src/agent/slide-index.ts");
	({ slideDeckDir } = await import("../src/agent/slides.ts"));
	({ slideIndexToolFor: toolFor } = await import("../src/agent/tools/slide-index.ts"));
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
	fs.rmSync(TMP_DECKS, { recursive: true, force: true });
});

let deckSeq = 0;
/** p1 text, p2 picture only, p3 short title + picture, p4 text. */
function writeDeck(extra = ""): string {
	const file = path.join(TMP_DECKS, `deck-${++deckSeq}.pdf`);
	fs.writeFileSync(
		file,
		tinyPdf([
			{ runs: [{ text: "Long-term potentiation", x: 72, y: 700, size: 24 }, { text: "Strong stimulation strengthens a hippocampal synapse", x: 72, y: 650 }] },
			{ image: true },
			{ image: true, runs: [{ text: "Diagram", x: 72, y: 720, size: 18 }] },
			{ runs: [{ text: "NMDA receptor", x: 72, y: 700, size: 24 }, { text: `Magnesium block lifts only with strong depolarization ${extra}`, x: 72, y: 650 }] },
		]),
	);
	return file;
}

/** A scripted describer that records the pages it was asked about. */
function scripted(reply: (pages: number[]) => Map<number, string>) {
	const calls: number[][] = [];
	const describer: import("../src/agent/slide-index.ts").KeynoteDescriber = async (slides) => {
		const pages = slides.map((s) => s.page);
		calls.push(pages);
		for (const s of slides) assert.ok(s.png.length > 100, "picture slides are sent as rendered PNGs");
		return reply(pages);
	};
	return { describer, calls };
}
const describeAll = (pages: number[]) => new Map(pages.map((p) => [p, `Picture keynote ${p}`]));

describe("keynote helpers", () => {
	it("textKeynote: title + first key line; empty for thin pages", () => {
		assert.equal(mod.textKeynote("# Memory systems\n- Declarative vs procedural memory\n- more"), "Memory systems — Declarative vs procedural memory");
		assert.equal(mod.textKeynote("Diagram"), "");
		assert.ok(mod.textKeynote(`# ${"x".repeat(400)}`).length <= mod.KEYNOTE_MAX);
	});

	it("parseKeynotes accepts p12:, page 12 -, slide 12 — forms", () => {
		const m = mod.parseKeynotes("p2: Gill withdrawal reflex circuit\npage 3 - Water maze graph\nSlide 4 — Engram cells\nnoise");
		assert.deepEqual([...m.entries()], [[2, "Gill withdrawal reflex circuit"], [3, "Water maze graph"], [4, "Engram cells"]]);
	});

	it("parseKeynotes unwraps a fully quoted keynote but keeps a quoted title intact", () => {
		const m = mod.parseKeynotes('p1: "Engram cells"\np2: "Human Hippocampus" brain illustration');
		assert.equal(m.get(1), "Engram cells");
		assert.equal(m.get(2), '"Human Hippocampus" brain illustration');
	});

	it("splitPages reads pdfExtract's page headers", () => {
		const m = mod.splitPages("--- Page 1 ---\nA\n--- Page 2 ---\n\n--- Page 3 ---\nC");
		assert.deepEqual([...m.entries()], [[1, "A"], [2, ""], [3, "C"]]);
	});
});

describe("slideIndex", () => {
	it("text pages use their text; picture pages go to the describer in one batch; the index is saved", async () => {
		const deck = writeDeck();
		const { describer, calls } = scripted(describeAll);
		const index = await mod.slideIndex(deck, describer);
		assert.equal(index.pageCount, 4);
		assert.deepEqual(calls, [[2, 3]], "only the picture slides, batched");
		assert.deepEqual(index.slides.map((s) => [s.page, s.source]), [[1, "text"], [2, "model"], [3, "model"], [4, "text"]]);
		assert.match(index.slides[0]!.keynote, /^Long-term potentiation — Strong stimulation/);
		assert.equal(index.slides[1]!.keynote, "Picture keynote 2");
		assert.ok(fs.existsSync(path.join(slideDeckDir(deck), "index.json")), "saved beside the deck's renders");
	});

	it("a saved index is reused without calling the describer", async () => {
		const deck = writeDeck();
		await mod.slideIndex(deck, scripted(describeAll).describer);
		const second = scripted(describeAll);
		const again = await mod.slideIndex(deck, second.describer);
		assert.equal(second.calls.length, 0);
		assert.equal(again.slides[2]!.keynote, "Picture keynote 3");
	});

	it("a changed PDF gets a fresh index", async () => {
		const deck = writeDeck();
		await mod.slideIndex(deck, scripted(describeAll).describer);
		const before = slideDeckDir(deck);
		fs.writeFileSync(deck, fs.readFileSync(writeDeck("now edited")));
		fs.utimesSync(deck, new Date(), new Date(Date.now() + 5000));
		assert.notEqual(slideDeckDir(deck), before, "new file version, new cache folder");
		const rebuilt = scripted(describeAll);
		const index = await mod.slideIndex(deck, rebuilt.describer);
		assert.equal(rebuilt.calls.length, 1);
		assert.match(index.slides[3]!.text, /now edited/);
	});

	it("pages the model leaves out get the fallback keynote", async () => {
		const deck = writeDeck();
		const index = await mod.slideIndex(deck, scripted(() => new Map([[2, "Only two"]])).describer);
		assert.equal(index.slides[1]!.keynote, "Only two");
		assert.equal(index.slides[2]!.keynote, mod.NO_KEYNOTE);
		assert.equal(index.slides[2]!.source, "none");
	});

	it("a failed model request falls back and is NOT saved, so the next lookup retries", async () => {
		const deck = writeDeck();
		const failing: import("../src/agent/slide-index.ts").KeynoteDescriber = async () => {
			throw new Error("model down");
		};
		const first = await mod.slideIndex(deck, failing);
		assert.equal(first.slides[1]!.keynote, mod.NO_KEYNOTE);
		assert.equal(fs.existsSync(path.join(slideDeckDir(deck), "index.json")), false);
		const retry = scripted(describeAll);
		const second = await mod.slideIndex(deck, retry.describer);
		assert.equal(retry.calls.length, 1);
		assert.equal(second.slides[1]!.keynote, "Picture keynote 2");
	});

	it("no Vision model: text keynotes only, not saved", async () => {
		const deck = writeDeck();
		const index = await mod.slideIndex(deck, undefined);
		assert.equal(index.slides[0]!.source, "text");
		assert.equal(index.slides[1]!.keynote, mod.NO_KEYNOTE);
		assert.equal(fs.existsSync(path.join(slideDeckDir(deck), "index.json")), false);
	});

	it("concurrent lookups of one deck share a single build", async () => {
		const deck = writeDeck();
		const { describer, calls } = scripted(describeAll);
		const [a, b] = await Promise.all([mod.slideIndex(deck, describer), mod.slideIndex(deck, describer)]);
		assert.equal(calls.length, 1);
		assert.deepEqual(a.slides.map((s) => s.keynote), b.slides.map((s) => s.keynote));
	});

	it("searchSlides ranks by matched terms across keynote and page text", async () => {
		const deck = writeDeck();
		const index = await mod.slideIndex(deck, scripted(describeAll).describer);
		assert.deepEqual(mod.searchSlides(index, "NMDA").map((s) => s.page), [4]);
		assert.deepEqual(mod.searchSlides(index, "magnesium").map((s) => s.page), [4], "page text, not just the keynote");
		assert.deepEqual(mod.searchSlides(index, "strong synapse").map((s) => s.page), [1, 4], "two hits outrank one");
		assert.deepEqual(mod.searchSlides(index, "photosynthesis"), []);
	});
});

describe("the slide_index tool", () => {
	const run = (input: Record<string, unknown>) =>
		toolFor(undefined).execute("call-1", input as never, undefined) as Promise<ToolResult>;
	const text = (r: ToolResult) => r.content.map((c) => c.text ?? "").join("");

	it("lists every slide without a query, and only matches with one", async () => {
		const deck = writeDeck();
		const all = text(await run({ path: deck }));
		assert.match(all, /Slide index of deck-\d+\.pdf \(4 slides\):/);
		assert.match(all, /p\.1 {2}Long-term potentiation/);
		assert.match(all, /p\.4 {2}NMDA receptor/);
		const hit = text(await run({ path: deck, query: "NMDA" }));
		assert.match(hit, /matching "NMDA" \(1 of 4\)/);
		assert.doesNotMatch(hit, /p\.1 /);
		const miss = text(await run({ path: deck, query: "photosynthesis" }));
		assert.match(miss, /No slide in deck-\d+\.pdf mentions "photosynthesis"/);
	});

	it("refuses non-PDFs and missing files", async () => {
		const notes = path.join(TMP_DECKS, "notes.txt");
		fs.writeFileSync(notes, "x");
		await assert.rejects(run({ path: notes }), /only reads PDF files/);
		await assert.rejects(run({ path: path.join(TMP_DECKS, "missing.pdf") }), /File not found/);
	});
});
