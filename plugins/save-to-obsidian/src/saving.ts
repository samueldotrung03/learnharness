import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open as openFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ChatRecord } from "learnharness-plugin-api";
import { lessonParts } from "./lesson.ts";
import { addedPart, createNote, fileTitle, freeTitle, insertPart, lessonIdOf, linkedTopics, nameKey, nameTaken, newNoteLines, referencesAt, topicLink } from "./note.ts";
import { lessonState, type Pending, type State, type StateFile } from "./state.ts";
import type { OpenSave, SaveRecord, SaveRequest, Settings, Shape, Topic, VaultIndex } from "./types.ts";
import { VaultError, type Vault, type VaultCode } from "./vault.ts";

export interface Saving {
  open(sessionId: string, shape: Shape): Promise<OpenSave>;
  /** What the next save builds on, as the last `open` found it. */
  base(sessionId: string): Promise<SaveRecord | null>;
  save(request: SaveRequest): Promise<{ path: string; failedTopics: string[] }>;
}

const WARNINGS = {
  "old-note-may-exist": "An earlier note for this lesson may still exist.",
  "last-save-interrupted": "The last save may have been interrupted. Check the note in Obsidian before saving again.",
};
/** These refusals happen before anything is written. */
const NOTHING_WRITTEN: VaultCode[] = ["exists", "changed", "not-found", "outside", "missing-vault"];
const TRIES = 3;
const GONE = "The note could no longer be found. Nothing was saved.";

const isBlank = (text: string) => !text.trim();
const isCode = (error: unknown, ...codes: VaultCode[]) => error instanceof VaultError && codes.includes(error.code);

