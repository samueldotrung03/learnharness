import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeVault } from "./vault-fixture.ts";

const code = (expected: string) => (error: { code?: string }) => { assert.equal(error.code, expected); return true; };
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

test("lists notes, folders and topics, and skips hidden and linked folders", async t => {
  const { home, root, settings, vault } = makeVault(t);
  mkdirSync(path.join(home, "outside")); writeFileSync(path.join(home, "outside/Secret.md"), "s");
  symlinkSync(path.join(home, "outside"), path.join(root, "Notes/Linked"));
  const index = await vault.index(settings);
  assert.deepEqual(index.folders, ["Notes", "Notes/Books", "Notes/Books/Old", "Notes/Class"]);
  assert.deepEqual(index.topics, [{ name: "Biology", path: "Topics/Biology" }, { name: "Graphs", path: "Topics/Graphs" }]);
  assert.deepEqual(index.notes.toSorted(), ["Notes/Books/Old/Tides.md", "Templates/Topic.md", "Topics/Biology.md", "Topics/Graphs.md"]);
});

test("creates a note and never overwrites one", async t => {
  const { root, vault } = makeVault(t);
  await vault.create(root, "Notes/Class/New.md", "first é🚀");
  await assert.rejects(vault.create(root, "Notes/Class/New.md", "second"), code("exists"));
  assert.equal(readFileSync(path.join(root, "Notes/Class/New.md"), "utf8"), "first é🚀");
  await assert.rejects(vault.create(root, "Notes/Missing/New.md", "x"), code("not-found"));
});

test("inserts at a byte position and keeps the text before it", async t => {
  const { root, write, vault } = makeVault(t);
  const before = "é🚀 mine\n\n", after = "# References\n";
  write("Notes/A.md", before + after);
  const read = await vault.read(root, "Notes/A.md");
  assert.deepEqual(read, { text: before + after, hash: hash(before + after) });
  await vault.insert(root, "Notes/A.md", Buffer.byteLength(before), `## Added\n\n${after}`, read.hash);
  assert.equal(readFileSync(path.join(root, "Notes/A.md"), "utf8"), `${before}## Added\n\n${after}`);
});

test("refuses to insert when the note changed", async t => {
  const { root, write, vault } = makeVault(t);
  write("Notes/A.md", "old");
  const read = await vault.read(root, "Notes/A.md");
  write("Notes/A.md", "newer text");
  await assert.rejects(vault.insert(root, "Notes/A.md", 3, "add", read.hash), code("changed"));
  assert.equal(readFileSync(path.join(root, "Notes/A.md"), "utf8"), "newer text");
});

test("never leaves the vault", async t => {
  const { home, root, vault } = makeVault(t);
  mkdirSync(path.join(home, "outside")); writeFileSync(path.join(home, "outside/a.md"), "keep");
  symlinkSync(path.join(home, "outside"), path.join(root, "Notes/Linked"));
  symlinkSync(path.join(home, "outside/a.md"), path.join(root, "Notes/link.md"));
  for (const file of ["Notes/Linked/a.md", "Notes/link.md", "../outside/a.md", path.join(home, "outside/a.md")]) {
    await assert.rejects(vault.read(root, file), code("outside"), file);
    await assert.rejects(vault.insert(root, file, 0, "x", hash("keep")), code("outside"), file);
  }
  await assert.rejects(vault.create(root, "Notes/Linked/b.md", "x"), code("outside"));
  await assert.rejects(vault.create(root, "../outside/b.md", "x"), code("outside"));
  assert.equal(readFileSync(path.join(home, "outside/a.md"), "utf8"), "keep");
  assert.equal(existsSync(path.join(home, "outside/b.md")), false);
});

test("reports a missing vault and creates nothing there", async t => {
  const { root, settings, vault } = makeVault(t);
  renameSync(root, `${root}-gone`);
  for (const attempt of [() => vault.check(settings), () => vault.index(settings), () => vault.read(root, "Notes/A.md"), () => vault.create(root, "Notes/A.md", "x"),
    () => vault.insert(root, "Notes/A.md", 0, "x", ""), () => vault.find(root, "Notes", "chat_1")]) await assert.rejects(attempt(), code("missing-vault"));
  assert.equal(existsSync(root), false);
  await assert.rejects(vault.read("", "Notes/A.md"), code("missing-vault"));
});

test("names the setting that is wrong", async t => {
  const { settings, vault } = makeVault(t);
  await vault.check(settings);
  await assert.rejects(vault.check({ ...settings, topics: "Nope" }), /topics folder/i);
  await assert.rejects(vault.check({ ...settings, template: "Topics" }), /topic template/i);
  await assert.rejects(vault.check({ ...settings, notes: "../.." }), /notes folder/i);
});

test("finds a moved note by its lesson and counts unreadable ones", async t => {
  const { root, write, vault } = makeVault(t);
  write("Notes/Class/Renamed.md", "---\ntags:\nLearnHarness: chat_1\n---\nbody");
  write("Notes/Class/Mentions.md", "---\ntags:\n---\nLearnHarness: chat_2\n");
  assert.deepEqual(await vault.find(root, "Notes", "chat_1"), { path: "Notes/Class/Renamed.md", unreadable: 0 });
  write("Notes/Locked.md", "x"); chmodSync(path.join(root, "Notes/Locked.md"), 0);
  assert.deepEqual(await vault.find(root, "Notes", "chat_2"), { path: null, unreadable: 1 });
});

test("refuses text that is not UTF-8", async t => {
  const { root, write, vault } = makeVault(t);
  write("Notes/Bad.md", Uint8Array.of(0x61, 0xff));
  await assert.rejects(vault.read(root, "Notes/Bad.md"), code("unreadable"));
});

test("stops a stuck read without freezing, then keeps working", async t => {
  const { root, vault } = makeVault(t, { file: 400, search: 5000 });
  await vault.read(root, "Topics/Biology.md");
  execFileSync("mkfifo", [path.join(root, "Notes/Stuck.md")]); // Blocks like an online-only file.
  let ticks = 0;
  const timer = setInterval(() => ticks++, 20);
  const stuck = assert.rejects(vault.read(root, "Notes/Stuck.md"), code("timeout"));
  const next = vault.read(root, "Topics/Biology.md");
  await stuck;
  clearInterval(timer);
  assert.ok(ticks >= 8, `the timer ran ${ticks} times`);
  assert.equal((await next).text, "bio\n");
});

test("finds a note moved out of the notes folder, and one with long properties", async t => {
  const { root, write, vault } = makeVault(t);
  write("Archive/Old.md", `---\naliases: ${"x".repeat(9000)}\nLearnHarness: "chat_1"\n---\nbody`);
  assert.deepEqual(await vault.find(root, "Notes", "chat_1"), { path: "Archive/Old.md", unreadable: 0 });
  write("Notes/Copy.md", "---\nLearnHarness: chat_1\n---\n");
  assert.equal((await vault.find(root, "Notes", "chat_1")).path, "Notes/Copy.md", "the notes folder comes first");
});
