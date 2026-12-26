import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatRecord, PluginBackendContext, PluginInferenceRequest } from "learnharness-plugin-api";
import { phaseAt3Lh } from "../../../src/core/phases.ts";
import { createPluginStorage } from "../../../src/store/plugin-storage.ts";
import { activate } from "../src/backend.ts";
import type { OpenSave, Settings, Suggestion } from "../src/types.ts";
import { assistant, chat, lesson, said, user } from "./fixtures.ts";
import { makeVault, workerFile } from "./vault-fixture.ts";

const model = { provider: "custom", id: "m" };
async function setup(t: TestContext, configured = true) {
  const { home, root, settings } = makeVault(t);
  const dataDirectory = path.join(home, "data");
  mkdirSync(dataDirectory);
  const chats = new Map<string, ChatRecord>(), busy = new Set<string>(), emitted: string[] = [], loads: string[] = [];
  const handlers = new Map<string, (input: unknown) => unknown>(), controller = new AbortController();
  const requests: PluginInferenceRequest[] = [];
  let answer = async (_request: PluginInferenceRequest): Promise<unknown> => ({ stopReason: "stop", content: [said('{"summary":"- Learned.","topics":["graphs"]}')] });
  const ctx = {
    directory: path.dirname(workerFile), dataDirectory, signal: controller.signal,
    storage: createPluginStorage({ resolveRoot: () => dataDirectory, signal: controller.signal, requireActive() {} }),
    learning: {
      directory: path.join(home, "learning"),
      listSessions: () => [...chats.values()].map(value => ({ id: value.id, title: value.title, updatedAt: value.updatedAt, kind: value.kind ?? "teach",
        phase: value.kind === "practice" ? "probe" : phaseAt3Lh(value.messages), busy: busy.has(value.id) })),
      getSession: (id: string) => { loads.push(id); return chats.get(id) ?? null; },
    },
    inference: {
      catalog: async () => ({ models: [{ id: "m", name: "M", provider: "custom", contextWindow: 9000 }], providers: [{ id: "custom", keyPresent: true }] }),
      complete: (request: PluginInferenceRequest) => { requests.push(request); return answer(request); },
    },
    handle(name: string, handler: (input: unknown) => unknown) { handlers.set(name, handler); return () => handlers.delete(name); },
    events: { emit: (topic: string) => { emitted.push(topic); } },
  } as unknown as PluginBackendContext;
  const stop = activate(ctx);
  t.after(async () => { controller.abort(); await stop(); });
  const call = async <T>(name: string, input?: unknown) => await handlers.get(name)!(input) as T;
  if (configured) await call("save-settings", settings);
  const add = (value: ChatRecord) => { chats.set(value.id, value); };
  add(lesson);
  return {
    home, root, settings, call, add, busy, emitted, loads, requests, chats, stop, controller,
    answerWith(next: typeof answer) { answer = next; },
    teach(id: string, text: string) { const old = chats.get(lesson.id)!; add({ ...old, updatedAt: `2026-12-26T0${chats.size}:00:00.${old.messages.length}Z`, messages: [...old.messages, assistant(id, said(text))] }); },
    save: async (sessionId = lesson.id, shape = "teaching", title = "Note") => {
      const { covered } = await call<Suggestion>("suggest", { sessionId, shape, requestId: "r" });
      return call<{ path: string }>("save", { sessionId, shape, mode: "create", title, folder: "Notes/Class", topics: [], summary: "- Learned.", covered, confirmed: false });
    },
  };
}
const waiting = (s: Awaited<ReturnType<typeof setup>>) => s.call<{ sessionId: string; status: string; savedAt: string | null }[]>("waiting");

test("lists lessons that are unsaved or have new parts, newest first", async t => {
  const s = await setup(t);
  s.add({ ...lesson, id: "opening", messages: lesson.messages.slice(0, 5) });
  s.add({ ...chat([assistant("p", said("Try this."))]), id: "practice", kind: "practice" });
  s.add({ ...lesson, id: "newer", updatedAt: "2026-12-25T23:00:00.000Z" });
  assert.deepEqual((await waiting(s)).map(row => [row.sessionId, row.status, row.savedAt]), [["newer", "unsaved", null], [lesson.id, "unsaved", null]]);
  await s.save();
  assert.deepEqual((await waiting(s)).map(row => row.sessionId), ["newer"]);
  s.teach("more", "Myelin.");
  const [first] = await waiting(s);
  assert.deepEqual([first!.sessionId, first!.status], [lesson.id, "new"]);
  assert.match(first!.savedAt!, /^\d{4}-/);
});

