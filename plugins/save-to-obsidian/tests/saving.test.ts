import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import { createPluginStorage } from "../../../src/store/plugin-storage.ts";
import { activate as activateNotes } from "../../session-notes/src/backend.ts";
import { lessonParts, lessonStatus } from "../src/lesson.ts";
import { createSaving } from "../src/saving.ts";
import { openState } from "../src/state.ts";
import type { SaveRequest } from "../src/types.ts";
import { VaultError, type Vault } from "../src/vault.ts";
import { assistant, lesson, said } from "./fixtures.ts";
import { makeVault } from "./vault-fixture.ts";

async function setup(t: TestContext) {
  const made = makeVault(t);
  const dataDirectory = path.join(made.home, "data"), learningDirectory = path.join(made.home, "learning");
  const notesFolder = path.join(learningDirectory, "core-plugin-data/session-notes");
  mkdirSync(dataDirectory); mkdirSync(notesFolder, { recursive: true });
  const storage = createPluginStorage({ resolveRoot: () => dataDirectory, signal: new AbortController().signal, requireActive() {} });
  const state = openState(storage);
  let chat: ChatRecord = lesson, day = 26;
  const build = (vault: Vault) => createSaving({ vault, state, dataDirectory, learningDirectory, getSession: id => id === chat.id ? chat : null, now: () => new Date(2026, 11, day, 9) });
  const saving = build(made.vault);
  await state.change(value => { value.settings = made.settings; });
  const ids = () => lessonParts(chat, "teaching", []).flatMap(part => part.ids);
  const request = (extra: Partial<SaveRequest> = {}): SaveRequest => ({
    sessionId: chat.id, shape: "teaching", mode: "create", title: "How neurons fire", folder: "Notes/Class", topics: ["biology"],
    summary: "- A neuron fires past a threshold.", covered: ids(), confirmed: false, ...extra,
  });
  const file = (name: string) => path.join(made.root, name);
  return {
    ...made, dataDirectory, learningDirectory, notesFolder, state, saving, build, ids, request,
    get chat() { return chat; },
    teach(id: string, text: string) { chat = { ...chat, messages: [...chat.messages, assistant(id, said(text))] }; day++; },
    lessonNotes: (text: string) => writeFileSync(path.join(notesFolder, `${chat.id}.md`), text),
    text: (name: string) => readFileSync(file(name), "utf8"),
    put: (name: string, text: string) => writeFileSync(file(name), text),
    file,
    record: async () => (await state.read()).lessons[chat.id]?.record ?? null,
    pending: async () => (await state.read()).lessons[chat.id]?.pending ?? null,
    /** Leaves a real unfinished save behind, as if the app closed before writing. */
    async interrupt(extra: Partial<SaveRequest> = {}) {
      const stop = async () => { throw new VaultError("timeout", "stopped"); };
      await assert.rejects(build({ ...made.vault, create: stop, insert: stop }).save(request(extra)), /stopped/);
      return (await state.read()).lessons[chat.id]!.pending!;
    },
  };
}
const NOTE = "Notes/Class/How neurons fire.md";
const count = (text: string, part: string) => text.split(part).length - 1;
const files = (root: string) => readdirSync(root, { recursive: true }).map(String).filter(name => name.endsWith(".md")).sort();