export function createSaving(deps: { vault: Vault; state: StateFile; dataDirectory: string; learningDirectory: string;
  getSession(id: string): ChatRecord | null; now(): Date }): Saving {
  const { vault, state } = deps;
  const queues = new Map<string, Promise<unknown>>();
  /** Lessons whose old note was not found, though it may still exist. */
  const replacing = new Set<string>();

  function inOrder<T>(sessionId: string, job: () => Promise<T>): Promise<T> {
    const next = (queues.get(sessionId) ?? Promise.resolve()).catch(() => {}).then(job);
    queues.set(sessionId, next);
    const forget = () => { if (queues.get(sessionId) === next) queues.delete(sessionId); };
    void next.then(forget, forget);
    return next;
  }
  function lessonOf(sessionId: string): ChatRecord {
    const chat = /^[A-Za-z0-9_-]{1,250}$/.test(sessionId) ? deps.getSession(sessionId) : null;
    if (!chat) throw new Error("This lesson could not be found.");
    return chat;
  }
  async function lessonNotes(sessionId: string): Promise<string> {
    let handle;
    try {
      handle = await openFile(path.join(deps.learningDirectory, "core-plugin-data", "session-notes", `${sessionId}.md`), constants.O_RDONLY | constants.O_NOFOLLOW);
      return await handle.readFile("utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw new Error("Your lesson notes could not be read.", { cause: error });
    } finally { await handle?.close(); }
  }
  const setRecord = (sessionId: string, record: SaveRecord | null) => state.change(value => {
    Object.assign(lessonState(value, sessionId), { record, pending: null });
  });
  const setPending = (sessionId: string, pending: Pending | null) => state.change(value => { lessonState(value, sessionId).pending = pending; });

  /** Finishes or clears a save that never got recorded. False means the note
   * no longer shows what happened; `pending` then stays until the learner confirms. */
  async function settlePending(sessionId: string, pending: Pending, settings: Settings): Promise<boolean> {
    let file = pending.path, outcome: "saved" | "untouched" | "unclear";
    try { outcome = await vault.settle(settings.vault, file, pending); }
    catch (error) {
      if (!isCode(error, "not-found")) throw error;
      const found = await vault.find(settings.vault, settings.notes, sessionId);
      if (found.path) {
        file = found.path;
        outcome = await vault.settle(settings.vault, file, pending);
      } else outcome = found.unreadable || pending.record.vault !== settings.vault ? "unclear" : "untouched";
    }
    if (outcome === "unclear" && pending.kind === "create" && file) {
      // The learner may have edited the note after it was written in full.
      const text = await vault.read(settings.vault, file).then(note => note.text, () => "");
      if (lessonIdOf(text) === sessionId && referencesAt(text) !== null) outcome = "saved";
    }
    if (outcome === "saved") {
      await setRecord(sessionId, { ...pending.record, vault: settings.vault, path: file });
      // The save already reported a problem. A page that still fails can be added from the next save.
      if (pending.newTopics.length) await vault.read(settings.vault, settings.template).then(template => makeTopics(settings, pending.newTopics, template.text), () => {});
    }
    else if (outcome === "untouched") await setPending(sessionId, null);
    return outcome !== "unclear";
  }

  /** Finds the note this lesson was saved to, wherever it was moved. */
  async function locate(sessionId: string): Promise<{ state: State; record: SaveRecord | null; warning: OpenSave["warning"] }> {
    let current = await state.read();
    const { settings } = current;
    let warning: OpenSave["warning"] = "";
    const pending = current.lessons[sessionId]?.pending;
    if (pending) {
      if (!await settlePending(sessionId, pending, settings)) warning = "last-save-interrupted";
      current = await state.read();
    }
    let record = current.lessons[sessionId]?.record ?? null;
    replacing.delete(sessionId);
    if (record) {
      const note = await vault.read(settings.vault, record.path).catch(error => {
        if (isCode(error, "not-found")) return null;
        throw error;
      });
      // Another note can have taken the old name, so the note itself must name this lesson.
      if (!note || lessonIdOf(note.text) !== sessionId) {
        const found = await vault.find(settings.vault, settings.notes, sessionId);
        if (found.path) {
          const moved = { ...record, vault: settings.vault, path: found.path };
          current = await state.change(value => { lessonState(value, sessionId).record = moved; });
          record = moved;
        } else {
          // A note at the old place may be this one without its property, and another vault may still hold it.
          const mayExist = found.unreadable || record.vault !== settings.vault || note && note.text.includes(`# ${record.title}`);
          record = null;
          if (mayExist) { warning ||= "old-note-may-exist"; replacing.add(sessionId); }
          else current = await state.change(value => { lessonState(value, sessionId).record = null; });
        }
      }
    }
    return { state: current, record, warning };
  }

  async function backUp(sessionId: string, text: string, hash: string): Promise<void> {
    const folder = path.join(deps.dataDirectory, "backups", sessionId);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const file = path.join(folder, `${deps.now().toISOString().replace(/[:.]/g, "-")}-${hash.slice(0, 8)}.md`);
    try { await writeFile(file, text, { flag: "wx", mode: 0o600, flush: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }

  /** Records the write before it starts, so an interrupted one can be settled. */
  async function write(sessionId: string, pending: Pending, job: () => Promise<void>): Promise<void> {
    await setPending(sessionId, pending);
    try { await job(); }
    catch (error) {
      if (isCode(error, ...NOTHING_WRITTEN)) await setPending(sessionId, null);
      throw error;
    }
    await setRecord(sessionId, pending.record);
  }

  /** Makes the pages that do not exist yet and names those that failed. */
  async function makeTopics(settings: Settings, topics: Topic[], template: string): Promise<string[]> {
    const failed: string[] = [];
    for (const topic of topics) {
      try { await vault.create(settings.vault, `${topic.path}.md`, template); }
      catch (error) { if (!isCode(error, "exists")) failed.push(topic.name); }
    }
    return failed;
  }

  async function createLesson(chat: ChatRecord, request: SaveRequest, settings: Settings, index: VaultIndex, topics: Topic[], newTopics: Topic[], notes: string): Promise<string> {
    const title = request.title.replace(/\s+/g, " ").trim() || "Lesson", name = fileTitle(title);
    if (!index.folders.includes(request.folder)) throw new Error("Choose a folder inside the notes folder.");
    if (nameTaken(name, index.notes)) throw new Error(`Another note is already called "${name}". Try "${freeTitle(name, index.notes)}".`);
    if (newTopics.some(topic => nameKey(topic.name) === nameKey(name))) throw new Error(`"${name}" is also a new topic. Remove that topic or use the title "${freeTitle(`${name} (lesson)`, index.notes)}".`);
    const now = deps.now(), file = [request.folder, `${name}.md`].filter(Boolean).join("/");
    const text = createNote({ lessonId: chat.id, title, createdAt: new Date(chat.createdAt), now, links: topics.map(topic => topicLink(topic, index.notes)), summary: request.summary, notes });
    const record: SaveRecord = { vault: settings.vault, path: file, title, covered: request.covered, notes, summary: request.summary.trim(), savedAt: now.toISOString() };
    const before = createHash("sha256").digest("hex");
    await write(chat.id, { kind: "create", path: file, before, size: 0, at: 0, tail: text, record, newTopics }, () => vault.create(settings.vault, file, text));
    await state.change(value => { value.lastFolder = request.folder; });
    return file;
  }

  async function addToLesson(old: SaveRecord, request: SaveRequest, settings: Settings, index: VaultIndex, topics: Topic[], newTopics: Topic[], notes: string): Promise<string> {
    const now = deps.now();
    const record: SaveRecord = {
      ...old, covered: [...new Set([...old.covered, ...request.covered])], notes,
      summary: [old.summary, request.summary.trim()].filter(Boolean).join("\n"), savedAt: now.toISOString(),
    };
    for (let attempt = 1; ; attempt++) {
      const note = await vault.read(settings.vault, old.path);
      if (lessonIdOf(note.text) !== request.sessionId) throw new Error(GONE);
      const linked = linkedTopics(note.text);
      const links = topics.filter(topic => !linked.has(nameKey(topic.name))).map(topic => topicLink(topic, index.notes));
      const { text, at } = insertPart(note.text, addedPart({ now, links, summary: request.summary, notes: newNoteLines(old.notes, notes) }));
      const tail = text.slice(at), start = Buffer.byteLength(note.text.slice(0, at));
      await backUp(request.sessionId, note.text, note.hash);
      try {
        await write(request.sessionId, { kind: "append", path: old.path, before: note.hash, size: Buffer.byteLength(note.text), at: start, tail, record, newTopics },
          () => vault.insert(settings.vault, old.path, start, tail, note.hash));
        return old.path;
      } catch (error) { if (!isCode(error, "changed") || attempt === TRIES) throw error; }
    }
  }

  function chooseTopics(names: string[], settings: Settings, index: VaultIndex): { topic: Topic; isNew: boolean }[] {
    const chosen = new Map<string, { topic: Topic; isNew: boolean }>();
    for (const given of names) {
      if (isBlank(given)) continue;
      const known = index.topics.find(topic => nameKey(topic.name) === nameKey(given.trim()));
      const name = known?.name ?? fileTitle(given);
      const topic = known ?? index.topics.find(other => nameKey(other.name) === nameKey(name));
      chosen.set(nameKey(name), topic ? { topic, isNew: false } : { topic: { name, path: `${settings.topics}/${name}` }, isNew: true });
    }
    return [...chosen.values()];
  }

  return {
    open: (sessionId, shape) => inOrder(sessionId, async () => {
      const chat = lessonOf(sessionId);
      const { state: { settings, lastFolder }, record, warning } = await locate(sessionId);
      const index = await vault.index(settings), notes = await lessonNotes(sessionId);
      const parts = lessonParts(chat, shape, record?.covered ?? []).flatMap(part => part.ids);
      const common = { folders: index.folders, topics: index.topics, parts, warning };
      if (!record) {
        return { ...common, mode: "create", title: freeTitle(fileTitle(chat.title), index.notes), folder: index.folders.includes(lastFolder) ? lastFolder : "", hasNotes: !isBlank(notes), nothingNew: false };
      }
      const { dir, name } = path.posix.parse(record.path), hasNotes = !isBlank(newNoteLines(record.notes, notes));
      return { ...common, mode: "append", title: name, folder: dir, hasNotes, nothingNew: !hasNotes && !parts.length };
    }),

    base: async sessionId => replacing.has(sessionId) ? null : (await state.read()).lessons[sessionId]?.record ?? null,

    save: request => inOrder(request.sessionId, async () => {
      const { sessionId } = request, chat = lessonOf(sessionId);
      const known = new Set(lessonParts(chat, request.shape, []).flatMap(part => part.ids));
      if (request.covered.some(id => !known.has(id))) throw new Error("The lesson changed. Close this window and open it again.");
      const { state: { settings }, record, warning } = await locate(sessionId);
      if (warning && !request.confirmed) throw new Error(WARNINGS[warning]);
      if (request.mode === "append" && !record) throw new Error(GONE);
      const index = await vault.index(settings), notes = await lessonNotes(sessionId);
      const topics = chooseTopics(request.topics, settings, index), added = topics.filter(topic => topic.isNew).map(({ topic }) => topic);

      const taught = !record || request.covered.some(id => !record.covered.includes(id));
      // A repeated click, or a retry of a save that did finish, has nothing left to write.
      const done = record && !taught && isBlank(newNoteLines(record.notes, notes));
      if (record && !done && request.mode === "create") throw new Error("This lesson already has a note. Check the summary of the new parts, then save again.");
      if (taught && isBlank(request.summary)) throw new Error("The summary is empty.");
      const template = added.length ? (await vault.read(settings.vault, settings.template)).text : "";
      const all = topics.map(({ topic }) => topic);
      const file = done ? record.path : record ? await addToLesson(record, request, settings, index, all, added, notes) : await createLesson(chat, request, settings, index, all, added, notes);
      return { path: file, failedTopics: await makeTopics(settings, added, template) };
    }),
  };
}