test("looks again only at lessons that changed", async t => {
  const s = await setup(t);
  await waiting(s);
  s.loads.length = 0;
  await waiting(s);
  assert.deepEqual(s.loads, []);
  s.teach("more", "Myelin.");
  await waiting(s);
  assert.deepEqual(s.loads, [lesson.id]);
});

test("a skipped lesson returns with new teaching", async t => {
  const s = await setup(t);
  await s.call("skip", { sessionId: lesson.id });
  assert.deepEqual(await waiting(s), []);
  const old = s.chats.get(lesson.id)!;
  s.add({ ...old, updatedAt: "2026-12-26T00:00:00.000Z", messages: [...old.messages, user("thanks", "thanks")] });
  assert.deepEqual(await waiting(s), []);
  s.teach("more", "Myelin.");
  assert.equal((await waiting(s)).length, 1);
});

test("tells the button what to show", async t => {
  const s = await setup(t);
  s.add({ ...lesson, id: "opening", messages: lesson.messages.slice(0, 5) });
  const status = (sessionId: string) => s.call("status", { sessionId, shape: "teaching" });
  assert.deepEqual(await status("opening"), { status: "unsaved", busy: false, ready: false });
  assert.deepEqual(await status("missing"), { status: "unsaved", busy: false, ready: false });
  s.busy.add(lesson.id);
  assert.deepEqual(await status(lesson.id), { status: "unsaved", busy: true, ready: true });
  s.busy.clear();
  await s.save();
  assert.deepEqual(await status(lesson.id), { status: "saved", busy: false, ready: true });
});

test("starts empty and says what is missing", async t => {
  const s = await setup(t, false);
  const first = await s.call<{ settings: Settings; missing: string[]; models: unknown[] }>("get-settings");
  assert.deepEqual(first.settings, { vault: "", notes: "", topics: "", template: "", model: null });
  assert.deepEqual(first.missing, ["vault", "notes", "topics", "template", "model"]);
  assert.equal(first.models.length, 1);
  await assert.rejects(s.call("open", { sessionId: lesson.id, shape: "teaching" }), { message: "Finish setting up Save to Obsidian. Still needed: Vault folder, Notes folder, Topics folder, Topic template, AI model." });
  await s.call("save-settings", { vault: `${s.root}/` });
  const next = await s.call<typeof first>("save-settings", { notes: `${s.root}/Notes/`, topics: "Topics/" });
  assert.deepEqual([next.settings.vault, next.settings.notes, next.settings.topics, next.missing], [s.root, "Notes", "Topics", ["template", "model"]]);
});

test("refuses settings that do not work", async t => {
  const s = await setup(t);
  mkdirSync(path.join(s.home, "outside"));
  const refuse = (input: unknown, reason: RegExp) => assert.rejects(s.call("save-settings", input), reason);
  await refuse({ topics: "../outside" }, /topics folder/i);
  await refuse({ topics: path.join(s.home, "outside") }, /topics folder/i);
  await refuse({ notes: "." }, /notes folder/i);
  await refuse({ template: "Nope.md" }, /topic template/i);
  await refuse({ vault: "relative" }, /vault folder/i);
  await refuse({ model: { provider: "antigravity", id: "x" } }, /model/i);
  await refuse({ extra: 1 }, /input/i);
  await refuse({ notes: 5 }, /input/i);
  assert.deepEqual((await s.call<{ settings: Settings }>("get-settings")).settings, s.settings);
});

test("clears folders that a different vault does not have", async t => {
  const s = await setup(t);
  const other = path.join(s.home, "other");
  mkdirSync(path.join(other, "Notes"), { recursive: true });
  const { settings } = await s.call<{ settings: Settings }>("save-settings", { vault: other });
  assert.deepEqual([settings.vault, settings.notes, settings.topics, settings.template], [other, "Notes", "", ""]);
  await assert.rejects(s.call("save-settings", { vault: path.join(s.home, "gone") }), /could not be found/);
});

