/**
 * Planning-turn thinking (owner, 2026-11-17): the strong slot's optional
 * planThinkingLevel runs ONLY the turns that start after the probe
 * concluded and before the plan first lands on the map. Probing, teaching,
 * the go-ahead and plan change requests keep the normal level. New
 * sessions are stamped with the plan level at birth; an in-chat thinking
 * pick removes it, so the pick then wins on every turn (owner rulings).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LhMessage } from "../src/core/native-messages.ts";
import { isPlanningTurn } from "../src/core/phases.ts";
import { resolveConversationSpec, resolveSlot } from "../src/core/settings-resolution.ts";
import { sanitizeUserSettings } from "../src/core/settings.ts";
import { parseModelsSettingsBody, parseSettingsBody } from "../src/server/settings-body.ts";
import { composePlanThinking, composeSlotModel } from "../components/settings/agent-section.tsx";

let seq = 0;
function call(name: string, args: Record<string, unknown> = {}): LhMessage {
	seq++;
	return {
		id: `a_${seq}`,
		role: "assistant",
		content: [{ type: "toolCall", id: `call_${name}_${seq}`, name, arguments: args }],
		stopReason: "toolUse",
		timestamp: Date.now(),
	} as unknown as LhMessage;
}
function result(of: LhMessage, details?: unknown, isError = false): LhMessage {
	const block = (of as unknown as { content: Array<{ id: string; name: string }> }).content[0]!;
	return {
		id: `tr_${block.id}`,
		role: "toolResult",
		toolCallId: block.id,
		toolName: block.name,
		content: [{ type: "text", text: "ok" }],
		details,
		isError,
		timestamp: Date.now(),
	} as unknown as LhMessage;
}

describe("isPlanningTurn", () => {
	const probe = call("probe_done");
	const probed = [probe, result(probe)];

	it("is false while probing", () => {
		assert.equal(isPlanningTurn([]), false);
		assert.equal(isPlanningTurn([probe]), false, "an unconcluded probe_done is still probing");
	});

	it("is true once the probe concluded and no plan exists yet (incl. job wake-ups)", () => {
		assert.equal(isPlanningTurn(probed), true);
		const pdf = call("pdf");
		assert.equal(isPlanningTurn([...probed, pdf, result(pdf)]), true);
	});

	it("a failed plan_init does not end planning", () => {
		const init = call("plan_init");
		assert.equal(isPlanningTurn([...probed, init, result(init, { ok: false })]), true);
		assert.equal(isPlanningTurn([...probed, init, result(init, undefined, true)]), true);
	});

	it("is false after the plan landed (go-ahead / change requests) and while teaching", () => {
		const init = call("plan_init");
		const built = [...probed, init, result(init, { ok: true, nodeIds: ["a"] })];
		assert.equal(isPlanningTurn(built), false);
		assert.equal(isPlanningTurn([...built, call("quiz", { question: "q", nodeId: "a" })]), false);
	});
});

describe("resolveConversationSpec with planning", () => {
	const strong = { provider: "claude-code", id: "opus", thinkingLevel: "medium" as const, planThinkingLevel: "high" as const };

	it("planning turns resolve the plan level; others the slot level", () => {
		assert.equal(resolveConversationSpec(undefined, strong, true)?.thinkingLevel, "high");
		assert.equal(resolveConversationSpec(undefined, strong, false)?.thinkingLevel, "medium");
		assert.equal(resolveConversationSpec(undefined, strong)?.thinkingLevel, "medium", "default is not planning");
	});

	it("unset plan level falls back to the slot level", () => {
		const plain = { provider: "claude-code", id: "opus", thinkingLevel: "medium" as const };
		assert.equal(resolveConversationSpec(undefined, plain, true)?.thinkingLevel, "medium");
	});

	it("a session stamped with a plan level uses it for planning turns only", () => {
		const stamped = { model: { provider: "claude-code", id: "opus" }, thinkingLevel: "medium" as const, planThinkingLevel: "high" as const };
		assert.equal(resolveConversationSpec(stamped, null, true)?.thinkingLevel, "high");
		assert.equal(resolveConversationSpec(stamped, null, false)?.thinkingLevel, "medium");
	});

	it("the chat's own pick wins on every turn, planning included", () => {
		assert.equal(resolveConversationSpec({ thinkingLevel: "low" }, strong, true)?.thinkingLevel, "low");
		assert.equal(resolveConversationSpec({ thinkingLevel: "low" }, strong, false)?.thinkingLevel, "low");
	});

	it("resolveSlot carries the plan level", () => {
		const slot = resolveSlot({ model: { provider: "claude-code", id: "opus" }, thinkingLevel: "medium", planThinkingLevel: "high" });
		assert.equal(slot?.planThinkingLevel, "high");
		assert.equal("planThinkingLevel" in (resolveSlot({ model: { provider: "p", id: "m" } }) ?? {}), false);
	});
});

describe("planThinkingLevel storage", () => {
	it("the sanitizer keeps a valid strong plan level and drops it elsewhere or when invalid", () => {
		const out = sanitizeUserSettings({
			version: 1,
			models: {
				strong: { model: { provider: "p", id: "m" }, thinkingLevel: "medium", planThinkingLevel: "high" },
				cheap: { model: { provider: "p", id: "m" }, planThinkingLevel: "high" },
				vision: { model: { provider: "p", id: "m" }, planThinkingLevel: "bogus" },
			},
		});
		assert.equal(out?.models?.strong?.planThinkingLevel, "high");
		assert.equal(out?.models?.cheap?.planThinkingLevel, undefined);
		assert.equal(out?.models?.vision?.planThinkingLevel, undefined);
	});

	it("the chat settings parser accepts a session plan level", () => {
		const ok = parseSettingsBody({ model: { provider: "p", id: "m" }, thinkingLevel: "medium", planThinkingLevel: "high" });
		assert.equal(ok.ok && ok.settings.planThinkingLevel, "high");
		assert.equal(parseSettingsBody({ planThinkingLevel: 1 }).ok, false);
	});

	it("the write parser accepts it on strong only", () => {
		const ok = parseModelsSettingsBody({ strong: { model: { provider: "p", id: "m" }, planThinkingLevel: "high" } });
		assert.equal(ok.ok && ok.settings.strong?.planThinkingLevel, "high");
		const onCheap = parseModelsSettingsBody({ cheap: { model: { provider: "p", id: "m" }, planThinkingLevel: "high" } });
		assert.equal(onCheap.ok, false);
		const notString = parseModelsSettingsBody({ strong: { model: { provider: "p", id: "m" }, planThinkingLevel: 3 } });
		assert.equal(notString.ok, false);
	});
});

describe("settings composers", () => {
	const models = { strong: { model: { provider: "p", id: "m" }, thinkingLevel: "medium" as const, planThinkingLevel: "high" as const } };

	it("changing Strong's model or level keeps the plan level", () => {
		assert.equal(composeSlotModel(models, "strong", "p", "m2", "low").strong?.planThinkingLevel, "high");
	});

	it("composePlanThinking sets and clears the field", () => {
		assert.equal(composePlanThinking({ strong: { model: { provider: "p", id: "m" } } }, "high").strong?.planThinkingLevel, "high");
		const cleared = composePlanThinking(models, undefined);
		assert.equal("planThinkingLevel" in (cleared.strong ?? {}), false);
		assert.equal(cleared.strong?.thinkingLevel, "medium");
	});
});
