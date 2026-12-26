import type { Draft } from "./drafts.ts";
import { fileTitle, nameKey } from "./note.ts";
import type { Status, Suggestion, Topic } from "./types.ts";

export const STATUS_LABELS: Record<Status, string> = { unsaved: "Save to Obsidian", saved: "Saved to Obsidian", new: "New parts to save" };

export const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** Matching topics that are not chosen yet, then the typed text as a new one. */
export function topicChoices(query: string, topics: readonly Topic[], chosen: readonly string[]): Suggestion["topics"] {
  const taken = new Set(chosen.map(nameKey)), wanted = nameKey(query.trim());
  const found = topics.filter(topic => nameKey(topic.name).includes(wanted) && !taken.has(nameKey(topic.name))).map(({ name }) => ({ name, isNew: false }));
  const name = fileTitle(query), usable = /[\p{L}\p{N}]/u.test(query);
  const exists = taken.has(nameKey(name)) || topics.some(topic => [wanted, nameKey(name)].includes(nameKey(topic.name)));
  return usable && !exists ? [...found, { name, isNew: true }] : found;
}

/** Why Save cannot be pressed yet, or "" when it can. */
export function blockedReason(draft: Draft): string {
  if (draft.stage !== "ready") return draft.stage === "asking" ? "Writing a summary…" : "The summary is missing.";
  if (draft.mode === "create" && !draft.title.trim()) return "Enter a title.";
  if (draft.mode === "create" && !draft.folder) return "Choose a folder.";
  return draft.covered.length && !draft.summary.trim() ? "The summary is empty." : "";
}
