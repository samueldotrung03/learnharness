/**
 * A planning turn runs at the strong slot's planThinkingLevel. The server
 * resolves the conversation again just before it accepts the input, and that
 * second look must use the same level: otherwise every message sent between
 * the probe and the plan is refused as "selected model changed" (412).
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage } from "@earendil-works/pi-ai";

const data = await mkdtemp(path.join(tmpdir(), "lh-planning-admission-"));
process.env.LH_DATA_DIR = data;
process.env.LH_AUTH_FILE = path.join(data, "auth.json");
process.env.OPENROUTER_API_KEY = "test-placeholder";
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { handleChatInput } = await import("../src/server/chat-handler.ts");
const { runningTurn } = await import("../src/server/turn-runs.ts");
test.after(() => rm(data, { recursive: true, force: true }));

const strong = { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" }, thinkingLevel: "low" as const, planThinkingLevel: "high" as const };

for (const probed of [true, false]) {
	test(`a message is accepted ${probed ? "while planning" : "while probing"} when the planning level differs`, async () => {
		writeSettings({ graph: { enabled: false }, models: { strong } });
		const chat = chatStore.createChat("Planning");
		const at = Date.now();
		if (probed) chatStore.saveMessages(chat.id, [
			{ id: "u1", role: "user", content: "Teach me limits", timestamp: at },
			{ id: "a1", role: "assistant", content: [{ type: "toolCall", id: "p1", name: "probe_done", arguments: { goal: "limits", assessment: "ready" } }], stopReason: "toolUse", timestamp: at + 1 },
			{ id: "r1", role: "toolResult", toolCallId: "p1", toolName: "probe_done", content: [{ type: "text", text: "ok" }], isError: false, timestamp: at + 2 },
		] as never);
		const faux = createFauxCore({});
		faux.setResponses([fauxAssistantMessage("Noted.")]);
		let level: string | undefined;
		const response = await handleChatInput(chat.id, { type: "text", text: "Use physical examples" }, (opts) => {
			level = (opts.engine as { level?: string } | undefined)?.level ?? (opts as { thinkingLevel?: string }).thinkingLevel;
			return createTeacherAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {}, searchAvailable: false } as never, { ...opts, engine: { model: faux.getModel(), streamFn: faux.streamSimple } });
		});
		assert.equal(response.status, 200, response.ok ? "" : await response.text());
		const turn = runningTurn(chat.id);
		if (turn) await new Response(turn.subscribe()).text();
		assert.ok(JSON.stringify(chatStore.getChat(chat.id)!.messages).includes("Use physical examples"));
		assert.equal(level, probed ? "high" : "low");
	});
}
