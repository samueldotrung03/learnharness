import type { Topic } from "./types.ts";

const two = (value: number) => String(value).padStart(2, "0");
const isoDate = (date: Date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
/** Names that differ only in letter case or accent form are the same name. */
export const nameKey = (name: string) => name.normalize("NFC").toLowerCase();
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
const isBlank = (text: string) => !text.trim();
/** Typed notes keep their indentation; only blank lines around them go. */
const trimLines = (text: string) => text.replace(/^(?:[^\S\n]*\n)+/, "").replace(/\s*\n\s*$/, "");

/** A name that works as a file name and inside an Obsidian link. */
export function fileTitle(title: string): string {
  const clean = title.replace(/[\\/:*?"<>|#^[\]\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim().replace(/^[. ]+/, "");
  return [...clean].slice(0, 120).join("").replace(/[. ]+$/, "") || "Lesson";
}

export function nameTaken(name: string, notes: readonly string[]): boolean {
  return notes.some(note => nameKey(baseName(note)) === nameKey(name));
}

export function freeTitle(title: string, notes: readonly string[]): string {
  if (!nameTaken(title, notes)) return title;
  for (let count = 1; ; count++) {
    const next = `${title} (lesson${count === 1 ? "" : ` ${count}`})`;
    if (!nameTaken(next, notes)) return next;
  }
}

/** Obsidian resolves a plain link by name, so a shared name needs the full path. */
export function topicLink(topic: Topic, notes: readonly string[]): string {
  const shared = notes.some(note => nameKey(note) !== nameKey(`${topic.path}.md`) && nameKey(baseName(note)) === nameKey(topic.name));
  return `[[${shared ? topic.path : topic.name}]]`;
}

export function linkedTopics(note: string): Set<string> {
  return new Set([...note.matchAll(/\[\[([^\]|#]+)/g)].map(match => nameKey(baseName(match[1]!.trim()))));
}

/** The lesson a note was saved from, as its properties say. */
export function lessonIdOf(note: string): string | null {
  const properties = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(note)?.[1] ?? "";
  const value = /^LearnHarness:(.*)$/m.exec(properties)?.[1]?.trim();
  return value?.replace(/^(["'])(.*)\1$/, "$2") ?? null;
}

/** Splits text into lines and says which belong to a code block. */
function* markedLines(text: string): Generator<{ line: string; code: "" | "first" | "rest" | "last" }> {
  let fence = "";
  for (const line of text.split("\n")) {
    const marker = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(line.replace(/\r$/, ""));
    if (fence) {
      const closes = marker && marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && isBlank(marker[2]!);
      yield { line, code: closes ? "last" : "rest" };
      if (closes) fence = "";
    } else {
      yield { line, code: marker ? "first" : "" };
      if (marker) fence = marker[1]!;
    }
  }
}

/** Lines, with each closed code block kept together. `gap` means a blank line came before. */
function noteBlocks(text: string): { text: string; gap: boolean }[] {
  const blocks: { text: string; gap: boolean }[] = [];
  const lines = [...markedLines(text.replace(/\r\n/g, "\n"))];
  const fence = lines.findLastIndex(({ code }) => code === "first" || code === "last");
  const plainFrom = lines[fence]?.code === "first" ? fence : lines.length;
  let gap = false;
  for (const [index, { line, code }] of lines.entries()) {
    if (index < plainFrom && (code === "rest" || code === "last")) blocks.at(-1)!.text += `\n${line}`;
    else if (isBlank(line)) gap = true;
    else { blocks.push({ text: line, gap }); gap = false; }
  }
  return blocks;
}

/** What was written since the last save. A changed code block is new as a whole. */
export function newNoteLines(before: string, now: string): string {
  const old = new Map<string, number>();
  for (const { text } of noteBlocks(before)) old.set(text, (old.get(text) ?? 0) + 1);
  let added = "", gap = false;
  for (const block of noteBlocks(now)) {
    gap ||= block.gap;
    const left = old.get(block.text) ?? 0;
    if (left) { old.set(block.text, left - 1); continue; }
    added += `${added ? gap ? "\n\n" : "\n" : ""}${block.text}`;
    gap = false;
  }
  return trimLines(added);
}

export function createNote(o: { lessonId: string; title: string; createdAt: Date; now: Date; links: string[]; summary: string; notes: string }): string {
  const start = o.createdAt;
  const notes = isBlank(o.notes) ? "" : `## My notes\n${trimLines(o.notes)}\n\n`;
  return `---
tags:
Start date: "${two(start.getMonth() + 1)}-${two(start.getDate())}-${start.getFullYear()} ${two(start.getHours())}:${two(start.getMinutes())}"
Last Updated: ${isoDate(o.now)}
LearnHarness: ${o.lessonId}
---
Tag: ${o.links.join(" ")}

# ${o.title}

## What I learned
${o.summary.trim()}

${notes}# References
LearnHarness lesson, ${isoDate(o.now)}
`;
}

export function addedPart(o: { now: Date; links: string[]; summary: string; notes: string }): string {
  const tag = o.links.length ? `Tag: ${o.links.join(" ")}\n` : "";
  const summary = isBlank(o.summary) ? "" : `\n${o.summary.trim()}\n`;
  const notes = isBlank(o.notes) ? "" : `\n### My notes\n${trimLines(o.notes)}\n`;
  return `## Added ${isoDate(o.now)}\n${tag}${summary}${notes}`;
}

/** Character index of the last `# References` heading outside code fences. */
export function referencesAt(note: string): number | null {
  let found: number | null = null, offset = 0;
  for (const { line, code } of markedLines(note)) {
    if (!code && /^# +References\s*$/i.test(line)) found = offset;
    offset += line.length + 1;
  }
  return found;
}

/** `at` counts characters; everything before it is left as it was. */
export function insertPart(note: string, part: string): { text: string; at: number } {
  const end = note.includes("\r\n") ? "\r\n" : "\n";
  const body = part.replace(/\r?\n/g, end);
  const at = referencesAt(note) ?? note.length;
  const before = note.slice(0, at), after = note.slice(at);
  const gap = !before || /\n\r?\n$/.test(before) ? "" : before.endsWith("\n") ? end : end + end;
  return { text: before + gap + body + (after ? end + after : ""), at };
}
