import path from "node:path";
import type { ChatRecord, PluginBackendContext } from "learnharness-plugin-api";
import { lessonParts, lessonStatus, taughtIds } from "./lesson.ts";
import { nameKey } from "./note.ts";
import { createSaving } from "./saving.ts";
import { lessonState, openState } from "./state.ts";
import { modelOptions, suggest } from "./summary.ts";
import { SETTING_NAMES, type SaveRequest, type Settings, type SettingsView, type Shape } from "./types.ts";
import { openVault } from "./vault.ts";

type Check = (value: unknown) => boolean;
const text: Check = value => typeof value === "string";
const texts: Check = value => Array.isArray(value) && value.every(text);
const id: Check = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,250}$/.test(value);
const shape: Check = value => value === "teaching" || value === "practice";
const model: Check = value => typeof value === "object" && value !== null && Object.keys(value).length === 2 && "provider" in value && text(value.provider) && "id" in value && text(value.id);

function read<T>(input: unknown, checks: Record<string, Check>, partial = false): T {
  const value = input as Record<string, unknown>;
  const valid = typeof input === "object" && input !== null && !Array.isArray(input) && Object.keys(value).every(key => Object.hasOwn(checks, key)) &&
    Object.entries(checks).every(([key, check]) => Object.hasOwn(value, key) ? check(value[key]) : partial);
  if (!valid) throw new Error("Unexpected input.");
  return input as T;
}

const missingOf = (settings: Settings) => (Object.keys(SETTING_NAMES) as (keyof Settings)[]).filter(key => !settings[key]);
const PATHS = ["notes", "topics", "template"] as const;

