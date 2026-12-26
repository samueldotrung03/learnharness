/**
 * query_sessions copies every saved session into a small in-memory database.
 * A long history must stay searchable, and one too large for the memory
 * limit must give an honest partial answer instead of failing.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { sessionSqlSetup } from "../src/server/session-query/evidence.ts";
import { runSessionSql, type SessionSqlBatch } from "../src/server/session-query/runtime.ts";

const MESSAGES = 80;
// Long enough that a wasteful table layout gives each message its own page.
const PROSE = "limits and derivatives ".repeat(53);

async function* history(sessions: number): AsyncGenerator<SessionSqlBatch> {
	for (let s = 0; s < sessions; s++) {
		const id = `chat_${s}`;
		yield {
			sessions: [[id, `Session ${s}`, "teach", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"]],
			events: Array.from({ length: MESSAGES }, (_, i) => [
				id, i, 0, `m${i}`, i, i % 2 ? "tutor_text" : "learner_text", i === 0 ? `marker ${s} ${PROSE}` : PROSE,
				...Array<null>(20).fill(null),
			]),
			side_messages: [],
		};
	}
}
const ask = (sessions: number, sql: string) => runSessionSql(sessionSqlSetup, () => history(sessions), sql, undefined, 30_000);

test("a history of 700 long sessions is searched completely", async () => {
	const result = await ask(700, "SELECT count(*), sum(text LIKE 'marker 0 %'), sum(text LIKE 'marker 699 %') FROM events");
	assert.deepEqual(result.rows, [[700 * MESSAGES, 1, 1]]);
	assert.deepEqual(result.coverage, { sessions: 700, skipped: 0, complete: true, scanFinished: true });
});

test("a history beyond the memory limit answers from the sessions that fit and says so", async () => {
	const result = await ask(1_600, "SELECT (SELECT count(*) FROM sessions), count(*), sum(text LIKE 'marker 0 %') FROM events");
	const { sessions, complete, scanFinished } = result.coverage;
	assert.equal(complete, false);
	assert.equal(scanFinished, false, "tells dropped older sessions apart from unreadable ones");
	assert.ok(sessions >= 700 && sessions < 1_600, `${sessions} sessions fit`);
	assert.deepEqual(result.rows, [[sessions, sessions * MESSAGES, 1]], "coverage counts exactly the loaded sessions");
});

test("one session too large to ever fit is skipped, not a barrier to the older ones", async () => {
	// The second size fits the budget alone, but not next to the empty tables.
	for (const bytes of [50 * 1024 * 1024, 48 * 1024 * 1024 - 200]) {
		const huge: SessionSqlBatch = { side_messages: [["chat_huge", "t", 0, "m", 0, "user", "x".repeat(bytes), null, null, null]] };
		const result = await runSessionSql(sessionSqlSetup, async function* () { yield huge; yield* history(2); }, "SELECT count(*) FROM sessions", undefined, 30_000);
		assert.deepEqual(result.rows, [[2]]);
		assert.deepEqual(result.coverage, { sessions: 2, skipped: 1, complete: false, scanFinished: true });
	}
});

test("a full history can still be sorted, joined and compared by whole text", async () => {
	for (const sql of [
		"SELECT session_id, text FROM events ORDER BY at_ms DESC",
		"SELECT s.title, e.text FROM events e JOIN sessions s ON s.session_id=e.session_id ORDER BY e.text, s.title",
		"SELECT count(DISTINCT text || session_id || message_index) FROM events",
	]) assert.ok((await ask(1_600, sql)).rows.length > 0, sql);
});

test("a query needing too much memory says how to narrow it", async () => {
	await assert.rejects(
		ask(700, "SELECT a.text || b.text AS pair FROM events a JOIN events b ON b.message_index=a.message_index ORDER BY pair"),
		/too much memory.*WHERE/,
	);
});

test("comparing whole messages works at the length that wastes the most memory", async () => {
	// Just over 1,000 bytes, SQLite's comparison index gives each message a page of its own.
	const rows = async function* (): AsyncGenerator<SessionSqlBatch> {
		for (let s = 0; s < 1_600; s++) yield {
			sessions: [[`chat_${s}`, "S", "teach", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"]],
			events: Array.from({ length: MESSAGES }, (_, i) => [
				`chat_${s}`, i, 0, `m${i}`, i, "tutor_text", `${s * MESSAGES + i} `.padEnd(1_004, "x"), ...Array<null>(20).fill(null),
			]),
		};
	};
	const result = await runSessionSql(sessionSqlSetup, rows, "SELECT count(DISTINCT text) FROM events", undefined, 30_000);
	assert.deepEqual(result.rows, [[result.coverage.sessions * MESSAGES]]);
});

test("a query building one enormous value is refused with the same advice, not a crash", async () => {
	for (const sql of ["SELECT zeroblob(700000000)", "SELECT printf('%.*c', 300000000, 'x')", "SELECT length(group_concat(text)) FROM events"]) {
		await assert.rejects(ask(700, sql), /too much memory.*WHERE/, sql);
	}
});

test("the largest message that can load is still stored and read", async () => {
	const size = 47 * 1024 * 1024;
	const large = async function* (): AsyncGenerator<SessionSqlBatch> {
		yield { side_messages: [["chat_large", "t", 0, "m", 0, "user", "x".repeat(size), null, null, null]] };
	};
	const result = await runSessionSql(sessionSqlSetup, large, "SELECT length(text), text FROM side_messages", undefined, 30_000);
	assert.equal(result.rows[0]![0], size);
	assert.deepEqual(result.coverage, { sessions: 1, skipped: 0, complete: true, scanFinished: true });
});
