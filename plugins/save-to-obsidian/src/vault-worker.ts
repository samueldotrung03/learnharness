/** Does all vault file work in its own process. Google Drive can block a read
 * for minutes, and only ending the process reliably stops one. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

class Refusal extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;
const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function openRoot(vault: string): string {
  try {
    if (path.isAbsolute(vault) && fs.statSync(vault).isDirectory()) return fs.realpathSync(vault);
  } catch { /* Reported below. */ }
  throw new Refusal("missing-vault", "The vault folder could not be found. Check that Google Drive is running.");
}

/** Follows links in the parent folders, then checks that they stay in the vault. */
function inside(root: string, relative: string): string {
  const outside = () => new Refusal("outside", `"${relative}" is outside the vault.`);
  const full = path.resolve(root, relative);
  if (path.isAbsolute(relative) || !(full === root || full.startsWith(root + path.sep))) throw outside();
  if (full === root) return root;
  let parent: string;
  try { parent = fs.realpathSync(path.dirname(full)); }
  catch (error) { throw codeOf(error) === "ENOENT" ? new Refusal("not-found", `The folder for "${relative}" does not exist.`) : error; }
  if (parent !== root && !parent.startsWith(root + path.sep)) throw outside();
  return path.join(parent, path.basename(full));
}

function openNote(root: string, relative: string, flags: number): number {
  const file = inside(root, relative);
  let handle: number;
  try { handle = fs.openSync(file, flags | fs.constants.O_NOFOLLOW); }
  catch (error) {
    if (codeOf(error) === "ELOOP") throw new Refusal("outside", `"${relative}" is a link, not a note.`);
    if (codeOf(error) === "ENOENT") throw new Refusal("not-found", `"${relative}" does not exist.`);
    throw error;
  }
  if (fs.fstatSync(handle).isFile()) return handle;
  fs.closeSync(handle);
  throw new Refusal("unreadable", `"${relative}" is not a file.`);
}

function writeAll(handle: number, bytes: Uint8Array, at: number): void {
  for (let done = 0; done < bytes.length;) done += fs.writeSync(handle, bytes, done, bytes.length - done, at + done);
  fs.fsyncSync(handle);
}

function list(root: string, start: string) {
  const files: string[] = [], folders: string[] = [];
  const visit = (relative: string) => {
    folders.push(relative);
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(child);
    }
  };
  const full = inside(root, start);
  if (!fs.lstatSync(full, { throwIfNoEntry: false })?.isDirectory()) throw new Refusal("not-found", `The folder "${start}" does not exist.`);
  visit(path.relative(root, full).split(path.sep).join("/"));
  return { files, folders };
}

type Request = { id: number; op: string; vault: string; path: string; text: string; at: number; size: number; hash: string };
const operations: Record<string, (root: string, request: Request) => unknown> = {
  exists: () => {},
  list: (root, { path: start }) => list(root, start),
  isFile: (root, { path: file }) => { fs.closeSync(openNote(root, file, fs.constants.O_RDONLY)); },
  read(root, { path: file }) {
    const handle = openNote(root, file, fs.constants.O_RDONLY);
    try {
      const bytes = fs.readFileSync(handle);
      return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), hash: hashOf(bytes) };
    } finally { fs.closeSync(handle); }
  },
  head(root, { path: file }) {
    const handle = openNote(root, file, fs.constants.O_RDONLY);
    try {
      const bytes = Buffer.alloc(65_536);
      return bytes.toString("utf8", 0, fs.readSync(handle, bytes, 0, bytes.length, 0));
    } finally { fs.closeSync(handle); }
  },
  create(root, { path: file, text }) {
    let handle: number;
    try { handle = fs.openSync(inside(root, file), "wx", 0o644); }
    catch (error) {
      if (codeOf(error) === "EEXIST") throw new Refusal("exists", `"${file}" already exists.`);
      if (codeOf(error) === "ENOENT") throw new Refusal("not-found", `The folder for "${file}" does not exist.`);
      throw error;
    }
    try { writeAll(handle, Buffer.from(text, "utf8"), 0); } finally { fs.closeSync(handle); }
  },
  insert(root, { path: file, text, at, hash }) {
    const handle = openNote(root, file, fs.constants.O_RDWR);
    try {
      const old = fs.readFileSync(handle);
      if (hashOf(old) !== hash) throw new Refusal("changed", `"${file}" changed while it was being saved.`);
      const tail = Buffer.from(text, "utf8");
      if (at < 0 || at > old.length || at + tail.length < old.length) throw new Refusal("unreadable", "The new part does not fit the note.");
      // In place, so the earlier text is never missing and Drive keeps the file's identity.
      writeAll(handle, tail, at);
      const saved = Buffer.alloc(at + tail.length);
      fs.readSync(handle, saved, 0, saved.length, 0);
      if (!saved.equals(Buffer.concat([old.subarray(0, at), tail]))) throw new Refusal("unreadable", `"${file}" was not saved correctly.`);
    } finally { fs.closeSync(handle); }
  },
  /** Works in bytes, because a write can stop in the middle of a character. */
  settle(root, { path: file, text, at, size, hash }) {
    const handle = openNote(root, file, fs.constants.O_RDWR);
    try {
      const now = fs.readFileSync(handle), tail = Buffer.from(text, "utf8");
      if (size && hashOf(now) === hash) return "untouched";
      const oldTail = tail.subarray(tail.length - (size - at)), written = now.subarray(at);
      let same = 0;
      while (same < written.length && written[same] === tail[same]) same++;
      const cutPartway = written.subarray(same).equals(oldTail.subarray(same)) && hashOf(Buffer.concat([now.subarray(0, at), oldTail])) === hash;
      // Checked first: the new part can be complete while the text after it is still cut.
      if (cutPartway) {
        if (same < tail.length) writeAll(handle, tail, at);
        return "saved";
      }
      return now.includes(tail.subarray(0, tail.length - oldTail.length)) ? "saved" : "unclear";
    } finally { fs.closeSync(handle); }
  },
};

process.on("message", (request: Request) => {
  try { process.send!({ id: request.id, value: operations[request.op]!(openRoot(request.vault), request) }); }
  catch (error) {
    const refusal = error instanceof Refusal ? error : new Refusal("unreadable", `"${request.path}" could not be opened (${codeOf(error) ?? "unknown problem"}).`);
    process.send!({ id: request.id, error: { code: refusal.code, message: refusal.message } });
  }
});
process.on("disconnect", () => process.exit(0));
