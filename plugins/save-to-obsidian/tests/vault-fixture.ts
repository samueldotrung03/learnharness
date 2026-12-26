import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { buildSync } from "esbuild";
import { openVault } from "../src/vault.ts";
import type { Settings } from "../src/types.ts";

const built = realpathSync(mkdtempSync(path.join(os.tmpdir(), "obsidian-worker-")));
export const workerFile = path.join(built, "vault-worker.cjs");
buildSync({ entryPoints: [fileURLToPath(new URL("../src/vault-worker.ts", import.meta.url))], outfile: workerFile, bundle: true, format: "cjs", platform: "node" });
process.on("exit", () => rmSync(built, { recursive: true, force: true }));

/** A made-up vault: Notes/{Class,Books/Old}, Topics/{Biology,Graphs}, Templates/Topic.md. */
export function makeVault(t: TestContext, limits?: { file: number; search: number }) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), "obsidian-vault-")));
  const root = path.join(home, "vault");
  const write = (file: string, text: string | Uint8Array) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
  mkdirSync(path.join(root, "Notes/Class"), { recursive: true });
  write("Notes/Books/Old/Tides.md", "# Tides\n");
  write("Topics/Biology.md", "bio\n");
  write("Topics/Graphs.md", "graphs\n");
  write("Templates/Topic.md", "## Notes on this topic\n\n![[List.base]]\n");
  write(".obsidian/hidden.md", "x");
  const settings: Settings = { vault: root, notes: "Notes", topics: "Topics", template: "Templates/Topic.md", model: { provider: "custom", id: "m" } };
  const vault = openVault(workerFile, limits);
  t.after(() => { vault.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, root, write, settings, vault };
}
