import { fork, type ChildProcess } from "node:child_process";
import type { Settings, VaultIndex } from "./types.ts";

export type VaultCode = "missing-vault" | "outside" | "timeout" | "unreadable" | "exists" | "changed" | "not-found";
export class VaultError extends Error {
  readonly code: VaultCode;
  constructor(code: VaultCode, message: string) { super(message); this.name = "VaultError"; this.code = code; }
}

/** Paths are relative to the vault. */
export interface Vault {
  /** Checks the vault, and that each chosen folder and the template exist inside it. */
  check(settings: Settings): Promise<void>;
  index(settings: Settings): Promise<VaultIndex>;
  read(vault: string, path: string): Promise<{ text: string; hash: string }>;
  /** Never overwrites. */
  create(vault: string, path: string, text: string): Promise<void>;
  /** Replaces everything from byte `at` with `text`, only if the note still has `expectedHash`. */
  insert(vault: string, path: string, at: number, text: string, expectedHash: string): Promise<void>;
  /** Reports what an interrupted write left behind, and finishes one cut partway. */
  settle(vault: string, path: string, write: { at: number; size: number; tail: string; before: string }): Promise<"saved" | "untouched" | "unclear">;
  /** Looks for the note whose properties name this lesson. */
  find(vault: string, folder: string, lessonId: string): Promise<{ path: string | null; unreadable: number }>;
  close(): void;
}

type Request = { vault: string; path: string; text?: string; at?: number; size?: number; hash?: string };
type Reply = { id: number; value?: unknown; error?: { code: VaultCode; message: string } };

function workerEnv(): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const name of ["ELECTRON_RUN_AS_NODE", "PATH", "HOME", "SystemRoot", "SYSTEMROOT"]) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return env as NodeJS.ProcessEnv;
}

export function openVault(workerFile: string, limits = { file: 5_000, search: 60_000 }): Vault {
  let child: ChildProcess | undefined, queue: Promise<unknown> = Promise.resolve(), nextId = 1, closed = false;
  const stop = () => { child?.kill("SIGKILL"); child = undefined; };

  function run<T>(op: string, request: Request, limit: number): Promise<T> {
    if (closed) return Promise.reject(new VaultError("unreadable", "Save to Obsidian is turned off."));
    const worker = child ??= fork(workerFile, [], { env: workerEnv(), execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      const finish = (settle: () => void) => {
        clearTimeout(timer);
        worker.off("message", reply); worker.off("error", crashed); worker.off("exit", crashed);
        settle();
      };
      const reply = (message: Reply) => {
        if (message.id !== id) return;
        finish(() => message.error ? reject(new VaultError(message.error.code, message.error.message)) : resolve(message.value as T));
      };
      const crashed = () => finish(() => {
        if (child === worker) child = undefined;
        reject(new VaultError("unreadable", "The vault could not be read. Try again."));
      });
      const timer = setTimeout(() => finish(() => {
        if (child === worker) stop();
        reject(new VaultError("timeout", `"${request.path || "The vault"}" took too long to open. Google Drive may still be downloading it.`));
      }), limit);
      worker.on("message", reply); worker.on("error", crashed); worker.on("exit", crashed);
      worker.send({ id, op, ...request }, error => { if (error) crashed(); });
    });
  }
  /** One request at a time, so each time limit covers only its own work. */
  function ask<T>(op: string, request: Request, limit = limits.file): Promise<T> {
    const job = queue.then(() => run<T>(op, request, limit));
    queue = job.catch(() => {});
    return job;
  }
  const list = (vault: string, path: string) => ask<{ files: string[]; folders: string[] }>("list", { vault, path }, limits.search);

  return {
    async check({ vault, notes, topics, template }) {
      await ask("exists", { vault, path: "" });
      for (const [name, path, op] of [["notes folder", notes, "list"], ["topics folder", topics, "list"], ["topic template", template, "isFile"]] as const) {
        if (!path) continue;
        try { await ask(op, { vault, path }, op === "list" ? limits.search : limits.file); }
        catch (error) {
          if (!(error instanceof VaultError) || error.code === "missing-vault") throw error;
          throw new VaultError(error.code, `The ${name} is not right. ${error.message}`);
        }
      }
    },
    async index({ vault, notes, topics }) {
      const [all, noteFolders, topicPages] = [await list(vault, ""), await list(vault, notes), await list(vault, topics)];
      const byName = (a: string, b: string) => a.localeCompare(b);
      return {
        notes: all.files,
        folders: noteFolders.folders.sort(byName),
        topics: topicPages.files.sort(byName).map(file => {
          const path = file.replace(/\.md$/i, "");
          return { name: path.slice(path.lastIndexOf("/") + 1), path };
        }),
      };
    },
    read: (vault, path) => ask("read", { vault, path }),
    create: (vault, path, text) => ask("create", { vault, path, text }),
    insert: (vault, path, at, text, hash) => ask("insert", { vault, path, at, text, hash }),
    settle: (vault, path, { at, size, tail, before }) => ask("settle", { vault, path, at, size, text: tail, hash: before }),
    async find(vault, folder, lessonId) {
      const deadline = Date.now() + limits.search;
      const { files } = await list(vault, folder);
      let unreadable = 0;
      for (const path of files) {
        const left = deadline - Date.now();
        if (left <= 0) { unreadable++; continue; }
        try {
          const head = await ask<string>("head", { vault, path }, Math.min(left, limits.file));
          const properties = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(head)?.[1] ?? "";
          if (properties.split(/\r?\n/).some(line => /^LearnHarness:\s*(.*?)\s*$/.exec(line)?.[1]?.replace(/^(["'])(.*)\1$/, "$2") === lessonId)) return { path, unreadable };
        } catch (error) {
          if (!(error instanceof VaultError) || error.code === "missing-vault") throw error;
          if (error.code !== "not-found") unreadable++;
        }
      }
      return { path: null, unreadable };
    },
    close() { closed = true; stop(); },
  };
}