test("opens, suggests and saves", async t => {
  const s = await setup(t);
  const open = await s.call<OpenSave>("open", { sessionId: lesson.id, shape: "teaching" });
  assert.equal(open.mode, "create");
  const suggestion = await s.call<Suggestion>("suggest", { sessionId: lesson.id, shape: "teaching", requestId: "1" });
  assert.deepEqual(suggestion.topics, [{ name: "Graphs", isNew: false }]);
  s.emitted.length = 0;
  const { path: file } = await s.save();
  assert.match(readFileSync(path.join(s.root, file), "utf8"), /- Learned\./);
  assert.deepEqual(s.emitted, ["changed"]);
  s.teach("more", "Myelin.");
  await s.call("suggest", { sessionId: lesson.id, shape: "teaching", requestId: "2" });
  const sent = JSON.stringify(s.requests.at(-1)!.context);
  assert.match(sent, /Myelin/); assert.match(sent, /- Learned\./); assert.doesNotMatch(sent, /sodium rushes/);
});

test("cancelling stops the AI", async t => {
  const s = await setup(t);
  let started = () => {};
  const waitingForAi = new Promise<void>(resolve => { started = resolve; });
  s.answerWith(request => new Promise((_, reject) => { request.signal!.addEventListener("abort", () => reject(request.signal!.reason)); started(); }));
  const pending = s.call("suggest", { sessionId: lesson.id, shape: "teaching", requestId: "one" });
  await waitingForAi;
  await s.call("cancel-suggest", { requestId: "one" });
  await assert.rejects(pending, { name: "AbortError" });
  await s.call("cancel-suggest", { requestId: "unknown" });
});

test("refuses malformed input", async t => {
  const s = await setup(t);
  for (const [name, input] of [
    ["status", { sessionId: "../x", shape: "teaching" }], ["status", { sessionId: lesson.id, shape: "other" }], ["status", { sessionId: lesson.id, shape: "teaching", extra: 1 }],
    ["open", null], ["skip", {}], ["suggest", { sessionId: lesson.id, shape: "teaching" }],
    ["save", { sessionId: lesson.id, shape: "teaching", mode: "create", title: "x", folder: "Notes", topics: [1], summary: "x", covered: [], confirmed: false }],
  ] as const) await assert.rejects(s.call(name, input), /input/i, name);
});

test("does nothing after the add-on is turned off", async t => {
  const s = await setup(t);
  await s.save();
  s.controller.abort();
  await s.stop();
  await assert.rejects(s.call("open", { sessionId: lesson.id, shape: "teaching" }));
  assert.ok(existsSync(path.join(s.root, "Notes/Class/Note.md")));
});

test("a missing vault is explained", async t => {
  const s = await setup(t);
  renameSync(s.root, `${s.root}-gone`);
  await assert.rejects(s.call("open", { sessionId: lesson.id, shape: "teaching" }), { message: "The vault folder could not be found. Check that Google Drive is running." });
});

test("two settings changed at once are both kept", async t => {
  const s = await setup(t);
  await Promise.all([s.call("save-settings", { notes: "Notes/Class" }), s.call("save-settings", { model: null })]);
  const { settings } = await s.call<{ settings: Settings }>("get-settings");
  assert.deepEqual([settings.notes, settings.model], ["Notes/Class", null]);
});

test("a model can be chosen while the vault is missing", async t => {
  const s = await setup(t);
  renameSync(s.root, `${s.root}-gone`);
  await s.call("save-settings", { model: null });
  await s.call("save-settings", { model });
});

test("refuses a topics folder that would send note names to the AI", async t => {
  const s = await setup(t);
  await assert.rejects(s.call("save-settings", { topics: "Notes" }), /topics folder cannot contain the notes folder/i);
  await assert.rejects(s.call("save-settings", { topics: "notes" }), /topics folder/i);
  mkdirSync(path.join(s.root, "Topics/Inner"));
  await assert.rejects(s.call("save-settings", { notes: "Topics/Inner" }), /topics folder cannot contain the notes folder/i);
  mkdirSync(path.join(s.root, "Notes/Topics"));
  await s.call("save-settings", { topics: "Notes/Topics" });
});

test("a waiting lesson says when the tutor is writing", async t => {
  const s = await setup(t);
  s.busy.add(lesson.id);
  assert.deepEqual((await s.call<{ busy: boolean }[]>("waiting")).map(row => row.busy), [true]);
});