test("the first save makes the note and any new topic page", async t => {
  const s = await setup(t);
  s.lessonNotes("mine\n");
  const before = s.text("Topics/Biology.md");
  assert.deepEqual(await s.saving.save(s.request({ topics: ["biology", "Ion Channels"] })), { path: NOTE, failedTopics: [] });
  assert.match(s.text(NOTE), /Tag: \[\[Biology\]\] \[\[Ion Channels\]\]\n\n# How neurons fire\n[\s\S]*threshold\.\n\n## My notes\nmine\n/);
  assert.equal(s.text("Topics/Ion Channels.md"), s.text("Templates/Topic.md"));
  assert.equal(s.text("Topics/Biology.md"), before);
  assert.equal((await s.state.read()).lastFolder, "Notes/Class");
});

test("saving again adds only the new part to an edited note", async t => {
  const s = await setup(t);
  s.lessonNotes("mine\n");
  await s.saving.save(s.request());
  const edited = s.text(NOTE).replace("## What I learned", "MY OWN WORDS é🚀\n\n## What I learned") + "\na book";
  s.put(NOTE, edited);
  s.teach("more", "Myelin speeds signals.");
  s.lessonNotes("mine\nfast!\n");
  assert.equal((await s.saving.save(s.request({ mode: "append", topics: ["Biology", "Graphs"], summary: "- Myelin speeds signals." }))).path, NOTE);
  const part = "## Added 2026-12-27\nTag: [[Graphs]]\n\n- Myelin speeds signals.\n\n### My notes\nfast!\n\n";
  assert.equal(count(s.text(NOTE), part), 1);
  assert.equal(s.text(NOTE).replace(part, ""), edited);
  const record = await s.record();
  assert.equal(record!.summary, "- A neuron fires past a threshold.\n- Myelin speeds signals.");
  assert.equal(record!.notes, "mine\nfast!\n");
  assert.deepEqual(record!.covered.toSorted(), s.ids().toSorted());
  const backups = path.join(s.dataDirectory, "backups", s.chat.id);
  assert.deepEqual(readdirSync(backups).map(name => readFileSync(path.join(backups, name), "utf8")), [edited]);
});

test("new lesson notes can be saved without new teaching", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  assert.equal((await s.saving.open(s.chat.id, "teaching")).nothingNew, true);
  s.lessonNotes("late thought\n");
  const open = await s.saving.open(s.chat.id, "teaching");
  assert.deepEqual([open.nothingNew, open.hasNotes], [false, true]);
  await s.saving.save(s.request({ mode: "append", summary: "", topics: [] }));
  assert.match(s.text(NOTE), /## Added 2026-12-26\n\n### My notes\nlate thought\n\n# References/);
});

test("a moved and renamed note gets the new part", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  renameSync(s.file(NOTE), s.file("Notes/Books/Spikes.md"));
  const before = files(s.root);
  s.teach("more", "Myelin.");
  const open = await s.saving.open(s.chat.id, "teaching");
  assert.deepEqual([open.mode, open.title, open.folder], ["append", "Spikes", "Notes/Books"]);
  assert.equal((await s.saving.save(s.request({ mode: "append", summary: "- Myelin." }))).path, "Notes/Books/Spikes.md");
  assert.deepEqual(files(s.root), before);
  assert.match(s.text("Notes/Books/Spikes.md"), /- Myelin\./);
});

test("a deleted note counts as unsaved", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  rmSync(s.file(NOTE));
  assert.deepEqual([(await s.saving.open(s.chat.id, "teaching")).mode, await s.record(), await s.saving.base(s.chat.id)], ["create", null, null]);
  await s.saving.save(s.request());
  assert.ok(existsSync(s.file(NOTE)));
});

test("asks before making a second note when some could not be read", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  rmSync(s.file(NOTE));
  s.put("Notes/Locked.md", "x"); chmodSync(s.file("Notes/Locked.md"), 0);
  const open = await s.saving.open(s.chat.id, "teaching");
  assert.deepEqual([open.mode, open.warning, open.nothingNew], ["create", "old-note-may-exist", false]);
  assert.equal(await s.saving.base(s.chat.id), null, "the summary starts from the whole lesson");
  assert.ok(await s.record(), "the old record stays until the learner decides");
  await assert.rejects(s.saving.save(s.request()), /may still exist/);
  assert.equal(existsSync(s.file(NOTE)), false);
  await s.saving.save(s.request({ confirmed: true }));
  assert.ok(existsSync(s.file(NOTE)));
});

test("teaching written after the summary still counts as new", async t => {
  const s = await setup(t);
  const covered = s.ids();
  s.teach("late", "One more thing.");
  await s.saving.save(s.request({ covered }));
  assert.equal(lessonStatus(s.chat, "teaching", await s.record()), "new");
});

