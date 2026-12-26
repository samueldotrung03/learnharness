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
  return /^LearnHarness:[ \t]*(["']?)([^"'\r\n]*?)\1[ \t]*\r?$/m.exec(properties)?.[2] ?? null;
}

export function newNoteLines(before: string, now: string): string {
  const old = new Map<string, number>();
  for (const line of before.split(/\r?\n/)) old.set(line, (old.get(line) ?? 0) + 1);
  return trimLines(now.split(/\r?\n/).filter(line => {
    const left = old.get(line) ?? 0;
    if (left) old.set(line, left - 1);
    return !left;
  }).join("\n"));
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
  let fence = "", found: number | null = null, offset = 0;
  for (const line of note.split("\n")) {
    const marker = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(line.replace(/\r$/, ""));
    if (fence) {
      if (marker && marker[1]![0] === fence[0] && marker[1]!.length >= fence.length && isBlank(marker[2]!)) fence = "";
    } else if (marker) fence = marker[1]!;
    else if (/^# +References\s*$/i.test(line)) found = offset;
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
