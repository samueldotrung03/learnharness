import { nameKey } from "./note.ts";
import type { OpenSave, Shape, Suggestion } from "./types.ts";

/** What the learner is about to save. It outlives the window, so closing it by
 * accident loses nothing. */
export interface Draft {
  readonly mode: OpenSave["mode"];
  title: string;
  folder: string;
  topics: Suggestion["topics"];
  summary: string;
  covered: string[];
  stage: "asking" | "ready" | "failed";
  error: string;
  /** Asks the AI again. */
  retry(): void;
  /** Reports when the AI answers or fails. */
  observe(listener: () => void): () => void;
}

export interface Drafts {
  /** Continues this lesson's draft if it can still be saved, or starts one and asks the AI for a summary. */
  start(sessionId: string, shape: Shape, open: OpenSave): Draft;
  discard(sessionId: string): void;
}

export function createDrafts(calls: { suggest(sessionId: string, shape: Shape, requestId: string): Promise<Suggestion>; cancel(requestId: string): void }): Drafts {
  const drafts = new Map<string, { draft: Draft; stop(): void }>();

  function create(sessionId: string, shape: Shape, open: OpenSave) {
    const listeners = new Set<() => void>();
    let asking: string | null = null;
    const ask = async () => {
      const requestId = crypto.randomUUID();
      asking = requestId;
      draft.stage = "asking"; draft.error = "";
      try {
        const answer = await calls.suggest(sessionId, shape, requestId);
        if (asking !== requestId) return;
        const known = new Set(draft.topics.map(topic => nameKey(topic.name)));
        draft.topics = [...draft.topics, ...answer.topics.filter(topic => !known.has(nameKey(topic.name)))];
        draft.summary = answer.summary; draft.covered = answer.covered; draft.stage = "ready";
      } catch (error) {
        if (asking !== requestId) return;
        draft.stage = "failed"; draft.error = error instanceof Error ? error.message : String(error);
      }
      asking = null;
      for (const listener of listeners) listener();
    };
    const draft: Draft = {
      mode: open.mode, title: open.title, folder: open.folder, topics: [], summary: "", covered: [], stage: "asking", error: "",
      retry() { void ask(); for (const listener of listeners) listener(); },
      observe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
    void ask();
    return { draft, stop() { if (asking) calls.cancel(asking); asking = null; } };
  }

  function discard(sessionId: string) {
    drafts.get(sessionId)?.stop();
    drafts.delete(sessionId);
  }
  return {
    start(sessionId, shape, open) {
      const existing = drafts.get(sessionId);
      // A summary of messages that are gone can no longer be saved.
      if (existing?.draft.mode === open.mode && existing.draft.covered.every(id => open.parts.includes(id))) {
        if (!open.folders.includes(existing.draft.folder)) existing.draft.folder = open.folder;
        return existing.draft;
      }
      discard(sessionId);
      const entry = create(sessionId, shape, open);
      drafts.set(sessionId, entry);
      return entry.draft;
    },
    discard,
  };
}
