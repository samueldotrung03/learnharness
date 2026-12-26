import assert from "node:assert/strict";
import { test } from "node:test";
import { addedPart, createNote, fileTitle, freeTitle, insertPart, lessonIdOf, linkedTopics, nameTaken, newNoteLines, topicLink } from "../src/note.ts";

const base = {
  lessonId: "chat_1", title: "How neurons fire", createdAt: new Date(2026, 11, 25, 21, 40), now: new Date(2026, 11, 26, 9, 0),
  links: ["[[Biology]]"], summary: "- A neuron fires past a threshold.", notes: "All or nothing!",
};

test("creates the agreed note", () => {
  assert.equal(createNote(base), `---
tags:
Start date: "12-25-2026 21:40"
Last Updated: 2026-12-26
LearnHarness: chat_1
---
Tag: [[Biology]]

# How neurons fire

## What I learned
- A neuron fires past a threshold.

## My notes
All or nothing!

# References
LearnHarness lesson, 2026-12-26
`);
});

test("leaves out My notes when there are none", () => {
  assert.doesNotMatch(createNote({ ...base, notes: "  \n" }), /## My notes/);
});

test("keeps the lesson notes exactly as typed", () => {
  assert.ok(createNote({ ...base, notes: "    code\n\ttab  " }).includes("## My notes\n    code\n\ttab  \n\n# References"));
});

test("writes an added part with its topics and new notes", () => {
  assert.equal(addedPart({ now: new Date(2026, 11, 28), links: ["[[Biology]]", "[[Cells]]"], summary: "- Myelin speeds signals.", notes: "fast!" }),
    "## Added 2026-12-28\nTag: [[Biology]] [[Cells]]\n\n- Myelin speeds signals.\n\n### My notes\nfast!\n");
  assert.equal(addedPart({ now: new Date(2026, 11, 28), links: [], summary: "- New.", notes: "" }), "## Added 2026-12-28\n\n- New.\n");
  assert.equal(addedPart({ now: new Date(2026, 11, 28), links: ["[[Cells]]"], summary: "", notes: "late" }), "## Added 2026-12-28\nTag: [[Cells]]\n\n### My notes\nlate\n");
});

test("adds a part before the last References heading and changes nothing else", () => {
  const note = "# A\n\n```\n# References\n```\n\nmine\n\n# References\nbook";
  const { text, at } = insertPart(note, "## Added 2026-12-28\n\n- New.\n");
  assert.equal(note.slice(at), "# References\nbook");
  assert.equal(text, `${note.slice(0, at)}## Added 2026-12-28\n\n- New.\n\n${note.slice(at)}`);
});

test("adds at the end when References exists only inside code", () => {
  const note = "# A\n\n```\n# References\n```";
  const { text, at } = insertPart(note, "## Added\n");
  assert.equal(at, note.length);
  assert.equal(text, `${note}\n\n## Added\n`);
  assert.equal(insertPart("~~~\n# References\n```\n~~~\n", "## Added\n").text, "~~~\n# References\n```\n~~~\n\n## Added\n");
});

test("keeps Windows line endings", () => {
  const { text } = insertPart("# A\r\nmine\r\n\r\n# References\r\n", "## Added\n\n- New.\n");
  assert.doesNotMatch(text, /[^\r]\n/);
  assert.ok(text.endsWith("- New.\r\n\r\n# References\r\n"));
});

test("makes names that are safe for files and links", () => {
  assert.equal(fileTitle("C#: what is [x]?"), "C what is x");
  assert.equal(fileTitle("..hidden/../path"), "hidden .. path");
  assert.equal(fileTitle(" ?? "), "Lesson");
  assert.equal(fileTitle("a\nb\u0000c"), "a b c");
  assert.equal(fileTitle("x".repeat(200)).length, 120);
  assert.equal(fileTitle("Ends with dots..."), "Ends with dots");
});

test("finds a taken name in any letter case or accent form", () => {
  assert.ok(nameTaken("leetcode", ["Folder/LeetCode.md"]));
  assert.ok(nameTaken("Caf\u00e9", ["Cafe\u0301.md"]));
  assert.ok(!nameTaken("Graph", ["Graphs.md"]));
  assert.equal(freeTitle("Trees", ["a/graphs.md"]), "Trees");
  assert.equal(freeTitle("Graphs", ["a/graphs.md", "b/Graphs (lesson).md"]), "Graphs (lesson 2)");
});

test("uses the full path only when a topic shares its name", () => {
  const topic = { name: "Graphs", path: "Topics/Graphs" };
  assert.equal(topicLink(topic, ["Topics/Graphs.md"]), "[[Graphs]]");
  assert.equal(topicLink(topic, []), "[[Graphs]]");
  assert.equal(topicLink(topic, ["Topics/Graphs.md", "Notes/graphs.md"]), "[[Topics/Graphs]]");
});

test("finds links already in a note", () => {
  assert.deepEqual([...linkedTopics("[[Topics/Graphs|g]] [[Biology#Cells]] [[Trees.md]]")], ["graphs", "biology", "trees"]);
});

test("keeps only new note lines", () => {
  assert.equal(newNoteLines("a\nb", "a\nb\nb\nc"), "b\nc");
  assert.equal(newNoteLines("a\nb", "a\nb"), "");
  assert.equal(newNoteLines("a", "a\n\n  new"), "  new");
});

test("skips References inside code in a note with Windows line endings", () => {
  const note = "```\r\n# References\r\n```\r\n\r\n# References\r\nbook\r\n";
  assert.equal(note.slice(insertPart(note, "## Added\n").at), "# References\r\nbook\r\n");
});

test("does not take code written on one line for an open code block", () => {
  const note = "```x```\n\n# References\nbook\n";
  assert.equal(note.slice(insertPart(note, "## Added\n").at), "# References\nbook\n");
});

test("keeps paragraph breaks and whole code blocks in new notes", () => {
  assert.equal(newNoteLines("a\n", "a\nb\n\nc\n"), "b\n\nc");
  assert.equal(newNoteLines("p\n\nq", "new1\n\nnew2\n\np\n\nq"), "new1\n\nnew2");
  assert.equal(newNoteLines("```\nx = 1\n```\nend", "```\nx = 1\n\ny = 2\n```\nend"), "```\nx = 1\n\ny = 2\n```");
  assert.equal(newNoteLines("```\nx = 1\n```", "```\nx = 1\n```\r\nmore"), "more");
});

test("adds only the new line after a code block that was never closed", () => {
  assert.equal(newNoteLines("```\nx\n\nold", "```\nx\n\nold\nnew"), "new");
  assert.equal(newNoteLines("```\nx\nold", "```\nx\nold\n\n"), "");
});

test("reads the lesson of a note, also from a line made to be slow", () => {
  assert.equal(lessonIdOf("---\r\ntags:\r\nLearnHarness: 'chat_1' \r\n---\r\n"), "chat_1");
  assert.equal(lessonIdOf("---\nLearnHarness: chat_1\n---\n"), "chat_1");
  assert.equal(lessonIdOf("---\ntags:\n---\nLearnHarness: chat_1\n"), null);
  const start = performance.now();
  lessonIdOf(`---\nLearnHarness:${" ".repeat(3000)}"x\n---\n`);
  assert.ok(performance.now() - start < 200);
});
