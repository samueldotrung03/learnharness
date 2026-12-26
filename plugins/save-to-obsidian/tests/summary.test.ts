import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelCatalogResponse, PluginInference, PluginInferenceRequest } from "learnharness-plugin-api";
import { modelOptions, suggest } from "../src/summary.ts";

const model = { provider: "custom", id: "m" };
const topics = [{ name: "Biology", path: "Topics/Biology" }, { name: "Graphs", path: "Topics/Graphs" }];
const catalog = (contextWindow: number | null = 100_000) => ({
  models: [{ id: "m", name: "Model M", provider: "custom", contextWindow }, { id: "g", name: "G", provider: "antigravity" }, { id: "x", name: "X", provider: "off" }],
  providers: [{ id: "custom", keyPresent: true }, { id: "antigravity", keyPresent: true }, { id: "off", keyPresent: false }],
}) as unknown as ModelCatalogResponse;
const good = JSON.stringify({ summary: "- A neuron fires past a threshold.", topics: ["biology", "Ion Channels", "ion channels", ""] });

type Reply = string | { stopReason: string; errorMessage?: string; text?: string };
function fake(replies: Reply[] | ((request: PluginInferenceRequest) => Reply), contextWindow?: number | null) {
  const requests: PluginInferenceRequest[] = [];
  const inference = { catalog: async () => catalog(contextWindow), async complete(request: PluginInferenceRequest) {
    requests.push(request);
    const reply = typeof replies === "function" ? replies(request) : replies[requests.length - 1] ?? "unexpected call";
    const { text = "", ...rest } = typeof reply === "string" ? { text: reply, stopReason: "stop" } : reply;
    return { role: "assistant", content: [{ type: "thinking", thinking: "hm" }, { type: "text", text }], ...rest };
  } } as unknown as PluginInference;
  const run = (extra: Partial<Parameters<typeof suggest>[0]> = {}) => suggest({ inference, model, shape: "teaching", topics, earlier: "", signal: new AbortController().signal,
    parts: [{ text: "Tutor: Neurons fire past a threshold.", ids: ["a"] }, { text: "Answer: Hunger (wrong)", ids: ["b"] }], ...extra });
  return { requests, run };
}
const sent = (request: PluginInferenceRequest) => JSON.stringify(request.context);

test("returns a summary with known and new topics", async () => {
  const { requests, run } = fake(["```json\n" + good + "\n```"]);
  assert.deepEqual(await run({ earlier: "- Saved before." }), {
    summary: "- A neuron fires past a threshold.", covered: ["a", "b"],
    topics: [{ name: "Biology", isNew: false }, { name: "Ion Channels", isNew: true }],
  });
  assert.equal(requests.length, 1);
  assert.deepEqual([requests[0]!.model, requests[0]!.purpose], [model, "user"]);
  for (const text of ["Biology", "Graphs", "fire past a threshold", "Hunger (wrong)", "- Saved before."]) assert.ok(sent(requests[0]!).includes(text), text);
  assert.match(requests[0]!.context.systemPrompt!, /stating the ideas the tutor taught/);
});

test("asks about problems for practice", async () => {
  const { requests, run } = fake([good]);
  await run({ shape: "practice" });
  assert.match(requests[0]!.context.systemPrompt!, /which problems were done, what went wrong and what to remember/);
});

test("does not ask the AI when there is nothing to summarize", async () => {
  const { requests, run } = fake([]);
  assert.deepEqual(await run({ parts: [] }), { summary: "", topics: [], covered: [] });
  assert.equal(requests.length, 0);
});

test("asks once more after an unusable reply, then stops", async () => {
  const second = fake(["Sure! Here you go", good]);
  assert.ok((await second.run()).summary);
  assert.equal(second.requests.length, 2);
  const never = fake(["{}", '{"summary":" ","topics":[]}', good]);
  await assert.rejects(never.run(), { message: "The AI's reply could not be used. Try again." });
  assert.equal(never.requests.length, 2);
});

test("keeps math whose backslashes were not escaped", async () => {
  const { run } = fake(['{"summary": "- $\\sum x \\frac{1}{2} \\theta \\\\beta$\\n\\t- nested", "topics": []}']);
  assert.equal((await run()).summary, "- $\\sum x \\frac{1}{2} \\theta \\beta$\n\t- nested");
});

test("never returns a partial answer", async () => {
  await assert.rejects(fake([{ stopReason: "length", text: good }]).run(), /cut short/);
  await assert.rejects(fake([{ stopReason: "error", errorMessage: "Out of credit", text: good }]).run(), /Out of credit/);
});

test("shows the provider's sentence instead of its raw reply", async () => {
  for (const errorMessage of ['400: {"message":"Out of credit"}', '429 {"type":"error","error":{"type":"billing","message":"Out of credit"}}', '{"error":"Out of credit"}'])
    await assert.rejects(fake([{ stopReason: "error", errorMessage }]).run(), { message: "Out of credit" });
  await assert.rejects(fake([{ stopReason: "error", errorMessage: "Bad {reply" }]).run(), { message: "Bad {reply" });
});

test("summarizes a long lesson in parts without losing any", async () => {
  const parts = Array.from({ length: 12 }, (_, index) => ({ text: `<<${index}>> ${"word ".repeat(120)}`, ids: [`m${index}`] }));
  const { requests, run } = fake(request => sent(request).includes("<<") ? '{"summary":"- part","topics":["Graphs"]}' : good, 1000);
  const answer = await run({ parts });
  assert.equal(answer.summary, "- A neuron fires past a threshold.");
  assert.equal(answer.covered.length, 12);
  for (let index = 0; index < 12; index++) assert.equal(requests.filter(request => sent(request).includes(`<<${index}>>`)).length, 1, `part ${index}`);
  assert.ok(requests.length > 3);
});

test("splits one very long message", async () => {
  const paragraphs = Array.from({ length: 9 }, (_, index) => `<<${index}>> ${"word ".repeat(150)}`);
  const { requests, run } = fake(request => sent(request).includes("<<") ? '{"summary":"- part","topics":[]}' : good, 1000);
  await run({ parts: [{ text: paragraphs.join("\n\n"), ids: ["a"] }] });
  for (const index of paragraphs.keys()) assert.equal(requests.filter(request => sent(request).includes(`<<${index}>>`)).length, 1);
  const solid = fake(request => sent(request).includes("xxx") ? '{"summary":"- part","topics":[]}' : good, 1000);
  await solid.run({ parts: [{ text: "x".repeat(6000), ids: ["a"] }] });
  assert.equal(solid.requests.map(request => sent(request).split("Tutoring session")[1]?.match(/x{3,}/)?.[0].length ?? 0).reduce((a, b) => a + b), 6000);
});

test("stops when cancelled", async () => {
  const controller = new AbortController();
  const { requests, run } = fake(() => { controller.abort(); return "not JSON"; });
  await assert.rejects(run({ signal: controller.signal }), { name: "AbortError" });
  assert.equal(requests.length, 1);
});

test("offers only models that can answer", () => {
  assert.deepEqual(modelOptions(catalog()), [{ value: JSON.stringify(model), label: "Model M (custom)" }]);
});

test("keeps math commands that start with n", async () => {
  const { run } = fake(['{"summary": "- $\\nabla f \\neq \\nu$\\n- next $$\\nabla g$$\\n- not math", "topics": []}'.replaceAll("\\\\", "\\")]);
  assert.equal((await run()).summary, "- $\\nabla f \\neq \\nu$\n- next $$\\nabla g$$\n- not math");
});
