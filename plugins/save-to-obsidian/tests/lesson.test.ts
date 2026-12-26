import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatRecord, LhMessage } from "learnharness-plugin-api";
import { phaseAt3Lh } from "../../../src/core/phases.ts";
import { lessonParts, lessonStatus, taughtIds, teachingStart } from "../src/lesson.ts";
import { assistant, call, chat, lesson, result, said, side, user } from "./fixtures.ts";

const record = (covered: string[]) => ({ vault: "/v", path: "a.md", title: "a", covered, notes: "", summary: "", savedAt: "" });
const allText = (value: ChatRecord, shape: "teaching" | "practice" = "teaching") => lessonParts(value, shape, []).map(part => part.text).join("\n");
const add = (value: ChatRecord, ...messages: LhMessage[]) => ({ ...value, messages: [...value.messages, ...messages] });

test("starts when the app says teaching starts", () => {
  const plugin = [...lesson.messages.slice(0, 6), {
    ...assistant("plugin", call("c9", "code_question", {})),
    lhQuestions: { 0: {
      protocolVersion: 1, questionId: "q", occurrence: { messageId: "plugin", contentIndex: 0, toolCallId: "c9", toolName: "code_question" },
      pluginId: "coding", typeId: "code", label: "Code", variant: "teach", contractVersion: 1,
      input: { question: "Write code.", payload: { source: "x" }, nodeId: "n1", type: "check" },
      questionSchema: { type: "object", properties: { source: { type: "string" } }, required: ["source"] },
      answerSchema: { type: "string" }, showThinking: false, requiresAnswerRefinement: false,
    } },
  } as unknown as LhMessage];
  assert.equal(phaseAt3Lh(plugin), "teach", "the fixture is a question the app accepts");
  for (const messages of [lesson.messages, plugin]) {
    for (let index = 0; index < messages.length; index++) {
      assert.equal(teachingStart(messages.slice(0, index + 1)) !== null, phaseAt3Lh(messages, index) === "teach", `message ${index}`);
    }
  }
});

test("ignores opening questions and the plan", () => {
  assert.deepEqual(taughtIds(lesson, "teaching"), ["quiz1", "after"]);
  assert.doesNotMatch(allText(lesson), /OPENING|THE_PLAN/);
});

test("counts teaching written just before the first question in the same turn", () => {
  const messages = [...lesson.messages];
  messages.splice(messages.findIndex(message => message.id === "quiz1"), 0, assistant("intro", said("Cells have walls."), call("v", "visual", {})), result("v-result", "v", "visual", {}));
  assert.deepEqual(taughtIds({ ...lesson, messages }, "teaching"), ["intro", "quiz1", "after"]);
});

test("counts text sent with send_to_user", () => {
  const sent = add(lesson, assistant("sent", call("s", "send_to_user", { message: "Myelin insulates." })));
  assert.ok(taughtIds(sent, "teaching").includes("sent"));
  assert.match(allText(sent), /Tutor: Myelin insulates\./);
});

test("shows new parts only for lessons", () => {
  assert.equal(lessonStatus(lesson, "teaching", null), "unsaved");
  assert.equal(lessonStatus(lesson, "teaching", record(["quiz1"])), "new");
  assert.equal(lessonStatus(lesson, "teaching", record(["quiz1", "after"])), "saved");
  assert.equal(lessonStatus(lesson, "practice", record([])), "saved");
});

test("a side question alone is included but is not a new part", () => {
  const covered = lessonParts(lesson, "teaching", []).flatMap(part => part.ids);
  const later = { ...lesson, sideChats: [side([["s1", "user", "Why sodium?"], ["s2", "assistant", "It is outside the cell."]])] };
  assert.equal(lessonStatus(later, "teaching", record(covered)), "saved");
  const parts = lessonParts(later, "teaching", covered);
  assert.deepEqual(parts.flatMap(part => part.ids), ["s1", "s2"]);
  assert.match(parts[0]!.text, /^Side question: Why sodium\?/);
});

test("reports questions with the learner's answer and whether it was right", () => {
  const text = allText(lesson);
  assert.match(text, /Question: What triggers a spike\?/);
  assert.match(text, /Answer: Hunger \(wrong\)/);
  assert.match(text, /Correct answer: A threshold\nExplanation: It must pass a threshold\./);
});

test("names the right choice from its saved position", () => {
  const messages = lesson.messages.map(message => message.id === "answer1"
    ? result("answer1", "c3", "quiz", { kind: "quiz", answers: [{ index: 0, label: "Hunger" }], options: [{ index: 0, label: "Hunger" }, { index: 1, label: "A threshold" }], correctIndices: [1], correct: false })
    : message.id === "quiz1" ? assistant("quiz1", call("c3", "quiz", { nodeId: "n1", question: "Why?", options: ["Hunger", "A threshold"], correctAnswer: [1] })) : message);
  assert.match(allText({ ...lesson, messages }), /Correct answer: A threshold/);
});

test("does not give away an open question or problem", () => {
  const open = chat([assistant("p", said("Try this."), call("p1", "problem", { statement: "Prove it.", modelSolution: "SECRET_SOLUTION" }))]);
  assert.match(allText(open, "practice"), /Problem: Prove it\./);
  assert.doesNotMatch(allText(open, "practice"), /SECRET_SOLUTION/);
  const pending = { ...lesson, messages: lesson.messages.slice(0, 7) };
  assert.doesNotMatch(allText(pending), /It must pass a threshold/);
});

test("reports how a practice problem ended", () => {
  const done = chat([
    assistant("p", call("p1", "problem", { statement: "Prove it.", modelSolution: "By induction." })), result("pr", "p1", "problem", {}),
    user("work", "I tried algebra."),
    assistant("c", said("Close."), call("c1", "conclude", { outcome: "movedOn", verdict: "Missed the base case.", rung: null, missClass: null, retest: false })), result("cr", "c1", "conclude", { ok: true }),
  ]);
  const text = allText(done, "practice");
  assert.match(text, /Learner: I tried algebra\./);
  assert.match(text, /Outcome: movedOn\. Missed the base case\./);
  assert.match(text, /By induction\./);
});

test("never includes thinking, failed replies, other tools or unfinished side answers", () => {
  const noisy = { ...add(lesson,
    assistant("t", { type: "thinking", thinking: "SECRET_THINKING" }, said("Fine."), call("r", "read", { path: "SECRET_PATH" })),
    { ...assistant("failed", said("FAILED_REPLY")), stopReason: "error" } as LhMessage,
  ), sideChats: [side([["x", "user", "Hm?"], ["y", "assistant", "HALF_ANSWER", { pending: true }], ["z", "assistant", "BROKEN", { error: "no" }]])] };
  assert.doesNotMatch(allText(noisy), /SECRET|FAILED_REPLY|HALF_ANSWER|BROKEN/);
  assert.ok(!taughtIds(noisy, "teaching").includes("failed"));
});

test("a message that never reached the learner is not taught", () => {
  const base = chat([assistant("a", said("Hello."))]);
  const lost = [assistant("lost", { type: "toolCall", id: "s1", name: "send_to_user", arguments: { message: "Never seen." } }),
    { ...result("lost-result", "s1", "send_to_user", {}), isError: true }] as typeof base.messages;
  assert.deepEqual(taughtIds({ ...base, messages: [...base.messages, ...lost] }, "practice"), ["a"]);
});