test("recognizes a save that finished before it was recorded", async t => {
  const s = await setup(t);
  const pending = await s.interrupt();
  s.put(NOTE, `${pending.tail}\nedited since`);
  assert.equal((await s.saving.open(s.chat.id, "teaching")).nothingNew, true);
  assert.equal((await s.saving.save(s.request())).path, NOTE, "trying again reports the finished save");
  assert.equal(s.text(NOTE), `${pending.tail}\nedited since`);
  assert.equal(await s.pending(), null);
});

test("finds a finished save even after the note was renamed", async t => {
  const s = await setup(t);
  const pending = await s.interrupt();
  s.put("Notes/Books/Spikes.md", pending.tail);
  assert.equal((await s.saving.open(s.chat.id, "teaching")).mode, "append");
  assert.equal((await s.record())!.path, "Notes/Books/Spikes.md");
});

test("starts over when nothing was written", async t => {
  const s = await setup(t);
  await s.interrupt();
  const first = await s.saving.open(s.chat.id, "teaching");
  assert.deepEqual([first.mode, first.warning, await s.pending()], ["create", "", null]);
  await s.saving.save(s.request());
  s.teach("more", "Myelin.");
  await s.interrupt({ mode: "append", summary: "- Myelin." });
  await s.saving.save(s.request({ mode: "append", summary: "- Myelin." }));
  assert.equal(count(s.text(NOTE), "- Myelin."), 1);
});

test("finishes a save that was cut partway", async t => {
  const s = await setup(t);
  const pending = await s.interrupt();
  s.put(NOTE, pending.tail.slice(0, 40));
  await s.saving.open(s.chat.id, "teaching");
  assert.equal(s.text(NOTE), pending.tail);

  s.teach("more", "Myelin.");
  const old = readFileSync(s.file(NOTE));
  const next = await s.interrupt({ mode: "append", summary: "- Myelin é🚀." });
  const tail = Buffer.from(next.tail);
  // Once inside the old text's length and once past it.
  for (const cut of [5, old.length - next.at + 4]) {
    writeFileSync(s.file(NOTE), Buffer.concat([old.subarray(0, next.at), tail.subarray(0, cut), old.subarray(next.at + cut)]));
    await s.state.change(value => { value.lessons[s.chat.id]!.pending = next; });
    await s.saving.save(s.request({ mode: "append", summary: "- Myelin é🚀." }));
    assert.deepEqual(readFileSync(s.file(NOTE)), Buffer.concat([old.subarray(0, next.at), tail]), `cut at ${cut}`);
  }
});

test("asks the learner to look when an interrupted save is unclear", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  s.teach("more", "Myelin.");
  await s.interrupt({ mode: "append", summary: "- Myelin." });
  s.put(NOTE, `${s.text(NOTE)}\nchanged by hand`);
  const before = s.text(NOTE);
  assert.equal((await s.saving.open(s.chat.id, "teaching")).warning, "last-save-interrupted");
  await assert.rejects(s.saving.save(s.request({ mode: "append", summary: "- Myelin." })), /interrupted/);
  assert.equal(s.text(NOTE), before);
  await s.saving.save(s.request({ mode: "append", summary: "- Myelin.", confirmed: true }));
  assert.equal(count(s.text(NOTE), "- Myelin."), 1);
  assert.equal((await s.saving.open(s.chat.id, "teaching")).warning, "");
});

test("two saves at once make one note", async t => {
  const s = await setup(t);
  const before = files(s.root).length;
  const [a, b] = await Promise.all([s.saving.save(s.request()), s.saving.save(s.request())]);
  assert.deepEqual([a.path, b.path], [NOTE, NOTE]);
  assert.equal(files(s.root).length, before + 1);
  assert.equal(count(s.text(NOTE), "threshold"), 1);
});

