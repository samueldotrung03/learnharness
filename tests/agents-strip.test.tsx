/**
 * The agents diagram's state fold (owner, 2026-11-17): running lights,
 * red for a failed last run (until the next run), idle otherwise.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { JobRecord } from "../src/core/contracts.ts";
import { agentNodeStates } from "../components/agents-strip.tsx";

function job(kind: JobRecord["kind"], status: JobRecord["status"], createdAt: string, model?: string): JobRecord {
	return {
		id: `job_${kind}_${createdAt}`,
		kind,
		chatId: "c",
		toolCallId: `call_${createdAt}`,
		status,
		activity: "",
		createdAt,
		updatedAt: createdAt,
		...(model ? { usage: { model } as JobRecord["usage"] } : {}),
	} as JobRecord;
}

const base = { busy: false, failedTurn: false, conversationNode: "teacher" as const, turnStart: null, jobs: [], extractions: [] };

describe("agentNodeStates", () => {
	it("with no turn running, only \"You\" is lit (the lesson waits on the learner)", () => {
		const { state } = agentNodeStates(base);
		assert.equal(state.learner, "running");
		assert.ok(Object.entries(state).every(([id, s]) => id === "learner" || s === "idle"));
	});

	it("\"You\" dims while a conversation turn runs", () => {
		assert.equal(agentNodeStates({ ...base, busy: true }).state.learner, "idle");
	});

	it("a running turn lights the phase's conversation agent", () => {
		assert.equal(agentNodeStates({ ...base, busy: true, conversationNode: "prober", turnStart: 5 }).state.prober, "running");
		const teach = agentNodeStates({ ...base, busy: true, turnStart: 5 });
		assert.equal(teach.state.teacher, "running");
		assert.equal(teach.state.prober, "idle");
		assert.equal(teach.since.teacher, 5);
	});

	it("a failed last turn turns the conversation agent red until a turn runs", () => {
		assert.equal(agentNodeStates({ ...base, failedTurn: true }).state.teacher, "error");
		assert.equal(agentNodeStates({ ...base, failedTurn: true, busy: true }).state.teacher, "running");
	});

	it("running jobs light their helper and carry the job's model", () => {
		const { state, model, since } = agentNodeStates({ ...base, jobs: [job("pdf", "running", "2026-11-18T06:00:00.000Z", "claude-code:sonnet")] });
		assert.equal(state.pdf, "running");
		assert.equal(model.pdf, "claude-code:sonnet");
		assert.equal(since.pdf, Date.parse("2026-11-18T06:00:00.000Z"));
	});

	it("a helper is red only when its LATEST job failed", () => {
		const failedThenOk = [job("pdf", "error", "2026-11-18T06:00:00.000Z"), job("pdf", "done", "2026-11-18T06:05:00.000Z")];
		assert.equal(agentNodeStates({ ...base, jobs: failedThenOk }).state.pdf, "idle");
		const okThenFailed = [job("research", "done", "2026-11-18T06:00:00.000Z"), job("research", "error", "2026-11-18T06:05:00.000Z")];
		assert.equal(agentNodeStates({ ...base, jobs: okThenFailed }).state.research, "error");
		const failedThenRunning = [job("demo", "error", "2026-11-18T06:00:00.000Z"), job("demo", "running", "2026-11-18T06:05:00.000Z")];
		assert.equal(agentNodeStates({ ...base, jobs: failedThenRunning }).state.demo, "running");
	});

	it("plugin background jobs light the Plugin node and name the plugin", () => {
		const plugin = (status: JobRecord["status"], createdAt: string, label?: string): JobRecord => ({
			...job("plugin", status, createdAt),
			plugin: { pluginId: "coding-questions", toolName: "run_code", workerId: "w", requestId: "r", ...(label ? { label } : {}) },
		});
		const running = agentNodeStates({ ...base, jobs: [plugin("running", "2026-11-18T06:00:00.000Z", "Run code")] });
		assert.equal(running.state.plugin, "running");
		assert.equal(running.pluginName, "Run code");
		const failed = agentNodeStates({ ...base, jobs: [plugin("error", "2026-11-18T06:00:00.000Z")] });
		assert.equal(failed.state.plugin, "error");
		assert.equal(failed.pluginName, "coding-questions", "falls back to the plugin id");
		assert.equal(agentNodeStates(base).pluginName, undefined);
	});

	it("extraction phases light the extractor or the auditor", () => {
		assert.equal(agentNodeStates({ ...base, extractions: [{ chatId: "c", phase: "extracting", startedAt: 1 }] }).state.extractor, "running");
		const auditing = agentNodeStates({ ...base, extractions: [{ chatId: "c", phase: "auditing", startedAt: 1 }] });
		assert.equal(auditing.state.auditor, "running");
		assert.equal(auditing.state.extractor, "idle");
		assert.equal(agentNodeStates({ ...base, extractions: [{ chatId: "c", phase: "queued", startedAt: 1 }] }).state.extractor, "idle");
	});
});
