import assert from "node:assert/strict";
import { test } from "node:test";
import { blockedReason, shortDate, STATUS_LABELS, topicChoices } from "../src/choices.ts";
import { createDrafts, type Draft } from "../src/drafts.ts";
import type { OpenSave, Suggestion } from "../src/types.ts";

const open: OpenSave = { mode: "create", title: "Neurons", folder: "", folders: ["Notes"], topics: [], hasNotes: false, nothingNew: false, parts: ["a"], warning: "" };
const suggestion: Suggestion = { summary: "- Learned.", topics: [{ name: "Biology", isNew: false }], covered: ["a"] };
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup() {
  const asked: { requestId: string; answer: PromiseWithResolvers<Suggestion> }[] = [], cancelled: string[] = [];
  const drafts = createDrafts({
    suggest(_sessionId, _shape, requestId) { const answer = Promise.withResolvers<Suggestion>(); asked.push({ requestId, answer }); return answer.promise; },
    cancel(requestId) { cancelled.push(requestId); },
  });
  return { drafts, asked, cancelled, start: (value = open) => drafts.start("chat_1", "teaching", value) };
}

test("keeps edits when the window closes by accident, without asking the AI again", async () => {
  const s = setup();
  const draft = s.start();
  draft.title = "My title"; draft.folder = "Notes"; draft.topics = [{ name: "Graphs", isNew: false }];
  let updates = 0;
  const stop = draft.observe(() => { updates++; });
  stop(); // The window closed while the AI was still writing.
  s.asked[0]!.answer.resolve(suggestion);
  await tick();
  const again = s.start();
  assert.equal(again, draft);
  assert.deepEqual([again.title, again.folder, again.summary, again.stage, again.topics.map(topic => topic.name)], ["My title", "Notes", "- Learned.", "ready", ["Graphs", "Biology"]]);
  assert.deepEqual([s.asked.length, s.cancelled.length, updates], [1, 0, 0]);
});

test("Cancel stops the AI and drops the draft", async () => {
  const s = setup();
  const draft = s.start();
  draft.title = "My title";
  s.drafts.discard("chat_1");
  assert.deepEqual(s.cancelled, [s.asked[0]!.requestId]);
  s.asked[0]!.answer.resolve(suggestion);
  await tick();
  assert.equal(draft.summary, "", "a late answer is ignored");
  assert.equal(s.start().title, "Neurons");
  assert.equal(s.asked.length, 2);
});

test("a finished draft is dropped without cancelling anything", async () => {
  const s = setup();
  s.start(); s.asked[0]!.answer.resolve(suggestion); await tick();
  s.drafts.discard("chat_1");
  assert.deepEqual(s.cancelled, []);
  assert.equal(s.start().stage, "asking");
});

test("starts over when the note appeared or disappeared meanwhile", () => {
  const s = setup();
  const first = s.start();
  assert.notEqual(s.start({ ...open, mode: "append" }), first);
  assert.equal(s.cancelled.length, 1);
});

test("a kept draft forgets a folder that is gone", () => {
  const s = setup();
  s.start().folder = "Notes/Gone";
  assert.equal(s.start().folder, "");
});

test("a failed summary can be tried again", async () => {
  const s = setup();
  const draft = s.start();
  const stages: Draft["stage"][] = [];
  draft.observe(() => stages.push(draft.stage));
  s.asked[0]!.answer.reject(new Error("Out of credit"));
  await tick();
  assert.deepEqual([draft.stage, draft.error], ["failed", "Out of credit"]);
  draft.retry();
  s.asked[1]!.answer.resolve(suggestion);
  await tick();
  assert.deepEqual(stages, ["failed", "asking", "ready"]);
  assert.equal(draft.error, "");
});

test("finds topics in any letter case and offers a new one only without a match", () => {
  const topics = ["Biology", "Cell Biology", "Graphs"].map(name => ({ name, path: `Topics/${name}` }));
  assert.deepEqual(topicChoices("bio", topics, []), [{ name: "Biology", isNew: false }, { name: "Cell Biology", isNew: false }, { name: "bio", isNew: true }]);
  assert.deepEqual(topicChoices("BIOLOGY", topics, []).map(choice => choice.isNew), [false, false]);
  assert.deepEqual(topicChoices("bio", topics, ["biology", "BIO"]), [{ name: "Cell Biology", isNew: false }]);
  assert.deepEqual(topicChoices("", topics, []).length, 3);
  assert.deepEqual(topicChoices("C#/Java", topics, []), [{ name: "C Java", isNew: true }]);
  assert.deepEqual(topicChoices("??", topics, []), []);
});

test("labels each state", () => {
  assert.deepEqual(STATUS_LABELS, { unsaved: "Save to Obsidian", saved: "Saved to Obsidian", new: "New parts to save" });
  assert.equal(shortDate(new Date(2026, 11, 20, 9).toISOString()), "Dec 20");
});

test("Save waits until everything needed is there", () => {
  const ready = { mode: "create", stage: "ready", title: "T", folder: "Notes", summary: "- a", covered: ["a"] } as Draft;
  assert.equal(blockedReason(ready), "");
  assert.equal(blockedReason({ ...ready, stage: "asking" } as Draft), "Writing a summary…");
  assert.equal(blockedReason({ ...ready, title: " " } as Draft), "Enter a title.");
  assert.equal(blockedReason({ ...ready, folder: "" } as Draft), "Choose a folder.");
  assert.equal(blockedReason({ ...ready, summary: "" } as Draft), "The summary is empty.");
  assert.equal(blockedReason({ ...ready, mode: "append", folder: "", summary: "", covered: [] } as Draft), "", "only new lesson notes");
});

test("starts over when part of the summarized lesson is gone, and keeps a draft that only lacks new parts", async () => {
  const s = setup();
  const first = s.start({ ...open, parts: ["a"] });
  s.asked[0]!.answer.resolve(suggestion);
  await tick();
  assert.equal(s.start({ ...open, parts: ["a", "b"] }), first);
  assert.notEqual(s.start({ ...open, parts: ["b"] }), first);
  assert.equal(s.asked.length, 2);
});