test("uses the newest text when the note changes during a save", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  s.teach("more", "Myelin.");
  let edits = 0;
  const busy = s.build({ ...s.vault, insert: (...input) => {
    if (edits++ === 0) s.put(NOTE, s.text(NOTE).replace("# How", "EDIT\n# How"));
    return s.vault.insert(...input);
  } });
  await busy.save(s.request({ mode: "append", summary: "- Myelin." }));
  assert.match(s.text(NOTE), /EDIT\n# How[\s\S]*- Myelin\./);
  const always = s.build({ ...s.vault, insert: async () => { edits++; throw new VaultError("changed", "changed"); } });
  s.teach("again", "Axons."); edits = 0;
  await assert.rejects(always.save(s.request({ mode: "append", summary: "- Axons." })), /changed/);
  assert.deepEqual([edits, await s.pending()], [3, null]);
});

test("writes nothing when the topic template cannot be read", async t => {
  const s = await setup(t);
  rmSync(s.file("Templates/Topic.md"));
  const before = files(s.root);
  await assert.rejects(s.saving.save(s.request({ topics: ["Ion Channels"] })), /Templates\/Topic\.md/);
  assert.deepEqual(files(s.root), before);
  await s.saving.save(s.request());
});

test("names topic pages that could not be made and keeps the note", async t => {
  const s = await setup(t);
  const saving = s.build({ ...s.vault, create: (vault, file, text) => file.startsWith("Topics/") ? Promise.reject(new VaultError("unreadable", "no")) : s.vault.create(vault, file, text) });
  assert.deepEqual((await saving.save(s.request({ topics: ["Ion Channels"] }))).failedTopics, ["Ion Channels"]);
  assert.ok(existsSync(s.file(NOTE)));
});

test("a missing vault is an error, not a deleted note", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  renameSync(s.root, `${s.root}-gone`);
  await assert.rejects(s.saving.open(s.chat.id, "teaching"), { code: "missing-vault" });
  await assert.rejects(s.saving.save(s.request()), { code: "missing-vault" });
  assert.ok(await s.record());
  assert.equal(existsSync(s.root), false);
});

test("refuses requests that do not fit", async t => {
  const s = await setup(t);
  const before = files(s.root);
  s.put("Notes/HOW NEURONS FIRE.md", "other");
  await assert.rejects(s.saving.save(s.request()), /already called "How neurons fire"\. Try "How neurons fire \(lesson\)"/);
  rmSync(s.file("Notes/HOW NEURONS FIRE.md"));
  await assert.rejects(s.saving.save(s.request({ summary: " \n" })), /summary/i);
  await assert.rejects(s.saving.save(s.request({ folder: "Topics" })), /folder/i);
  await assert.rejects(s.saving.save(s.request({ covered: ["made-up"] })), /lesson/i);
  await assert.rejects(s.saving.save(s.request({ sessionId: "nope" })), /lesson/i);
  assert.deepEqual(files(s.root), before);
});

test("suggests a free title and the last folder", async t => {
  const s = await setup(t);
  s.put("Notes/How Neurons Fire.md", "other");
  const open = await s.saving.open(s.chat.id, "teaching");
  assert.deepEqual([open.title, open.folder, open.hasNotes, open.nothingNew], ["How neurons fire (lesson)", "", false, false]);
  await s.state.change(value => { value.lastFolder = "Notes/Books"; });
  assert.equal((await s.saving.open(s.chat.id, "teaching")).folder, "Notes/Books");
});

test("reads the notes the Session Notes add-on saves", async t => {
  const s = await setup(t);
  const handlers = new Map<string, (input: unknown) => unknown>();
  const stop = activateNotes({ dataDirectory: s.notesFolder, signal: new AbortController().signal, learning: { getSession: () => s.chat }, handle(name, handler) {
    handlers.set(name, handler as (input: unknown) => unknown);
    return () => {};
  } });
  await handlers.get("save-note")!({ sessionId: s.chat.id, text: "from the panel", expected: null });
  await stop();
  assert.equal((await s.saving.open(s.chat.id, "teaching")).hasNotes, true);
});

