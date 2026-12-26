import type { ChatRecord, LhMessage } from "learnharness-plugin-api";

const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
type SideChatThread = NonNullable<ChatRecord["sideChats"]>[number];
export const said = (text: string) => ({ type: "text", text });
export const call = (id: string, name: string, args: unknown) => ({ type: "toolCall", id, name, arguments: args });
export const user = (id: string, text: string) => ({ id, role: "user", content: text, timestamp: 1 }) as LhMessage;
export const assistant = (id: string, ...content: unknown[]) =>
  ({ id, role: "assistant", api: "openai-completions", provider: "custom", model: "m", usage, stopReason: "stop", content, timestamp: 1 }) as unknown as LhMessage;
export const result = (id: string, toolCallId: string, toolName: string, details: unknown) =>
  ({ id, role: "toolResult", toolCallId, toolName, content: [], details, isError: false, timestamp: 1 }) as unknown as LhMessage;
export const side = (messages: [id: string, role: "user" | "assistant", text: string, extra?: object][]) =>
  ({ id: "side", anchor: { messageId: "after", partId: "after", blockIndex: 0 }, open: false, createdAt: "",
    messages: messages.map(([id, role, text, extra]) => ({ id, role, text, at: "", ...extra })) }) as unknown as SideChatThread;
export const chat = (messages: LhMessage[], extra: Partial<ChatRecord> = {}): ChatRecord =>
  ({ id: "chat_1", title: "How neurons fire", createdAt: "2026-12-25T21:40:00.000Z", updatedAt: "2026-12-25T22:00:00.000Z", messages, ...extra });

/** Opening questions, a plan, one answered quiz and a closing passage. */
export const lesson = chat([
  user("u1", "Teach me neurons"),
  assistant("probe", said("OPENING question"), call("c1", "probe_done", {})),
  result("probe-result", "c1", "probe_done", { ok: true }),
  assistant("plan", said("THE_PLAN"), call("c2", "plan_init", {})),
  result("plan-result", "c2", "plan_init", { ok: true }),
  user("go", "Go ahead"),
  assistant("quiz1", said("Neurons fire past a threshold."), call("c3", "quiz", {
    nodeId: "n1", question: "What triggers a spike?", options: ["Hunger", "A threshold"], correctAnswer: "A threshold", explanation: "It must pass a threshold.",
  })),
  result("answer1", "c3", "quiz", { kind: "quiz", questionText: "What triggers a spike?", answers: [{ label: "Hunger" }], correct: false, answeredAt: "2026-12-25T21:50:00.000Z" }),
  assistant("after", said("Then sodium rushes in.")),
]);
