import type { PluginStorage } from "learnharness-plugin-api";
import type { SaveRecord, Settings, Topic } from "./types.ts";

/** A write that has started. `before` is the old note's hash, `size` its length
 * in bytes, and `tail` everything written from byte `at` to the end. `newTopics` are the
 * topic pages to make once the note is written. */
export interface Pending { kind: "create" | "append"; path: string; before: string; size: number; at: number; tail: string; record: SaveRecord; newTopics: Topic[] }
/** `skipped` is the last taught message when the learner chose Skip. */
export interface LessonState { record: SaveRecord | null; skipped: string | null; pending: Pending | null }
export interface State { version: 1; settings: Settings; lastFolder: string; lessons: Record<string, LessonState> }
export interface StateFile { read(): Promise<State>; change(fn: (state: State) => void): Promise<State> }

const FILE = "state.json";

function parse(text: string | undefined): State {
  if (text === undefined) return { version: 1, settings: { vault: "", notes: "", topics: "", template: "", model: null }, lastFolder: "", lessons: {} };
  const state = JSON.parse(text) as State;
  if (state.version !== 1) throw new Error("Save to Obsidian's records were made by a newer version.");
  return state;
}

export function openState(storage: PluginStorage): StateFile {
  return {
    read: () => storage.withWriteScope(files => parse(files.readText(FILE))),
    change: fn => storage.withWriteScope(files => {
      const state = parse(files.readText(FILE));
      fn(state);
      files.replaceText(FILE, JSON.stringify(state));
      return state;
    }),
  };
}

export function lessonState(state: State, sessionId: string): LessonState {
  return state.lessons[sessionId] ??= { record: null, skipped: null, pending: null };
}