export function activate(ctx: PluginBackendContext): () => Promise<void> {
  const vault = openVault(path.join(ctx.directory, "vault-worker.cjs"));
  const state = openState(ctx.storage);
  const saving = createSaving({ vault, state, dataDirectory: ctx.dataDirectory, learningDirectory: ctx.learning.directory, getSession: sessionId => ctx.learning.getSession(sessionId), now: () => new Date() });
  const asking = new Map<string, AbortController>(), running = new Set<Promise<unknown>>();
  const taught = new Map<string, { updatedAt: string; ids: string[] }>();
  const changed = () => { if (!ctx.signal.aborted) ctx.events.emit("changed"); };

  function handle<T>(name: string, checks: Record<string, Check> | null, job: (input: T) => unknown, partial = false) {
    ctx.handle(name, async input => {
      ctx.signal.throwIfAborted();
      return job(checks ? read<T>(input, checks, partial) : undefined as T);
    });
  }
  async function readySettings(): Promise<Settings & { model: NonNullable<Settings["model"]> }> {
    const { settings } = await state.read(), missing = missingOf(settings);
    if (missing.length || !settings.model) throw new Error(`Finish setting up Save to Obsidian. Still needed: ${missing.map(key => SETTING_NAMES[key]).join(", ")}.`);
    return { ...settings, model: settings.model };
  }
  const models = async () => modelOptions(await ctx.inference.catalog());
  async function settingsView(): Promise<SettingsView> {
    const { settings } = await state.read();
    return { settings, missing: missingOf(settings), models: await models().catch(() => []) };
  }
  const only = (settings: Settings, key?: typeof PATHS[number]): Settings =>
    ({ vault: settings.vault, notes: "", topics: "", template: "", model: null, ...key && { [key]: settings[key] } });

  handle("get-settings", null, settingsView);

  handle<Partial<Settings>>("save-settings", { vault: text, notes: text, topics: text, template: text, model: value => value === null || model(value) }, async patch => {
    const old = (await state.read()).settings, next = { ...old, ...patch };
    if (patch.vault) {
      next.vault = path.resolve("/", patch.vault.trim());
      if (!path.isAbsolute(patch.vault.trim())) throw new Error("The vault folder must be a full path, starting with /.");
      await vault.check(only(next));
    }
    // Without a new vault, only the changed folders need checking.
    for (const key of PATHS.filter(name => patch.vault || Object.hasOwn(patch, name))) {
      if (!next[key].trim()) { next[key] = ""; continue; }
      const given = next[key].trim(), relative = path.isAbsolute(given) ? path.relative(next.vault, given) : given;
      next[key] = path.normalize(relative).replace(/[\\/]+$/, "");
      if (!next.vault) throw new Error("Choose the vault folder first.");
      if (next[key] === "." || next[key] === "") throw new Error(`The ${SETTING_NAMES[key].toLowerCase()} must be inside the vault, not the vault itself.`);
      try { await vault.check(only(next, key)); }
      catch (error) {
        // A different vault can lack the old folders. They show as missing until chosen again.
        if (Object.hasOwn(patch, key) || !patch.vault) throw error;
        next[key] = "";
      }
    }
    if (patch.model && !(await models()).some(option => option.value === JSON.stringify({ provider: patch.model!.provider, id: patch.model!.id }))) throw new Error("This AI model is not available.");
    if (next.notes && next.topics && nameKey(`${next.notes}/`).startsWith(nameKey(`${next.topics}/`))) throw new Error("The topics folder cannot contain the notes folder, because topic names are sent to the AI.");
    await state.change(value => {
      Object.assign(value.settings, Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== old[key as keyof Settings])));
    });
    changed();
    return settingsView();
  }, true);

  handle<{ sessionId: string; shape: Shape }>("status", { sessionId: id, shape }, async input => {
    const chat = ctx.learning.getSession(input.sessionId);
    const record = (await state.read()).lessons[input.sessionId]?.record ?? null;
    return {
      status: chat ? lessonStatus(chat, input.shape, record) : "unsaved",
      busy: ctx.learning.listSessions().some(session => session.id === input.sessionId && session.busy),
      ready: !!chat && taughtIds(chat, input.shape).length > 0,
    };
  });

  /** Reading every lesson is slow, so only changed ones are read again. */
  function taughtIn(sessionId: string, updatedAt: string): string[] {
    const known = taught.get(sessionId);
    if (known?.updatedAt === updatedAt) return known.ids;
    const chat: ChatRecord | null = ctx.learning.getSession(sessionId), ids = chat ? taughtIds(chat, "teaching") : [];
    taught.set(sessionId, { updatedAt, ids });
    return ids;
  }
  handle("waiting", null, async () => {
    const { lessons } = await state.read();
    return ctx.learning.listSessions().filter(session => session.phase === "teach").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).flatMap(session => {
      const ids = taughtIn(session.id, session.updatedAt), saved = lessons[session.id], record = saved?.record;
      if (!ids.length || saved?.skipped === ids.at(-1) || record && ids.every(taughtId => record.covered.includes(taughtId))) return [];
      return [{ sessionId: session.id, title: session.title, status: record ? "new" : "unsaved", savedAt: record?.savedAt ?? null, busy: session.busy }];
    });
  });

  handle<{ sessionId: string }>("skip", { sessionId: id }, async ({ sessionId }) => {
    const chat = ctx.learning.getSession(sessionId);
    if (!chat) throw new Error("This lesson could not be found.");
    await state.change(value => { lessonState(value, sessionId).skipped = taughtIds(chat, "teaching").at(-1) ?? null; });
    changed();
  });

  handle<{ sessionId: string; shape: Shape }>("open", { sessionId: id, shape }, async input => {
    await readySettings();
    return saving.open(input.sessionId, input.shape);
  });

  handle<{ sessionId: string; shape: Shape; requestId: string }>("suggest", { sessionId: id, shape, requestId: id }, async input => {
    const controller = new AbortController();
    asking.set(input.requestId, controller);
    try {
      const settings = await readySettings(), chat = ctx.learning.getSession(input.sessionId);
      if (!chat) throw new Error("This lesson could not be found.");
      const base = await saving.base(input.sessionId), { topics } = await vault.index(settings);
      return await suggest({ inference: ctx.inference, model: settings.model, shape: input.shape, topics, earlier: base?.summary ?? "",
        parts: lessonParts(chat, input.shape, base?.covered ?? []), signal: AbortSignal.any([ctx.signal, controller.signal]) });
    } finally { if (asking.get(input.requestId) === controller) asking.delete(input.requestId); }
  });
  handle<{ requestId: string }>("cancel-suggest", { requestId: id }, ({ requestId }) => { asking.get(requestId)?.abort(); });

  handle<SaveRequest>("save", { sessionId: id, shape, mode: value => value === "create" || value === "append", title: text, folder: text, topics: texts, summary: text, covered: texts, confirmed: value => typeof value === "boolean" }, async request => {
    await readySettings();
    const job = saving.save(request);
    running.add(job);
    try { return await job; }
    finally { running.delete(job); changed(); }
  });

  return async () => {
    for (const controller of asking.values()) controller.abort();
    // Stopping the helper during a write would leave work for the next start.
    await Promise.allSettled(running);
    vault.close();
  };
}