test("never adds to another note that took the old name", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  renameSync(s.file(NOTE), s.file("Notes/Books/Spikes.md"));
  s.put(NOTE, "MY OWN NOTE\n");
  s.teach("more", "Myelin.");
  assert.equal((await s.saving.open(s.chat.id, "teaching")).title, "Spikes");
  assert.equal((await s.saving.save(s.request({ mode: "append", summary: "- Myelin." }))).path, "Notes/Books/Spikes.md");
  assert.equal(s.text(NOTE), "MY OWN NOTE\n");

  rmSync(s.file("Notes/Books/Spikes.md"));
  s.teach("again", "Axons.");
  const open = await s.saving.open(s.chat.id, "teaching");
  assert.deepEqual([open.mode, open.title], ["create", "How neurons fire (lesson)"]);
  assert.equal(s.text(NOTE), "MY OWN NOTE\n");
});

test("asks when the note lost the line that names its lesson", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  s.put(NOTE, s.text(NOTE).replace(/^LearnHarness:.*\n/m, ""));
  s.teach("more", "Myelin.");
  assert.deepEqual([(await s.saving.open(s.chat.id, "teaching")).warning, !!await s.record()], ["old-note-may-exist", true]);
});

test("finds a note moved out of the notes folder", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  mkdirSync(s.file("Archive"));
  renameSync(s.file(NOTE), s.file("Archive/Neurons.md"));
  assert.equal((await s.saving.open(s.chat.id, "teaching")).mode, "append");
});

test("keeps the record while another vault is chosen", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  const other = path.join(s.home, "other");
  for (const folder of ["Notes", "Topics"]) mkdirSync(path.join(other, folder), { recursive: true });
  await s.state.change(value => { value.settings.vault = other; });
  const open = await s.saving.open(s.chat.id, "teaching");
  assert.deepEqual([open.mode, open.warning], ["create", "old-note-may-exist"]);
  await s.state.change(value => { value.settings.vault = s.root; });
  assert.deepEqual([(await s.saving.open(s.chat.id, "teaching")).nothingNew, (await s.record())!.path], [true, NOTE]);
});

test("refuses a title that is also a new topic", async t => {
  const s = await setup(t);
  const before = files(s.root);
  await assert.rejects(s.saving.save(s.request({ title: "Ion Channels", topics: ["ion channels"] })), /also a new topic.*Ion Channels \(lesson\)/);
  assert.deepEqual(files(s.root), before);
  await s.saving.save(s.request());
  s.teach("more", "Myelin.");
  await s.saving.save(s.request({ mode: "append", topics: ["How neurons fire"], summary: "- Myelin." }));
  assert.match(s.text(NOTE), /Tag: \[\[Topics\/How neurons fire\]\]/);
});

test("recognizes a finished first save after the note was edited, and makes its topic pages", async t => {
  const s = await setup(t);
  const pending = await s.interrupt({ topics: ["Ion Channels"] });
  s.put(NOTE, pending.tail.replace("threshold", "threshold, my edit"));
  const open = await s.saving.open(s.chat.id, "teaching");
  assert.deepEqual([open.mode, open.warning, open.nothingNew], ["append", "", true]);
  assert.match(s.text(NOTE), /my edit/);
  assert.equal(s.text("Topics/Ion Channels.md"), s.text("Templates/Topic.md"));
});

test("does not write a part alone when the note was deleted while the window was open", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  s.teach("more", "Myelin.");
  rmSync(s.file(NOTE));
  await assert.rejects(s.saving.save(s.request({ mode: "append", summary: "- Myelin." })), /could no longer be found/);
  assert.equal(existsSync(s.file(NOTE)), false);
});

test("does not write the whole lesson again when the old note turns up while the window is open", async t => {
  const s = await setup(t);
  await s.saving.save(s.request());
  s.teach("more", "Myelin.");
  const before = s.text(NOTE);
  await assert.rejects(s.saving.save(s.request({ mode: "create", confirmed: true })), /already has a note/);
  assert.equal(s.text(NOTE), before);
});
